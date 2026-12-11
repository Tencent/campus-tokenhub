/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 门户「开户默认限流」的只读访问（`portal.app_config.default_rate_limit_rpm / tpm`）。
 *
 * 为什么管理台要读它：用户导入模板要把 RPM / TPM 预填成**门户当前默认值**，
 * 否则管理员每次导入都得回门户设置页抄一遍数字，抄错了还会在导入时静默收紧额度。
 *
 * 口径与门户 `readDefaultRateLimit()` 一致：两列都可空，空 = 该项不设默认。
 * 读不到（未共库 / 驱动不对 / 表缺失 / 查询失败）时返回空值而不是报错——
 * 模板本身仍可用，只是预填格留空，不能因为一个「锦上添花」的默认值把导入入口打死。
 *
 * 表名写字面量、不用模板插值：postgres.js 的标签模板会把插值当**参数**
 * （生成 `select ... from $1`，语法错误）。
 */
import type { GatewayDatabaseClient } from '@octafuse/core';

export type PortalQuotaDefaults = {
	/** 每分钟请求数上限；`null` 表示门户未配置 */
	rpm: number | null;
	/** 每分钟 token 吞吐上限；`null` 表示门户未配置 */
	tpm: number | null;
};

export const EMPTY_QUOTA_DEFAULTS: PortalQuotaDefaults = { rpm: null, tpm: null };

function toLimit(value: unknown): number | null {
	// 注意空串 / NULL：`Number('')` 是 0，会把「没配默认值」写成「默认禁止调用」
	if (value === null || value === undefined) return null;
	const text = typeof value === 'number' ? String(value) : String(value).trim();
	if (!text) return null;
	const parsed = Number(text);
	if (!Number.isFinite(parsed) || parsed < 0) return null;
	return Math.floor(parsed);
}

export async function readPortalQuotaDefaults(
	client?: GatewayDatabaseClient,
): Promise<PortalQuotaDefaults> {
	if (!client || client.driver !== 'postgres') return EMPTY_QUOTA_DEFAULTS;

	try {
		const rows = await client.raw<
			{ default_rate_limit_rpm: number | null; default_rate_limit_tpm: number | null }[]
		>`
			select default_rate_limit_rpm, default_rate_limit_tpm from portal.app_config
		`;
		const row = rows[0];
		if (!row) return EMPTY_QUOTA_DEFAULTS;
		return {
			rpm: toLimit(row.default_rate_limit_rpm),
			tpm: toLimit(row.default_rate_limit_tpm),
		};
	} catch {
		return EMPTY_QUOTA_DEFAULTS;
	}
}
