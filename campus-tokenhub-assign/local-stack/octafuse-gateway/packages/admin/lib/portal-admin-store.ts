/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-10.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 门户管理员名单（`portal.admins`）的只读访问。
 *
 * 门户是管理员名单的唯一权威：`resolvePortalAdmin` 只认引导账号 + `portal.admins`
 * （`ADMIN_EMAILS` 白名单与 owner 兜底都已移除）。管理台复用门户会话，因此每次请求
 * 都按同一张表复核一次，撤权即时生效，不缓存。
 *
 * 合并后只有 `portal` 一个 schema；不做旧 schema 回退——回退只会把「迁移没跑完」
 * 掩盖成「名单读不到」，反而更难排查。
 *
 * 与门户共库（同一个 `DATABASE_URL`）是本模块的前提；不共库或非 Postgres 驱动时
 * 返回 `unavailable`，调用方 fail-closed。
 */
import type { GatewayDatabaseClient } from '@octafuse/core';

/**
 * - `ok`：读到表，`subs` 可能为空数组（表在、但还没有管理员）
 * - `unavailable`：没给连接 / 非 Postgres 驱动 / 查询失败（表不存在、无权限、连不上）
 *
 * 两者必须区分：`ok` + 空数组表示「名单确实为空」，`unavailable` 表示「不知道」；
 * 两种都由调用方拒绝放行。
 */
export type PortalAdminStoreResult =
	| { status: 'ok'; subs: string[] }
	| { status: 'unavailable'; reason: 'no_client' | 'driver' | 'query' };

/**
 * 名单表固定为门户的 `admins`（与 `portalTable('admins')` 一致）。
 *
 * 表名写字面量、不用模板插值：postgres.js 的标签模板会把插值当**参数**
 * （生成 `select sub from $1`，直接语法错误）；这里也没有外部输入需要转义。
 */
export async function readPortalMemberAdminSubs(
	client?: GatewayDatabaseClient,
): Promise<PortalAdminStoreResult> {
	if (!client) return { status: 'unavailable', reason: 'no_client' };
	if (client.driver !== 'postgres') return { status: 'unavailable', reason: 'driver' };

	try {
		const rows = await client.raw<{ sub: string }[]>`
			select sub from portal.admins
		`;
		return { status: 'ok', subs: collectSubs(rows) };
	} catch {
		return { status: 'unavailable', reason: 'query' };
	}
}

function collectSubs(rows: { sub: string }[]): string[] {
	const subs: string[] = [];
	for (const row of rows) {
		const sub = typeof row.sub === 'string' ? row.sub.trim() : '';
		if (sub) subs.push(sub);
	}
	return subs;
}

/**
 * 部署管理员（引导期账号密码登录）的 sub：`local:<username>`。
 *
 * 这个身份**不可能**出现在 `portal.admins` 里——名单按 `school_id:user_id` 校验格式，
 * 而它由门户 `localAdminIdentity()` 固定拼成 `local:` 前缀。门户 `resolvePortalAdmin`
 * 对它显式放行（`isLocalAdminSub`），管理台因此必须按同一口径复核，否则会出现
 * 「门户能进设置页、管理台报无权限」。
 *
 * 与名单一样**读不到即拒绝**：共库不可达时不能猜。
 * - `ok` + `sub: null`：库里有这行、但账号名为空（凭据已清空）
 * - `unavailable`：没给连接 / 非 Postgres / 查询失败
 */
export type PortalLocalAdminResult =
	| { status: 'ok'; sub: string | null }
	| { status: 'unavailable'; reason: 'no_client' | 'driver' | 'query' };

export async function readPortalLocalAdminSub(
	client?: GatewayDatabaseClient,
): Promise<PortalLocalAdminResult> {
	if (!client) return { status: 'unavailable', reason: 'no_client' };
	if (client.driver !== 'postgres') return { status: 'unavailable', reason: 'driver' };

	try {
		const rows = await client.raw<{ local_admin_username: string | null }[]>`
			select local_admin_username from portal.login_config
		`;
		const raw = rows[0]?.local_admin_username;
		// 门户签发会话时会把账号名归一成小写（`localAdminIdentity`），这里同一口径
		const username = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
		return { status: 'ok', sub: username ? `local:${username}` : null };
	} catch {
		return { status: 'unavailable', reason: 'query' };
	}
}
