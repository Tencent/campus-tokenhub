/**
 * 按模型每日赠送池的纯函数：有效期、模型范围、顺序消耗。
 *
 * 账本只在 Postgres 部署启用（`user_model_daily_grants`），这里不碰 IO，便于把
 * 「跨零点过期、模型不匹配、多笔顺序消耗」这类边界全部用单测锁住。
 *
 * 关键口径：
 * - 过期用**请求发起时刻**判定（`expiresAt > atMs`），不是记账时刻；
 * - 一笔赠送可覆盖多个模型（`modelIds` 数组），这些模型共享同一笔金额；
 * - 同一模型有多笔时按 `createdAt` 升序消耗（早领的先用）。
 */
import { roundGatewayMoney } from '../lib/money-precision';
import { computePeriodRemaining, splitChargeAcrossPools } from './wallet-balance';

export type ModelDailyGrant = {
	id: string;
	businessDay: string;
	/** 这笔赠送可用于哪些模型 */
	modelIds: readonly string[];
	granted: number;
	spent: number;
	/** 绝对时间（业务日次日 00:00） */
	expiresAt: string | Date;
	createdAt?: string | Date | null;
};

export type GrantAllocation = {
	grantId: string;
	amount: number;
};

function toMs(value: string | Date | null | undefined): number | null {
	if (!value) return null;
	if (value instanceof Date) {
		const ms = value.getTime();
		return Number.isFinite(ms) ? ms : null;
	}
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : null;
}

/** 剩余 = max(0, granted − spent)，按网关金额精度取整。 */
export function grantRemaining(grant: Pick<ModelDailyGrant, 'granted' | 'spent'>): number {
	return Math.max(0, roundGatewayMoney(grant.granted) - roundGatewayMoney(grant.spent));
}

/** 该赠送在 `atMs` 时刻是否仍有效、且覆盖 `modelId`；余额是否为 0 由调用方判断。 */
export function isGrantActive(
	grant: Pick<ModelDailyGrant, 'modelIds' | 'expiresAt'>,
	modelId: string,
	atMs: number
): boolean {
	const expiresAt = toMs(grant.expiresAt);
	if (expiresAt == null || expiresAt <= atMs) return false;
	return grant.modelIds.includes(modelId);
}

function createdMs(grant: ModelDailyGrant): number {
	return toMs(grant.createdAt) ?? 0;
}

/** 命中的赠送，按创建时间升序（同时间用 id 兜底保证稳定）。 */
export function listActiveGrantsForModel(
	grants: readonly ModelDailyGrant[],
	modelId: string,
	atMs: number
): ModelDailyGrant[] {
	return grants
		.filter((grant) => isGrantActive(grant, modelId, atMs) && grantRemaining(grant) > 0)
		.slice()
		.sort((a, b) => createdMs(a) - createdMs(b) || a.id.localeCompare(b.id));
}

/**
 * 剩余总额。`modelId` 为空时统计该用户当日全部有效赠送（鉴权阶段还没有模型信息时用）。
 */
export function sumGrantRemaining(
	grants: readonly ModelDailyGrant[],
	atMs: number,
	modelId?: string
): number {
	const total = grants
		.filter((grant) => {
			const expiresAt = toMs(grant.expiresAt);
			if (expiresAt == null || expiresAt <= atMs) return false;
			return modelId ? grant.modelIds.includes(modelId) : true;
		})
		.reduce((sum, grant) => sum + grantRemaining(grant), 0);
	return roundGatewayMoney(total);
}

/**
 * 把一笔费用分配到赠送池：按顺序吃，单笔不足就吃下一笔。
 * 返回的 `allocations` 会逐笔用条件更新落库；失败的部分由调用方回落到周期/永久额度。
 */
export function allocateGrantCharge(
	grants: readonly ModelDailyGrant[],
	modelId: string,
	atMs: number,
	cost: number
): { allocations: GrantAllocation[]; fromGrant: number } {
	const charged = roundGatewayMoney(cost);
	if (charged <= 0) {
		return { allocations: [], fromGrant: 0 };
	}
	const out: GrantAllocation[] = [];
	let rest = charged;
	for (const grant of listActiveGrantsForModel(grants, modelId, atMs)) {
		if (rest <= 0) break;
		const take = roundGatewayMoney(Math.min(rest, grantRemaining(grant)));
		if (take <= 0) continue;
		out.push({ grantId: grant.id, amount: take });
		rest = roundGatewayMoney(rest - take);
	}
	return { allocations: out, fromGrant: roundGatewayMoney(charged - rest) };
}

/**
 * 三池拆分：先吃已经分配好的赠送金额，余下按「周期 → 永久」走原逻辑。
 *
 * 不直接改 `splitChargeAcrossPools` 的返回值，是为了让现有 100+ 条额度用例保持逐位不变。
 */
export function splitChargeWithGrant(
	cost: number,
	grantAllocated: number,
	periodRemaining: number | null
): { fromGrant: number; fromBudget: number; fromWallet: number } {
	const charged = roundGatewayMoney(cost);
	if (charged <= 0) {
		return { fromGrant: 0, fromBudget: 0, fromWallet: 0 };
	}
	const fromGrant = Math.min(Math.max(0, roundGatewayMoney(grantAllocated)), charged);
	const rest = roundGatewayMoney(charged - fromGrant);
	const { fromBudget, fromWallet } = splitChargeAcrossPools(rest, periodRemaining);
	return { fromGrant, fromBudget, fromWallet };
}

/** 从预算快照做三池拆分；无快照时余下部分整笔走周期（与旧路径一致）。 */
export function splitChargeFromGrantSnapshot(
	snapshot: { budgetMax: number | null; budgetSpent: number } | null,
	chargedCost: number,
	grantAllocated: number
): { fromGrant: number; fromBudget: number; fromWallet: number; afterPeriodSpent: number } {
	const periodRemaining = snapshot
		? computePeriodRemaining(snapshot.budgetMax, snapshot.budgetSpent)
		: null;
	const split = splitChargeWithGrant(chargedCost, grantAllocated, periodRemaining);
	const beforeSpent = snapshot?.budgetSpent ?? 0;
	return {
		...split,
		afterPeriodSpent: roundGatewayMoney(beforeSpent + split.fromBudget),
	};
}
