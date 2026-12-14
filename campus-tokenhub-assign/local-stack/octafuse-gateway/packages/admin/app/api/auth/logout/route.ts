/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-24.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 后台登出：删服务端 `admin_session` 记录并在响应里清掉它的 Cookie，
 * 同时在配置了 `PORTAL_LOGOUT_URL` 时代理门户登出，把门户返回的 `Set-Cookie`
 * 透传给浏览器（清 `portal_session`）。
 *
 * 门户登出失败时返回 502：**不得**声称"已退出"（用户仍处于登录态）。
 * `DELETE` 保留旧行为（只清管理台会话），兼容既有调用方。
 *
 * **不要用 `cookies().delete()` 清这条 Cookie**：只要路由调过 `cookies()` 的写操作，
 * Next 就会把整个响应的 Set-Cookie 过一遍 `ResponseCookies`（见
 * `route-modules/app-route/module.js` 的 `finalizeResponse` → `appendMutableCookies`），
 * 而它按 **Cookie 名** 去重。门户透传的两条同名 `portal_session`
 * （`Path=/tokenhub` 与 `Path=/`）会只剩最后一条，真正生效的那条被吃掉 ——
 * 现象就是"点了退出仍是登录态"。这里改为自己往响应头追加，绕开那层合并。
 */
import { cookies } from 'next/headers';
import { hashSessionToken } from '@/lib/auth';
import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { proxyPortalLogout } from '@/lib/portal-logout';
import { logAdminAuthEvent } from '@/lib/security-log';

export const dynamic = 'force-dynamic';

/** 与登录写入时的 `path` 保持一致（`app/api/auth/login/route.ts`）。 */
const ADMIN_SESSION_CLEAR_COOKIE = 'admin_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax';

/** 追加 `admin_session` 的清除头：必须走原生 Set-Cookie，不能交给 `cookies()` 合并。 */
function clearAdminSessionCookie<T extends Response>(response: T): T {
	response.headers.append('set-cookie', ADMIN_SESSION_CLEAR_COOKIE);
	return response;
}

/** 只删服务端的会话记录；Cookie 由 `clearAdminSessionCookie` 在响应上清。 */
async function revokeAdminSession(): Promise<void> {
	const cookieStore = await cookies();
	const token = cookieStore.get('admin_session')?.value;
	if (!token) return;
	const { storage } = await resolveAdminRequestRuntime();
	await storage.repositories.adminAccess.deleteSession(await hashSessionToken(token));
}

export async function POST(request: Request) {
	try {
		await revokeAdminSession();

		const portal = await proxyPortalLogout({
			logoutUrl: process.env.PORTAL_LOGOUT_URL,
			cookieHeader: request.headers.get('cookie'),
		});

		if (!portal.ok) {
			// 事件枚举只到 logout：用 path 记录失败原因，便于日志检索
			logAdminAuthEvent('admin.auth.logout', request, { path: '/portal-logout-failed' });
			// 管理台会话已删，清除头照发；门户返回失败仍如实回 502
			return clearAdminSessionCookie(
				Response.json({ success: false, message: portal.message }, { status: 502 }),
			);
		}

		logAdminAuthEvent('admin.auth.logout', request);
		const response = Response.json({
			success: true,
			message: 'Logout successful',
			portal: !portal.skipped,
		});
		for (const cookie of portal.setCookies) {
			response.headers.append('set-cookie', cookie);
		}
		return clearAdminSessionCookie(response);
	} catch (error) {
		console.error('Logout API error:', error);
		return Response.json({ success: false, message: 'Internal server error' }, { status: 500 });
	}
}

export async function DELETE(request: Request) {
	try {
		await revokeAdminSession();
		logAdminAuthEvent('admin.auth.logout', request);
		return clearAdminSessionCookie(
			Response.json({ success: true, message: 'Logout successful' }),
		);
	} catch (error) {
		console.error('Logout API error:', error);
		return Response.json({ success: false, message: 'Internal server error' }, { status: 500 });
	}
}
