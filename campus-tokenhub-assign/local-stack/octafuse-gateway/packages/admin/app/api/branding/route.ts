/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-13.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 门户品牌：学校名称 + 学校 Logo 的地址。
 *
 * 管理台是 SPA，标签栏标题与 favicon 由浏览器侧设置，所以这里只回「是什么」，
 * 由客户端决定怎么用（`DocumentTitle`）。地址是**管理台自身的根相对路径**，
 * 浏览器侧统一用 `adminApiPath()` 补公网前缀。
 *
 * 公开接口：登录页也要显示学校品牌，因此不做鉴权；读不到（未共库/查询失败）返回空值，
 * 前端回落到产品名与内置图标。
 */
import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { readPortalBranding } from '@/lib/portal-branding';

export const dynamic = 'force-dynamic';

export type PortalBrandingPayload = {
	schoolName: string | null;
	/** 未配置 Logo 时为 null */
	logoUrl: string | null;
};

export async function GET(): Promise<Response> {
	try {
		const { storage } = await resolveAdminRequestRuntime();
		const branding = await readPortalBranding(storage.client);
		const payload: PortalBrandingPayload = {
			schoolName: branding.schoolName,
			logoUrl: branding.logo ? `/api/branding/logo?v=${branding.logo.version}` : null,
		};
		return Response.json(payload, { headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } });
	} catch {
		// 连库失败也要给页面一个可用的答案：沿用产品名与内置图标
		return Response.json(
			{ schoolName: null, logoUrl: null } satisfies PortalBrandingPayload,
			{ status: 200, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } },
		);
	}
}
