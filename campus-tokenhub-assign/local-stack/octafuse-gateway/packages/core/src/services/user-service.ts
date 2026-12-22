/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-30.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */
/**
 * 网关用户业务：外部身份幂等、`users` 预算周期与懒重置、按密钥 id 代理更新用户计划等。
 * 预算字段均在 `users`；`api_keys` 仅关联 `user_id`。
 */
import type { GatewayRepositories } from '../storage/repositories';
import type { BudgetPeriod } from '../types';
import type { UserRow } from '../types';
import { roundGatewayMoney } from '../lib/money-precision';
import { advanceByBudgetPeriod, getBusinessTimezone } from '../lib/business-timezone';
import { grantWalletCreditWithAuditTx, updateUserBudgetWithAuditTx } from '../storage/critical-write-paths';
import type { GrantWalletCreditParams, GrantWalletCreditResult } from '../db/wallet-credit';
import { userBudgetAuditToInsertRowFull } from '../db/user-budget-audit-mapper';
import {
	buildUserAuditSnapshotsForLazyPeriodReset,
	snapshotToJson,
	userRowToSnapshot,
} from '../db/user-audit-snapshot';
import { parseUserChargedCostFactors } from '../db/user-charged-cost-factors';
import { computeWalletBalance } from './wallet-balance';

export {
	canAffordTotalCost,
	computePeriodRemaining,
	computeTotalRemaining,
	computeWalletBalance,
	hasPositiveTotalBalance,
	splitChargeAcrossPools,
	splitChargeFromBudgetSnapshot,
} from './wallet-balance';

/** 新用户首次 `budget_reset_at`：从当前时刻起算一个完整周期，边界取业务时区 0 点。 */
export function computeFirstReset(
	period: BudgetPeriod,
	timeZone: string,
	now: Date = new Date()
): string {
	if (period === 'none') return '';
	// 周期边界一律落在业务时区的自然日 0 点，不继承建号时刻的时分秒
	return advanceByBudgetPeriod(now, period, timeZone).toISOString();
}

/** `budget_reset_at` 是否已到期（未配置周期或时间为空时恒为 false）。 */
export function isBudgetResetDue(
	budget_period: string,
	budget_reset_at: string | null,
	now: Date = new Date()
): boolean {
	if (budget_period === 'none' || !budget_reset_at) return false;
	const resetAt = new Date(budget_reset_at);
	if (Number.isNaN(resetAt.getTime())) return false;
	return resetAt <= now;
}

/**
 * 若 `budget_reset_at` 已过期则懒重置（`users` 行语义）。
 */
export function maybeResetBudget(
	budget_period: string,
	budget_reset_at: string | null,
	budget_spent: number,
	budget_max: number | null = null,
	budget_base: number = 0,
	timeZone: string,
	now: Date = new Date()
): { budget_spent: number; budget_reset_at: string | null; budget_max: number | null } {
	const currentMax = budget_max == null ? null : roundGatewayMoney(budget_max);
	if (budget_period === 'none' || !budget_reset_at) {
		return { budget_spent: roundGatewayMoney(budget_spent), budget_reset_at, budget_max: currentMax };
	}
	let resetAt = new Date(budget_reset_at);
	if (Number.isNaN(resetAt.getTime()) || resetAt > now) {
		return { budget_spent: roundGatewayMoney(budget_spent), budget_reset_at, budget_max: currentMax };
	}
	const period = budget_period as BudgetPeriod;
	while (resetAt <= now) {
		resetAt = advanceByBudgetPeriod(resetAt, period, timeZone);
	}
	return {
		budget_spent: 0,
		budget_reset_at: resetAt.toISOString(),
		budget_max: roundGatewayMoney(budget_base),
	};
}

export function normalizeBudgetResetAt(iso: string | null | undefined): string | null {
	if (iso == null || iso === '') {
		return null;
	}
	const t = new Date(iso).getTime();
	if (Number.isNaN(t)) {
		return null;
	}
	return new Date(t).toISOString();
}

export function budgetLazyResetNeedsPersist(
	row: { budget_spent: number; budget_reset_at: string | null; budget_max?: number | null },
	next: { budget_spent: number; budget_reset_at: string | null; budget_max?: number | null }
): boolean {
	const rowSpent = roundGatewayMoney(Number(row.budget_spent));
	const nextSpent = roundGatewayMoney(next.budget_spent);
	const rowReset = normalizeBudgetResetAt(row.budget_reset_at);
	const nextReset = normalizeBudgetResetAt(next.budget_reset_at);
	if (rowSpent !== nextSpent || rowReset !== nextReset) {
		return true;
	}
	if (row.budget_max !== undefined || next.budget_max !== undefined) {
		const rowMax = row.budget_max == null ? null : roundGatewayMoney(Number(row.budget_max));
		const nextMax = next.budget_max == null ? null : roundGatewayMoney(Number(next.budget_max));
		if (rowMax !== nextMax) return true;
	}
	return false;
}

/** 懒周期重置写库时的审计标签（`getUserInfo` / `getKeyInfo` / 代理鉴权）。 */
export type LazyBudgetResetAuditKind = 'user_info' | 'key_info' | 'api_key_auth' | 'oauth_access_token_auth';

const LAZY_RESET_AUDIT: Record<
	LazyBudgetResetAuditKind,
	{ reasonCode: string; reasonText: string; source: string }
> = {
	user_info: {
		reasonCode: 'get_user_info_lazy_reset',
		reasonText: 'Period reset (user info)',
		source: 'gateway_user_service',
	},
	key_info: {
		reasonCode: 'get_key_info_lazy_reset',
		reasonText: 'Period reset (key info)',
		source: 'gateway_key_service',
	},
	api_key_auth: {
		reasonCode: 'api_key_auth_lazy_reset',
		reasonText: 'Period reset (auth)',
		source: 'gateway_auth',
	},
	oauth_access_token_auth: {
		reasonCode: 'oauth_access_token_auth_lazy_reset',
		reasonText: 'Period reset (access token auth)',
		source: 'gateway_auth',
	},
};

type BudgetRowForLazyReset = Pick<
	UserRow,
	'budget_period' | 'budget_reset_at' | 'budget_spent' | 'budget_max' | 'budget_base'
>;

/**
 * 若 `maybeResetBudget` 相对当前行有变化则 CAS 写回 `users` 并插入周期重置审计。
 * `snapshotUserRow === undefined` 时在确需落库前会 `repos.users.getById(userId)` 取快照行。
 */
export async function persistLazyBudgetResetIfNeeded(
	repos: GatewayRepositories,
	args: {
		budgetRow: BudgetRowForLazyReset;
		userId: string;
		expectedBudgetResetAt: string | null;
		apiKeyId: string | null;
		snapshotUserRow?: UserRow | null;
		kind: LazyBudgetResetAuditKind;
		/** 调用方已解析的业务时区；不传则在「确实到期」时才读 `BUSINESS_TIMEZONE` */
		timeZone?: string;
	}
): Promise<{
	didPersist: boolean;
	budget_spent: number;
	budget_reset_at: string | null;
	budget_max: number | null;
}> {
	const row = args.budgetRow;
	// 未到期是绝对热路径（每次 API Key 鉴权都会走到），先做纯内存判断，避免多一次配置查询
	if (!isBudgetResetDue(row.budget_period, row.budget_reset_at)) {
		return {
			didPersist: false,
			budget_spent: roundGatewayMoney(row.budget_spent),
			budget_reset_at: row.budget_reset_at,
			budget_max: row.budget_max == null ? null : roundGatewayMoney(Number(row.budget_max)),
		};
	}
	const timeZone = args.timeZone ?? (await getBusinessTimezone(repos));
	const { budget_spent, budget_reset_at, budget_max: nextBudgetMax } = maybeResetBudget(
		row.budget_period,
		row.budget_reset_at,
		row.budget_spent,
		row.budget_max,
		row.budget_base,
		timeZone
	);
	const rowSnapshot = {
		budget_spent: row.budget_spent,
		budget_reset_at: row.budget_reset_at,
		budget_max: row.budget_max,
	};
	const nextSnapshot = { budget_spent, budget_reset_at, budget_max: nextBudgetMax };
	if (!budgetLazyResetNeedsPersist(rowSnapshot, nextSnapshot)) {
		return { didPersist: false, budget_spent, budget_reset_at, budget_max: nextBudgetMax };
	}
	const maxChanged =
		(row.budget_max == null ? null : roundGatewayMoney(Number(row.budget_max))) !== nextBudgetMax;
	let snapRow: UserRow | null | undefined = args.snapshotUserRow;
	if (snapRow === undefined) {
		snapRow = await repos.users.getById(args.userId);
	}
	const snaps =
		snapRow != null
			? buildUserAuditSnapshotsForLazyPeriodReset(
					snapRow,
					{ budget_spent, budget_reset_at, budget_max: nextBudgetMax },
					maxChanged
				)
			: null;
	const labels = LAZY_RESET_AUDIT[args.kind];
	await updateUserBudgetWithAuditTx(repos, {
		userId: args.userId,
		expectedBudgetResetAt: args.expectedBudgetResetAt,
		budgetSpent: budget_spent,
		budgetResetAt: budget_reset_at,
		budgetMax: maxChanged ? nextBudgetMax : undefined,
		apiKeyId: args.apiKeyId,
		audit: {
			eventType: 'period_reset',
			actorType: 'system',
			reasonCode: labels.reasonCode,
			reasonText: labels.reasonText,
			beforeSpent: row.budget_spent,
			deltaSpent: budget_spent - row.budget_spent,
			beforeBudgetMax: row.budget_max,
			afterBudgetMax: maxChanged ? nextBudgetMax : row.budget_max,
			beforeBudgetBase: row.budget_base,
			afterBudgetBase: row.budget_base,
			beforeBudgetPeriod: row.budget_period,
			afterBudgetPeriod: row.budget_period,
			beforeBudgetResetAt: row.budget_reset_at,
			beforeUserSnapshot: snaps?.beforeUserSnapshot ?? null,
			afterUserSnapshot: snaps?.afterUserSnapshot ?? null,
			changedFields: snaps?.changedFields ?? null,
			source: labels.source,
			correlationId: crypto.randomUUID(),
		},
	});
	return { didPersist: true, budget_spent, budget_reset_at, budget_max: nextBudgetMax };
}

function validateExternalPair(external_system?: string | null, external_user_id?: string | null): void {
	const s = (external_system ?? '').trim();
	const u = (external_user_id ?? '').trim();
	const hasS = s.length > 0;
	const hasU = u.length > 0;
	if (hasS !== hasU) {
		throw new Error('external_system and external_user_id must both be set or both empty');
	}
}

async function insertUserCreatedAudit(
	repos: GatewayRepositories,
	created: UserRow,
	reasonCode: 'user_provision_external' | 'user_provision_preferred_id' | 'user_provision_email',
	actor?: { type: 'admin' | 'service'; id: string; source: 'admin_users' | 'admin_keys' | 'gateway_user_provision' }
): Promise<void> {
	const spent = roundGatewayMoney(Number(created.budget_spent ?? 0));
	const bmax = created.budget_max ?? null;
	const bbase = roundGatewayMoney(Number(created.budget_base ?? 0));
	const bperiod = created.budget_period ?? 'none';
	const breset = created.budget_reset_at ?? null;
	const afterSnap = snapshotToJson(userRowToSnapshot(created));
	await repos.userAuditLogs.insertUserAuditLog(
		userBudgetAuditToInsertRowFull(created.id, {
			id: crypto.randomUUID(),
			apiKeyId: null,
			eventType: 'user_created',
			actorType: actor?.type ?? 'service',
			actorId: actor?.id ?? '',
			reasonCode,
			reasonText: 'User provisioned',
			beforeSpent: 0,
			deltaSpent: spent,
			afterSpent: spent,
			beforeBudgetMax: null,
			afterBudgetMax: bmax,
			beforeBudgetBase: null,
			afterBudgetBase: bbase,
			beforeBudgetPeriod: null,
			afterBudgetPeriod: bperiod,
			beforeBudgetResetAt: null,
			afterBudgetResetAt: breset,
			requestLogId: null,
			changePayloadMerge: JSON.stringify({ provision_path: reasonCode }),
			beforeUserSnapshot: null,
			afterUserSnapshot: afterSnap,
			changedFields: null,
			source: actor?.source ?? 'gateway_user_provision',
			correlationId: crypto.randomUUID(),
		})
	);
}

/**
 * 按外部身份对幂等；无外部对时可按 `preferUserId` 建/取固定 id 用户，否则新建随机 uuid 用户。
 */
export async function getOrCreateUser(
	repos: GatewayRepositories,
	params: {
		preferUserId?: string;
		external_system?: string | null;
		external_user_id?: string | null;
		user_type?: 'student' | 'teacher';
		user_type_source?: 'default' | 'manual' | 'login' | 'import';
		email: string;
		/** 姓名；写进 `users.name`（不再拼进 email） */
		name?: string | null;
		budget_max?: number | null;
		budget_period?: BudgetPeriod;
		budget_base?: number | null;
		metadata?: string | null;
		audit_actor?: { type: 'admin' | 'service'; id: string; source: 'admin_users' | 'admin_keys' | 'gateway_user_provision' };
	}
): Promise<UserRow> {
	validateExternalPair(params.external_system, params.external_user_id);
	const emailNorm = params.email.trim().toLowerCase();
	if (!emailNorm) {
		throw new Error('email is required');
	}
	const extS = (params.external_system ?? '').trim() || null;
	const extU = (params.external_user_id ?? '').trim() || null;
	const budget_period = params.budget_period ?? 'none';
	const budget_reset_at =
		budget_period !== 'none'
			? computeFirstReset(budget_period, await getBusinessTimezone(repos))
			: null;
	const budget_max = params.budget_max === undefined ? 0 : params.budget_max;
	const budget_base = params.budget_base === undefined ? (budget_max == null ? 0 : roundGatewayMoney(budget_max)) : roundGatewayMoney(Number(params.budget_base ?? 0));

	if (extS && extU) {
		const existing = await repos.users.getByExternalPair(extS, extU);
		if (existing) return existing;
		const id = crypto.randomUUID();
		await repos.users.createUser({
			id,
			email: emailNorm,
			name: params.name ?? null,
			budgetMax: budget_max,
			budgetBase: budget_base,
			budgetSpent: 0,
			budgetPeriod: budget_period,
			budgetResetAt: budget_reset_at || null,
			status: 'active',
			metadata: params.metadata ?? null,
			externalSystem: extS,
			externalUserId: extU,
			userType: params.user_type,
			userTypeSource: params.user_type_source,
		});
		const created = await repos.users.getById(id);
		if (!created) throw new Error('getOrCreateUser: failed to read created user');
		await insertUserCreatedAudit(repos, created, 'user_provision_external', params.audit_actor);
		return created;
	}

	if (params.preferUserId) {
		const existing = await repos.users.getById(params.preferUserId);
		if (existing) return existing;
		await repos.users.createUser({
			id: params.preferUserId,
			email: emailNorm,
			name: params.name ?? null,
			budgetMax: budget_max,
			budgetBase: budget_base,
			budgetSpent: 0,
			budgetPeriod: budget_period,
			budgetResetAt: budget_reset_at || null,
			status: 'active',
			metadata: params.metadata ?? null,
			externalSystem: null,
			externalUserId: null,
			userType: params.user_type,
			userTypeSource: params.user_type_source,
		});
		const created = await repos.users.getById(params.preferUserId);
		if (!created) throw new Error('getOrCreateUser: failed to read created user');
		await insertUserCreatedAudit(repos, created, 'user_provision_preferred_id', params.audit_actor);
		return created;
	}

	const id = crypto.randomUUID();
	await repos.users.createUser({
		id,
		email: emailNorm,
		name: params.name ?? null,
		budgetMax: budget_max,
		budgetBase: budget_base,
		budgetSpent: 0,
		budgetPeriod: budget_period,
		budgetResetAt: budget_reset_at || null,
		status: 'active',
		metadata: params.metadata ?? null,
		externalSystem: null,
		externalUserId: null,
		userType: params.user_type,
		userTypeSource: params.user_type_source,
	});
	const created = await repos.users.getById(id);
	if (!created) throw new Error('getOrCreateUser: failed to read created user');
	await insertUserCreatedAudit(repos, created, 'user_provision_email', params.audit_actor);
	return created;
}

/**
 * 按 `users.id` 取用户预算视图；若周期到期则懒重置并写库（审计 `api_key_id` 为空）。
 */
export async function getUserInfo(repos: GatewayRepositories, userId: string) {
	const row = await repos.users.getById(userId);
	if (!row) return null;
	const { didPersist, budget_spent, budget_reset_at, budget_max: nextBudgetMax } =
		await persistLazyBudgetResetIfNeeded(repos, {
			budgetRow: row,
			userId: row.id,
			expectedBudgetResetAt: row.budget_reset_at,
			apiKeyId: null,
			snapshotUserRow: row,
			kind: 'user_info',
		});
	let effectiveBudgetMax = row.budget_max != null ? roundGatewayMoney(Number(row.budget_max)) : null;
	if (didPersist) {
		effectiveBudgetMax = nextBudgetMax;
	}
	let metadata: Record<string, unknown> | null = null;
	if (row.metadata) {
		try {
			metadata = JSON.parse(row.metadata) as Record<string, unknown>;
		} catch {
			metadata = null;
		}
	}
	return {
		id: row.id,
		email: row.email ?? '',
		name: row.name ?? null,
		external_system: row.external_system,
		external_user_id: row.external_user_id,
		user_type: row.user_type,
		user_type_source: row.user_type_source,
		visible_models: row.visible_models ?? null,
		budget_max: effectiveBudgetMax,
		budget_base: roundGatewayMoney(Number(row.budget_base ?? 0)),
		budget_spent: roundGatewayMoney(budget_spent),
		budget_period: row.budget_period,
		budget_reset_at,
		wallet_granted: roundGatewayMoney(Number(row.wallet_granted ?? 0)),
		wallet_spent: roundGatewayMoney(Number(row.wallet_spent ?? 0)),
		wallet_balance: computeWalletBalance(Number(row.wallet_granted ?? 0), Number(row.wallet_spent ?? 0)),
		status: row.status,
		metadata,
		charged_cost_factors: parseUserChargedCostFactors(row.charged_cost_factors),
		rate_limit: row.rate_limit ?? null,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
}

/**
 * 单密钥详情（JOIN users）；若周期到期则懒重置并写库。
 */
export async function getKeyInfo(repos: GatewayRepositories, id: string) {
	const row = await repos.apiKeys.getApiKeyWithUserById(id);
	if (!row) return null;
	const { didPersist, budget_spent, budget_reset_at, budget_max: nextBudgetMax } =
		await persistLazyBudgetResetIfNeeded(repos, {
			budgetRow: row,
			userId: row.user_id,
			expectedBudgetResetAt: row.budget_reset_at,
			apiKeyId: id,
			kind: 'key_info',
		});
	let effectiveBudgetMax = row.budget_max != null ? roundGatewayMoney(Number(row.budget_max)) : null;
	if (didPersist) {
		effectiveBudgetMax = nextBudgetMax;
	}
	let metadata: Record<string, unknown> | null = null;
	if (row.metadata) {
		try {
			metadata = JSON.parse(row.metadata) as Record<string, unknown>;
		} catch {
			metadata = null;
		}
	}
	return {
		id: row.id,
		key: row.key,
		user_id: row.user_id,
		name: row.name,
		user_email: row.user_email,
		budget_max: effectiveBudgetMax,
		budget_base: roundGatewayMoney(Number(row.budget_base ?? 0)),
		budget_spent: roundGatewayMoney(budget_spent),
		budget_period: row.budget_period,
		budget_reset_at,
		wallet_granted: roundGatewayMoney(Number(row.wallet_granted ?? 0)),
		wallet_spent: roundGatewayMoney(Number(row.wallet_spent ?? 0)),
		wallet_balance: computeWalletBalance(Number(row.wallet_granted ?? 0), Number(row.wallet_spent ?? 0)),
		status: row.status,
		metadata,
		last_used_at: row.last_used_at ?? null,
		rate_limit: row.rate_limit ?? null,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
}

export async function updateUserPlan(
	repos: GatewayRepositories,
	userId: string,
	params: {
		budget_max: number | null;
		budget_period: BudgetPeriod;
		reset_budget?: boolean;
		budget_reset_at?: string | null;
		metadata?: string | null;
		budget_spent?: number | null;
		budget_base?: number | null;
		wallet_granted?: number | null;
		wallet_spent?: number | null;
	}
): Promise<boolean> {
	const resetBudget = params.reset_budget ?? true;
	let budget_reset_at: string | null;
	if (params.budget_reset_at !== undefined) {
		budget_reset_at = params.budget_reset_at;
	} else if (params.budget_period !== 'none') {
		budget_reset_at = computeFirstReset(params.budget_period, await getBusinessTimezone(repos));
	} else {
		budget_reset_at = null;
	}
	return repos.users.updateUserPlan(
		userId,
		params.budget_max,
		params.budget_period,
		budget_reset_at,
		resetBudget,
		params.metadata,
		params.budget_spent,
		params.budget_base,
		params.wallet_granted,
		params.wallet_spent
	);
}

/** 通过密钥行 id 定位 `users.id` 后更新预算计划（预算在 users）。 */
export async function updateUserPlanByApiKeyId(
	repos: GatewayRepositories,
	keyId: string,
	params: {
		budget_max: number | null;
		budget_period: BudgetPeriod;
		reset_budget?: boolean;
		budget_reset_at?: string | null;
		metadata?: string | null;
		budget_spent?: number | null;
		budget_base?: number | null;
		wallet_granted?: number | null;
		wallet_spent?: number | null;
	}
): Promise<boolean> {
	const row = await repos.apiKeys.getApiKeyWithUserById(keyId);
	if (!row) return false;
	return updateUserPlan(repos, row.user_id, params);
}

export async function updateKeyMetadata(
	repos: GatewayRepositories,
	id: string,
	metadataPatch: Record<string, unknown>
): Promise<boolean> {
	const row = await repos.apiKeys.getApiKeyById(id);
	if (!row) return false;

	let existing: Record<string, unknown> = {};
	if (row.metadata) {
		try {
			const parsed = JSON.parse(row.metadata) as unknown;
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				existing = parsed as Record<string, unknown>;
			}
		} catch {
			existing = {};
		}
	}

	return repos.apiKeys.setApiKeyMetadataById(id, JSON.stringify({ ...existing, ...metadataPatch }));
}

export async function replaceKeyMetadata(repos: GatewayRepositories, id: string, metadataJson: string | null): Promise<boolean> {
	return repos.apiKeys.setApiKeyMetadataById(id, metadataJson);
}

export async function updateKeyStatus(repos: GatewayRepositories, id: string, status: string): Promise<boolean> {
	return repos.apiKeys.updateApiKeyStatusById(id, status);
}

/** 永久额度增量加额（`dedup_key` 幂等）。 */
export async function grantWalletCredit(
	repos: GatewayRepositories,
	params: GrantWalletCreditParams
): Promise<GrantWalletCreditResult> {
	return grantWalletCreditWithAuditTx(repos, params);
}
