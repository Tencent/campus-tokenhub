/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-13.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 学校 Logo 的二进制回传（管理台 favicon 用）。
 *
 * 门户把 Logo 存成 data URL，这里解出来直接返回，避免把 base64 塞进 JSON / HTML。
 * 未配置时 404；SVG 与门户同样加 CSP sandbox 并禁止嗅探，防止被当作同源脚本执行。
 * URL 带内容指纹（`?v=`），所以可以放心让浏览器缓存。
 */
import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { readPortalBranding, type PortalLogo } from '@/lib/portal-branding';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
	let logo: PortalLogo | null = null;
	try {
		const { storage } = await resolveAdminRequestRuntime();
		logo = (await readPortalBranding(storage.client)).logo;
	} catch {
		logo = null;
	}

	if (!logo) {
		return Response.json(
			{ success: false, message: '尚未配置 Logo', code: 'logo_absent' },
			{ status: 404 },
		);
	}

	const isSvg = logo.type === 'image/svg+xml';
	return new Response(new Uint8Array(logo.bytes), {
		status: 200,
		headers: {
			'content-type': logo.type,
			'content-length': String(logo.bytes.byteLength),
			// 声明类型必须被遵守，不允许浏览器嗅探成别的类型
			'x-content-type-options': 'nosniff',
			'cache-control': 'public, max-age=300',
			...(isSvg
				? {
						'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
						'content-disposition': 'attachment; filename="logo.svg"',
					}
				: {}),
		},
	});
}
