/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-13.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 门户「学校名称」的只读访问（`portal.app_config.school_name`）。
 *
 * 为什么管理台要读它：部门树的根节点是迁移脚本建的占位行（名称固定为「学校」），
 * 而管理员看到的应该是本校名字——根节点在语义上就是「这所学校」。
 * 只读、失败即回退：未共库 / 表缺失 / 查询失败时返回 null，树照常展示占位名。
 *
 * 表名写字面量、不用模板插值：postgres.js 的标签模板会把插值当**参数**
 * （生成 `select ... from $1`，语法错误）。
 */
import type { GatewayDatabaseClient } from '@octafuse/core';

export async function readPortalSchoolName(
	client?: GatewayDatabaseClient,
): Promise<string | null> {
	if (!client || client.driver !== 'postgres') return null;

	try {
		const rows = await client.raw<{ school_name: string | null }[]>`
			select school_name from portal.app_config
		`;
		const name = rows[0]?.school_name;
		const trimmed = typeof name === 'string' ? name.trim() : '';
		return trimmed ? trimmed : null;
	} catch {
		return null;
	}
}
