/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-13.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 门户品牌（学校名称 + 学校 Logo）的只读访问（`portal.app_config.school_name / logo`）。
 *
 * 为什么管理台要读它：管理台的标签栏标题、favicon、部门树根节点都应该显示本校信息，
 * 而不是上游产品名与内置图标。门户把 Logo 存成 data URL，这边解出二进制由自己的路由回传，
 * 管理台就不需要依赖门户前缀下的接口。
 *
 * 只读、失败即回退：未共库 / 表缺失 / 查询失败时返回空值，页面照常展示默认品牌。
 *
 * 表名写字面量、不用模板插值：postgres.js 的标签模板会把插值当**参数**
 * （生成 `select ... from $1`，语法错误）。
 */
import { createHash } from 'node:crypto';
import type { GatewayDatabaseClient } from '@octafuse/core';

/** 允许的 Logo 类型，与门户上传侧（`LOGO_ALLOWED_TYPES`）保持一致 */
const ALLOWED_LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/svg+xml']);

/**
 * 门户没配校名时的默认值（`portal` 侧 `config.ts` 的兜底）。按「未配置」处理，
 * 管理台才能回落到产品名，而不是把标签栏写成「学校」。
 */
const PLACEHOLDER_SCHOOL_NAME = '学校';

export type PortalLogo = {
	/** MIME（白名单内） */
	type: string;
	/** 解码后的原始字节 */
	bytes: Buffer;
	/** 内容指纹：换 Logo 后 URL 随之变化，浏览器不会继续用缓存里的旧图 */
	version: string;
};

export type PortalBranding = {
	schoolName: string | null;
	logo: PortalLogo | null;
};

export const EMPTY_BRANDING: PortalBranding = { schoolName: null, logo: null };

/** 只接受 data URL，且 MIME 必须在白名单内（与门户上传校验同一口径） */
function parseLogoDataUrl(value: unknown): PortalLogo | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	// 不用 `/s` 标志：本包的 TS target 低于 es2018，`[\s\S]` 等价且不受限制
	const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(trimmed);
	if (!match) return null;

	const type = match[1].toLowerCase();
	if (!ALLOWED_LOGO_TYPES.has(type)) return null;

	try {
		const bytes = Buffer.from(match[2], 'base64');
		if (bytes.byteLength === 0) return null;
		return {
			type,
			bytes,
			version: createHash('sha1').update(trimmed).digest('hex').slice(0, 8),
		};
	} catch {
		return null;
	}
}

export async function readPortalBranding(
	client?: GatewayDatabaseClient,
): Promise<PortalBranding> {
	if (!client || client.driver !== 'postgres') return EMPTY_BRANDING;

	try {
		const rows = await client.raw<{ school_name: string | null; logo: string | null }[]>`
			select school_name, logo from portal.app_config
		`;
		const row = rows[0];
		if (!row) return EMPTY_BRANDING;
		const rawName = typeof row.school_name === 'string' ? row.school_name.trim() : '';
		const schoolName = rawName && rawName !== PLACEHOLDER_SCHOOL_NAME ? rawName : '';
		return {
			schoolName: schoolName || null,
			logo: parseLogoDataUrl(row.logo),
		};
	} catch {
		return EMPTY_BRANDING;
	}
}
