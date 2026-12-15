/**
 * 本地账号创建 / 导入。
 *
 * 三态：
 * - 已有本地凭据：只更新资料与部门，不覆盖口令；
 * - 已有用户但无本地凭据（SSO 存量）：补建凭据；
 * - 不存在：新建用户 + 凭据 + 部门。
 */

import type { ApiKeyRateLimit, GatewayRepositories } from '@octafuse/core';
import { parseApiKeyRateLimit, serializeApiKeyRateLimit } from '@octafuse/core';
import {
	assignUserDepartment,
	getUserDepartment,
	matchDepartmentPath,
	resolveOrCreateDepartmentPath,
	type DepartmentSql,
} from '../../departments/store';
import { badRequest } from './errors';
import {
	createCredentials,
	findCredentialsByUsername,
	localAuthSql,
	normalizeUsername,
	type LocalAuthSql,
} from '../../local-auth/credentials-store';
import { deriveVerifier } from '../../local-auth/scram';
import { readPortalQuotaDefaults } from '../../portal-quota-defaults';
import { createAdminUser, validateUserType } from './users-service';
import { recordLocalAudit } from './local-audit';

export type LocalUserImportRow = {
	user_type?: 'student' | 'teacher';
	/** 原 Excel 行号（1 基），逐行结果与结果文件按它定位 */
	row?: number;
	username: string;
	name?: string | null;
	email?: string | null;
	department_path?: string | null;
	initial_password?: string | null;
	/**
	 * 用户级限流的两个维度（表里是文本，允许 `''` = 不修改）。
	 * 语义见 `parseImportRateLimit`：留空不动、填 0 是显式「禁止调用」。
	 */
	rpm?: number | string | null;
	tpm?: number | string | null;
};

export type LocalUserResult = {
	status: 'created' | 'linked' | 'existing';
	user: {
		id: string;
		username: string;
		name: string | null;
		email: string | null;
		departmentId: string | null;
	};
	credentialsCreated: boolean;
};

export type LocalUserImportResult = {
	ok: boolean;
	/** 原 Excel 行号（1 基），与 `LocalUserImportRow.row` 对应 */
	row: number;
	username: string;
	status?: LocalUserResult['status'];
	error?: string;
};

export function validateInitialPassword(password: string, username: string): void {
	const value = password.normalize('NFKC');
	if (value.length < 8 || value.length > 128) {
		throw badRequest('初始密码长度必须在 8–128 之间');
	}
	if (value.toLowerCase() === username.toLowerCase()) {
		throw badRequest('初始密码不能与账号相同');
	}
	const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(value)).length;
	if (classes < 2) throw badRequest('初始密码至少包含两类字符');
}

/**
 * 表格里的限流单元格 → 数字。
 *
 * - `undefined` / `null` / 空串：这一行**没写**，保持库里原值（新用户即不限）；
 * - 非负整数：写入；`0` 是显式「禁止调用」，与用户详情页的口径一致；
 * - 其它（负数、小数、`10/min` 这种）：整行失败并给出可读原因，不猜意图。
 */
function parseLimitCell(value: unknown, label: 'RPM' | 'TPM'): number | undefined {
	if (value === undefined || value === null) return undefined;
	const text = String(value).trim();
	if (!text) return undefined;
	if (!/^\d+$/.test(text)) throw badRequest(`${label} 必须是非负整数（留空表示不修改）`);
	const parsed = Number(text);
	if (!Number.isSafeInteger(parsed)) throw badRequest(`${label} 超出可表示范围`);
	return parsed;
}

/**
 * 解析导入行里的限流列，返回**只包含已填维度**的对象；两列都留空返回 `undefined`。
 * 只写填了的维度：只填 RPM 时保留库里已有的 TPM，避免「改一个维度」把另一个清掉。
 */
export function parseImportRateLimit(input: LocalUserImportRow): ApiKeyRateLimit | undefined {
	const rpm = parseLimitCell(input.rpm, 'RPM');
	const tpm = parseLimitCell(input.tpm, 'TPM');
	if (rpm === undefined && tpm === undefined) return undefined;
	return { ...(rpm === undefined ? {} : { rpm }), ...(tpm === undefined ? {} : { tpm }) };
}

/** 合并写入：库里已有的维度（含并发数）先读出来，只用本次填的维度覆盖。 */
async function applyImportRateLimit(
	repositories: GatewayRepositories,
	userId: string,
	limit: ApiKeyRateLimit
): Promise<void> {
	const row = await repositories.users.getById(userId);
	const current = parseApiKeyRateLimit(row?.rate_limit ?? null) ?? {};
	const ok = await repositories.users.updateUserRateLimit(
		userId,
		serializeApiKeyRateLimit({ ...current, ...limit })
	);
	if (!ok) throw new Error('Failed to update user');
}

/** 门户「开户默认限流」折成网关形状；两维都没配时返回 `undefined`（新用户即不限）。 */
function toDefaultRateLimit(
	defaults: { rpm: number | null; tpm: number | null }
): ApiKeyRateLimit | undefined {
	if (defaults.rpm === null && defaults.tpm === null) return undefined;
	return {
		...(defaults.rpm === null ? {} : { rpm: defaults.rpm }),
		...(defaults.tpm === null ? {} : { tpm: defaults.tpm }),
	};
}


async function findUserByEmail(
	sql: LocalAuthSql,
	email: string
): Promise<{ id: string; email: string | null; name: string | null } | null> {
	const rows = await sql.unsafe<{ id: string; email: string | null; name: string | null }[]>(
		'SELECT id, email, name FROM users WHERE email = $1 LIMIT 1',
		[email]
	);
	return rows[0] ?? null;
}

async function assignDepartment(
	sql: LocalAuthSql,
	userId: string,
	departmentPath: string | null | undefined,
	matchOnly: boolean
): Promise<string | null> {
	const departmentSql = sql as unknown as DepartmentSql;
	const path = (departmentPath ?? '').trim();
	const existing = await getUserDepartment(departmentSql, userId);

	// SSO 不覆盖管理员手工设置的部门
	if (existing?.source === 'admin' && matchOnly) {
		return existing.departmentId;
	}

	// 没给部门路径时不能把已有归属挪回根：导入/开户未填部门应保持原样，只有新用户才落根
	if (!path) {
		if (existing) return existing.departmentId;
		const root = await resolveOrCreateDepartmentPath(departmentSql, '');
		await assignUserDepartment(departmentSql, {
			userId,
			departmentId: root.id,
			source: matchOnly ? 'sso' : 'local',
		});
		return root.id;
	}

	const department = matchOnly
		? ((await matchDepartmentPath(departmentSql, path)) ??
			(await resolveOrCreateDepartmentPath(departmentSql, '')))
		: await resolveOrCreateDepartmentPath(departmentSql, path);
	await assignUserDepartment(departmentSql, {
		userId,
		departmentId: department.id,
		source: matchOnly ? 'sso' : 'local',
	});
	return department.id;
}

export async function createLocalUser(
	repositories: GatewayRepositories,
	input: LocalUserImportRow,
	actorId: string,
	matchOnly = false,
	source: 'manual' | 'import' = 'manual'
): Promise<LocalUserResult> {
	validateUserType(input.user_type);
	const username = normalizeUsername(input.username);
	const sql = localAuthSql(repositories);
	// 限流先解析：单元格写错时这一行直接失败，不留下「建了号但额度没写进去」的半成品
	const rateLimit = parseImportRateLimit(input);
	const existing = await findCredentialsByUsername(sql, username);

	if (existing) {
		const departmentId = await assignDepartment(
			sql,
			existing.userId,
			input.department_path,
			matchOnly
		);
		if (input.user_type && source === 'import') await repositories.users.setUserType(existing.userId, input.user_type, source);
		if (rateLimit) await applyImportRateLimit(repositories, existing.userId, rateLimit);
		return {
			status: 'existing',
			user: {
				id: existing.userId,
				username: existing.username,
				name: existing.name,
				email: existing.email,
				departmentId,
			},
			credentialsCreated: false,
		};
	}

	// 口令先校验再建用户：建完再校验的话，弱口令会留下没有凭据、没有部门的孤儿用户
	if (input.initial_password) validateInitialPassword(input.initial_password, username);

	const email = (input.email ?? '').trim() || `${username}@school.local`;
	const existingUser = await findUserByEmail(sql, email);
	let userId: string;
	let name: string | null = input.name ?? null;
	// 新用户按门户「开户默认额度 / 限流」落库：不能留成 0 元或无限，与门户开户口径保持一致
	const defaults = await readPortalQuotaDefaults(repositories.client);
	const newUserBudget =
		defaults.budgetMax === null
			? {}
			: {
					budget_max: defaults.budgetMax,
					budget_base: defaults.budgetMax,
					budget_period: defaults.budgetPeriod ?? 'none',
				};
	if (existingUser) {
		userId = existingUser.id;
		if (input.user_type && source === 'import') await repositories.users.setUserType(userId, input.user_type, source);
		name = input.name ?? existingUser.name;
	} else {
		const created = await createAdminUser(
			repositories,
			{ email, name: input.name ?? null, user_type: input.user_type, user_type_source: source, ...newUserBudget },
			actorId
		);
		userId = created.id;
		name = (created.name as string | null | undefined) ?? input.name ?? null;
	}

	// 新号与「按邮箱接管的存量号」都在这里落限流，与建号是否走 createAdminUser 无关。
	// 新号表格留空时回落到门户默认限流；存量号留空一律不动。
	const effectiveRateLimit = rateLimit ?? (existingUser ? undefined : toDefaultRateLimit(defaults));
	if (effectiveRateLimit) await applyImportRateLimit(repositories, userId, effectiveRateLimit);

	let credentialsCreated = false;
	if (input.initial_password) {
		const verifier = await deriveVerifier({ password: input.initial_password });
		await createCredentials(sql, {
			userId,
			username,
			verifier,
			mustChangePassword: true,
		});
		credentialsCreated = true;
	}

	const departmentId = await assignDepartment(sql, userId, input.department_path, matchOnly);
	const status = existingUser ? 'linked' : 'created';
	await recordLocalAudit(repositories, {
		userId,
		event: 'local_account_created',
		actorId,
		source: 'admin_users',
		reasonText: status,
		payload: { username, departmentId, credentialsCreated },
	});
	return {
		status,
		user: { id: userId, username, name, email, departmentId },
		credentialsCreated,
	};
}

export async function importLocalUsers(
	repositories: GatewayRepositories,
	rows: LocalUserImportRow[],
	actorId: string
): Promise<LocalUserImportResult[]> {
	if (!Array.isArray(rows) || rows.length === 0) {
		throw badRequest('rows is required');
	}
	if (rows.length > 500) {
		throw badRequest('单次导入最多 500 行，请分批提交');
	}
	const results: LocalUserImportResult[] = [];
	for (const [index, row] of rows.entries()) {
		const username = String(row.username ?? '').trim();
		const rowNumber = Number(row.row ?? index + 1);
		try {
			const result = await createLocalUser(repositories, { ...row, username }, actorId, false, 'import');
			results.push({ ok: true, row: rowNumber, username: result.user.username, status: result.status });
		} catch (error) {
			results.push({
				ok: false,
				row: rowNumber,
				username,
				error: error instanceof Error ? error.message : '导入失败',
			});
		}
	}
	return results;
}

