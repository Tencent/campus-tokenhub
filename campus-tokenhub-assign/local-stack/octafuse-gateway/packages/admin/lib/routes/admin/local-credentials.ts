/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-10.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 管理员重置密码 / 自助改密接口。
 *
 * 只接受 verifier；请求体出现 password/new_password 直接 400。
 */
import type { Context } from 'hono';
import type { Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { badRequest } from '@/lib/services/admin/errors';
import { ChallengeError } from '@/lib/local-auth/challenge';
import {
	base64ToBytes,
	SCRAM_KEY_BYTES,
	SCRAM_SALT_BYTES,
	assertIterations,
	type ScramVerifier,
} from '@/lib/local-auth/scram';
import {
	createCredentials,
	findCredentialsByUserId,
	localAuthSql,
	LocalAuthStoreError,
	normalizeUsername,
} from '@/lib/local-auth/credentials-store';
import {
	changePasswordWithTicket,
	resetPassword,
} from '@/lib/services/admin/local-auth-service';
import { handleAdminRouteError, jsonErr } from './error-response';
import { recordLocalAudit } from '@/lib/services/admin/local-audit';

function parseVerifier(raw: unknown): ScramVerifier {
	if (!raw || typeof raw !== 'object') throw badRequest('verifier is required');
	const value = raw as Record<string, unknown>;
	for (const key of ['salt', 'storedKey', 'serverKey']) {
		if (typeof value[key] !== 'string' || !value[key]) throw badRequest(`verifier.${key} is required`);
	}
	const iterations = Number(value.iterations);
	try {
		assertIterations(iterations);
	} catch {
		throw badRequest('verifier.iterations is out of range');
	}
	const salt = base64ToBytes(value.salt as string);
	const storedKey = base64ToBytes(value.storedKey as string);
	const serverKey = base64ToBytes(value.serverKey as string);
	if (salt.length !== SCRAM_SALT_BYTES) throw badRequest('verifier.salt must be 16 bytes');
	if (storedKey.length !== SCRAM_KEY_BYTES) throw badRequest('verifier.storedKey must be 32 bytes');
	if (serverKey.length !== SCRAM_KEY_BYTES) throw badRequest('verifier.serverKey must be 32 bytes');
	return {
		salt: value.salt as string,
		iterations,
		storedKey: value.storedKey as string,
		serverKey: value.serverKey as string,
	};
}

async function revokePortalSessions(
	sql: ReturnType<typeof localAuthSql>,
	sub: string
): Promise<void> {
	try {
		await sql.unsafe(
			`INSERT INTO portal.session_revocations (sub, revoked_before, updated_at)
			 VALUES ($1, NOW(), NOW())
			 ON CONFLICT (sub) DO UPDATE
			   SET revoked_before = NOW(), updated_at = NOW()`,
			[sub]
		);
	} catch (error) {
		// 门户表不可用时不影响密码重置本身
		console.warn('[local-auth] 写入 portal.session_revocations 失败：', error);
	}
}

/** 纯 SSO 用户没有本地凭据时的提示：重置口令无法凭空造出账号名。 */
const LOCAL_CREDENTIALS_MISSING_MESSAGE =
	'该用户尚未开通本地账号，请先在用户列表通过「新增用户」或「导入用户」创建本地账号，再重置口令';

const LOCAL_CREDENTIALS_MISSING_CODE = 'local_credentials_missing';

/** 本地账号域错误码 → JSON 响应；不能落到 500，否则前端只能看到笼统的失败文案。 */
function localCredentialErrorResponse(c: Context, error: LocalAuthStoreError) {
	if (error.code === 'not_found') {
		return jsonErr(c, 409, LOCAL_CREDENTIALS_MISSING_MESSAGE, LOCAL_CREDENTIALS_MISSING_CODE);
	}
	if (error.code === 'ticket_used') {
		return jsonErr(c, 409, error.message, error.code);
	}
	if (error.code === 'conflict') {
		return jsonErr(c, 409, error.message, error.code);
	}
	return jsonErr(c, 400, error.message, error.code);
}

export function registerLocalCredentialRoutes(router: Hono<AdminEnv>): void {
	router.get('/:id/credentials', async (c) => {
		try {
			const row = await findCredentialsByUserId(localAuthSql(c.get('repositories')), c.req.param('id'));
			return c.json({
				success: true as const,
				data: row ? { exists: true as const, username: row.username } : { exists: false as const },
			});
		} catch (error) {
			if (error instanceof LocalAuthStoreError) return localCredentialErrorResponse(c, error);
			return handleAdminRouteError(c, error, 'Failed to get local credentials');
		}
	});

	router.put('/:id/credentials', async (c) => {
		let body: Record<string, unknown>;
		try {
			body = (await c.req.json()) as Record<string, unknown>;
		} catch {
			return jsonErr(c, 400, 'Invalid JSON body');
		}
		if ('password' in body || 'new_password' in body) {
			return jsonErr(c, 400, 'password must not be sent to reset endpoint');
		}
		try {
			const verifier = parseVerifier(body.verifier);
			const userId = c.req.param('id');
			const repositories = c.get('repositories');
			const sql = localAuthSql(repositories);
			const existing = await findCredentialsByUserId(sql, userId);
			if (!existing) {
				// 纯 SSO 用户：带上账号名就在原位开通本地账号，不必先去「新增用户」重建
				if (typeof body.username !== 'string' || !body.username.trim()) {
					return jsonErr(c, 400, 'username is required to create a local account', 'username_required');
				}
				await createCredentials(sql, {
					userId,
					username: normalizeUsername(body.username),
					verifier,
					mustChangePassword: true,
				});
				await recordLocalAudit(repositories, {
					userId,
					event: 'local_account_created',
					actorId: c.get('principal').id,
					source: 'admin_users',
				});
				return c.json({ success: true as const, data: { created: true as const } });
			}
			// 已有账号时只重置口令；账号名是登录标识，创建后不允许改
			if (typeof body.username === 'string' && body.username.trim()) {
				if (normalizeUsername(body.username) !== existing.username) {
					return jsonErr(c, 409, '登录账号创建后不可修改', 'username_immutable');
				}
			}
			await resetPassword(repositories, { userId, verifier });
			await recordLocalAudit(repositories, {
				userId,
				event: 'local_password_reset',
				actorId: c.get('principal').id,
				source: 'admin_users',
			});

			await revokePortalSessions(sql, `school:${existing.username}`);
			return c.json({ success: true as const });
		} catch (error) {
			if (error instanceof LocalAuthStoreError) return localCredentialErrorResponse(c, error);
			return handleAdminRouteError(c, error, 'Failed to reset password');
		}
	});

	router.put('/:id/credentials/change', async (c) => {
		let body: Record<string, unknown>;
		try {
			body = (await c.req.json()) as Record<string, unknown>;
		} catch {
			return jsonErr(c, 400, 'Invalid JSON body');
		}
		if ('password' in body || 'new_password' in body) {
			return jsonErr(c, 400, 'password must not be sent to change endpoint');
		}
		if (typeof body.sid !== 'string' || !body.sid) {
			return jsonErr(c, 400, 'sid is required');
		}
		try {
			const verifier = parseVerifier(body.verifier);
			await changePasswordWithTicket(c.get('repositories'), {
				userId: c.req.param('id'),
				changeTicket: String(body.change_ticket ?? ''),
				verifier,
				currentSid: body.sid,
			});
			await recordLocalAudit(c.get('repositories'), {
				userId: c.req.param('id'),
				event: 'local_password_changed',
				actorId: c.get('principal').id,
				source: 'local_auth',
			});
			return c.json({ success: true as const });
		} catch (error) {
			if (error instanceof ChallengeError) return jsonErr(c, 401, error.message);
			if (error instanceof LocalAuthStoreError) return localCredentialErrorResponse(c, error);
			return handleAdminRouteError(c, error, 'Failed to change password');
		}
	});
}

