/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-10.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 管理路由：`/admin/local-auth` — 本地账号 SCRAM start / finish。
 * 只允许服务端（门户）用 Admin Key 调用，浏览器不直接访问。
 */
import { Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import { handleAdminRouteError, jsonErr } from './error-response';
import { ChallengeError } from '@/lib/local-auth/challenge';
import { LocalAuthStoreError } from '@/lib/local-auth/credentials-store';
import { finishLocalLogin, startLocalLogin } from '@/lib/services/admin/local-auth-service';

export const adminLocalAuthRoutes = new Hono<AdminEnv>();

adminLocalAuthRoutes.use('*', requireAdminPrincipal);

function hasPasswordField(body: Record<string, unknown>): boolean {
	return ['password', 'new_password', 'initial_password'].some((key) => key in body);
}

adminLocalAuthRoutes.post('/start', async (c) => {
	let body: Record<string, unknown>;
	try {
		body = (await c.req.json()) as Record<string, unknown>;
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	if (hasPasswordField(body)) return jsonErr(c, 400, 'password must not be sent to start');
	try {
		const data = await startLocalLogin(c.get('repositories'), body);
		return c.json({ success: true as const, ...data });
	} catch (error) {
		if (error instanceof ChallengeError) return jsonErr(c, 401, error.message);
		if (error instanceof LocalAuthStoreError) return jsonErr(c, 400, error.message);
		return handleAdminRouteError(c, error, 'Failed to start local login');
	}
});

adminLocalAuthRoutes.post('/finish', async (c) => {
	let body: Record<string, unknown>;
	try {
		body = (await c.req.json()) as Record<string, unknown>;
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	if (hasPasswordField(body)) return jsonErr(c, 400, 'password must not be sent to finish');
	try {
		const data = await finishLocalLogin(c.get('repositories'), body);
		return c.json({ success: true as const, ...data });
	} catch (error) {
		if (error instanceof ChallengeError) return jsonErr(c, 401, error.message);
		if (error instanceof LocalAuthStoreError) return jsonErr(c, 400, error.message);
		return handleAdminRouteError(c, error, 'Failed to finish local login');
	}
});
