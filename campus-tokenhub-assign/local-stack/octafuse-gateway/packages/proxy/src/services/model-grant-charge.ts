/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-10.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 扣费前把费用分配到「按模型每日赠送池」。
 *
 * 四条扣费路径（文本 / 图片 / 音频 / 工具）共用这一份查询，避免各写一遍：
 * - 业务日按**请求发起时刻**算（不是记账时刻），跨 00:00 的请求仍吃当天额度；
 * - 账本只在 Postgres 有，`listActiveModelGrants` 在其它驱动返回空数组，等价「没有赠送」；
 * - 返回的 `allocations` 交给 `insertRequestUsageAndChargeTx` 逐笔条件扣减，
 *   并发下扣不到的部分自动回落周期/永久额度。
 */
import {
	allocateGrantCharge,
	listActiveModelGrantsForUser,
	sumGrantRemaining,
	type GatewayRepositories,
	type GrantAllocation,
} from '@octafuse/core';

export type GrantChargePlan = {
	allocations: GrantAllocation[];
	fromGrant: number;
	/** 每日池可扣部分（当天过期，最先扣） */
	fromDaily: number;
	/** 永久池可扣部分（不过期，排在周期额度之后） */
	fromPermanent: number;
};

export const EMPTY_GRANT_PLAN: GrantChargePlan = { allocations: [], fromGrant: 0, fromDaily: 0, fromPermanent: 0 };

/** 取该模型在请求发起日的赠送分配；无赠送或非 PG 时返回空计划。 */
export async function planModelGrantCharge(
	repos: GatewayRepositories,
	userId: string,
	modelId: string | null | undefined,
	cost: number,
	requestStartedAt: Date
): Promise<GrantChargePlan> {
	if (!modelId || cost <= 0) {
		return EMPTY_GRANT_PLAN;
	}
	try {
		// 每日 + 永久一起取：永久池可能领了很多天，按业务日查会漏
		const grants = await listActiveModelGrantsForUser(repos, userId, requestStartedAt);
		if (grants.length === 0) {
			return EMPTY_GRANT_PLAN;
		}
		const plan = allocateGrantCharge(grants, modelId, requestStartedAt.getTime(), cost);
		const fromDaily = plan.allocations
			.filter((item) => item.kind === 'daily')
			.reduce((sum, item) => sum + item.amount, 0);
		const fromPermanent = plan.allocations
			.filter((item) => item.kind === 'permanent')
			.reduce((sum, item) => sum + item.amount, 0);
		return { ...plan, fromDaily, fromPermanent };
	} catch (error) {
		// 赠送是附加能力：读不到就按「没有赠送」继续，不能因为账本异常阻断计费主链路
		console.warn(
			`[Gateway Grant] plan failed user=${userId} model=${modelId}: ${error instanceof Error ? error.message : String(error)}`
		);
		return EMPTY_GRANT_PLAN;
	}
}

/**
 * 鉴权阶段的可用赠送总额（还没有模型信息）。
 *
 * 只用来「别把有赠送的用户误判为余额不足」；具体扣减时再按模型精确分配。
 */
export async function sumActiveGrantRemaining(
	repos: GatewayRepositories,
	userId: string,
	at: Date = new Date()
): Promise<number> {
	try {
		const grants = await listActiveModelGrantsForUser(repos, userId, at);
		if (grants.length === 0) return 0;
		return sumGrantRemaining(grants, at.getTime());
	} catch (error) {
		console.warn(
			`[Gateway Grant] sum failed user=${userId}: ${error instanceof Error ? error.message : String(error)}`
		);
		return 0;
	}
}

/**
 * 该模型当前可用的赠送总额（每日 + 永久 + 不限模型）。
 *
 * 鉴权阶段只能按总额近似；模型解析出来后用它做一次精确预检，
 * 否则「只给 A 模型送了额度」的用户去调 B 模型也会被放行。
 */
export async function sumModelGrantRemaining(
	repos: GatewayRepositories,
	userId: string,
	modelId: string,
	at: Date = new Date()
): Promise<number> {
	try {
		const grants = await listActiveModelGrantsForUser(repos, userId, at);
		if (grants.length === 0) return 0;
		return sumGrantRemaining(grants, at.getTime(), modelId);
	} catch (error) {
		console.warn(
			`[Gateway Grant] model sum failed user=${userId} model=${modelId}: ${error instanceof Error ? error.message : String(error)}`
		);
		return 0;
	}
}
