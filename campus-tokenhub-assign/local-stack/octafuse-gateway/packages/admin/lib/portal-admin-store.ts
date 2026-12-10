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
