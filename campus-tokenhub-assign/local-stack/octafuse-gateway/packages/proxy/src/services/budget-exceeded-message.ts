/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-28.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 额度不足（`gateway.budget_exceeded`）的统一提示文案。
 *
 * 原来的 `Budget exceeded` 只说了「被拒了」，用户既不知道原因、也不知道下一步该找谁，
 * 只能反复重试。这里用一句友好的中文把「发生了什么 + 下一步找谁」讲清，不报具体金额。
 *
 * 约束（不要破坏）：
 * - `error` 仍是**字符串**（老版 Agent 的 flat-error 检测依赖这一点）；
 * - `code` 仍是 `gateway.budget_exceeded`（门户 Playground 与 e2e 按 code 判定）；
 * - 文案保持单行，不加换行。
 */
import { computeTotalRemaining } from '@octafuse/core';

export type BudgetExceededInput = {
	budgetMax: number | null;
	budgetSpent: number;
	walletGranted: number;
	walletSpent: number;
	/** 当日赠送剩余（鉴权快照或按模型精确值）；不传按 0 */
	grantRemaining?: number;
	budgetPeriod?: string | null;
	/** 本次请求的预估费用；只用来区分「额度已用完」与「剩余额度不足」，不展示金额 */
	requiredCost?: number;
	/** 该模型专属场景：账户池已空且该模型的赠送额度也已用完 */
	modelId?: string;
};

const PERIOD_HINT = '周期额度会在下个周期自动重置；';

/**
 * 生成 403 `gateway.budget_exceeded` 的 `error` 文案。
 *
 * 三种情形（都只给结论和下一步，不报金额）：
 * - 账户可用额度为 0（含赠送）→ 「额度已用完」；
 * - 还有余额、但不够支付本次请求 → 「剩余额度不足」；
 * - 账户周期 / 永久池都空、该模型赠送也用完 → 点明是「这个模型暂无可用额度」。
 */
export function budgetExceededMessage(input: BudgetExceededInput): string {
	const total = computeTotalRemaining(
		input.budgetMax,
		input.budgetSpent,
		input.walletGranted,
		input.walletSpent,
		input.grantRemaining ?? 0
	);
	const hasBalance = (total ?? 0) > 0;
	const period = input.budgetPeriod && input.budgetPeriod !== 'none' ? PERIOD_HINT : '';

	if (input.modelId) {
		return `当前模型（${input.modelId}）暂无可用额度。如需继续使用，请联系管理员开通或提升额度。`;
	}
	if (input.requiredCost != null && hasBalance) {
		return '剩余额度不足，暂时无法完成本次调用。如需继续使用，请联系管理员提升额度。';
	}
	return `额度已用完，暂时无法继续调用。${period}如需继续使用，请联系管理员提升额度。`;
}

/** 鉴权上下文里与额度相关的最小字段集（`ApiKeyContext` / `AuthenticatedApiKey` / `McpCaller` 都满足）。 */
export type BudgetKeyLike = {
	budgetMax: number | null;
	budgetSpent: number;
	walletGranted: number;
	walletSpent: number;
	budgetPeriod?: string | null;
};

/**
 * 路由侧便捷入口：直接把鉴权上下文 + 本次预检结果转成文案。
 *
 * `grantRemaining` / `requiredCost` 由调用方按**本次判定口径**传入——
 * 各路由的余额判定并不都含赠送池（`apiKeyHasBalance` / `canAfford*Cost` 只看周期 + 永久），
 * 传错会让文案里的结论（用完 / 不足）与实际拦截原因对不上。
 */
export function budgetExceededMessageForKey(
	key: BudgetKeyLike,
	extra: { grantRemaining?: number; requiredCost?: number; modelId?: string } = {}
): string {
	return budgetExceededMessage({
		budgetMax: key.budgetMax,
		budgetSpent: key.budgetSpent,
		walletGranted: key.walletGranted,
		walletSpent: key.walletSpent,
		budgetPeriod: key.budgetPeriod,
		...extra,
	});
}
