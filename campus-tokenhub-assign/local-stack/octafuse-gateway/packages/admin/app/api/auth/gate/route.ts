/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-17.
 * nginx auth_request 门禁端点：管理台页面访问前判定人类管理员会话。
 * - 认证有效（portal_session 带 admin claim 且仍在名单 / 应急 admin_session）→ 204
 * - 否则 → 401，由 nginx error_page 重定向回门户 admin-entry 做 CAS 登录 + 名单判定
 * 判定逻辑复用 resolveAdminCredential，与 /api/auth/check、/api/admin/* 完全一致。
 */
import { cookies } from 'next/headers';
import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { resolveAdminCredential } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
	const noStore = { 'cache-control': 'no-store' };
	try {
		const cookieStore = await cookies();
		const { storage } = await resolveAdminRequestRuntime();
		const resolved = await resolveAdminCredential({
			adminSessionToken: cookieStore.get('admin_session')?.value ?? null,
			portalSessionToken: cookieStore.get('portal_session')?.value ?? null,
			repositories: storage.repositories,
			client: storage.client,
		});
		if (resolved.principal) {
			return new Response(null, { status: 204, headers: noStore });
		}
	} catch (error) {
		console.error('[admin-gate] error:', error);
	}
	return new Response(null, { status: 401, headers: noStore });
}
