/**
 * 按模型赠送池的纯函数：有效期、模型范围、顺序消耗。
 *
 * 账本只在 Postgres 部署启用（`user_model_grants`，迁移 0041 + 0042），这里不碰 IO，
 * 便于把「跨零点过期、模型不匹配、多笔顺序消耗」这类边界全部用单测锁住。
 *
 * 关键口径：
 * - `kind='daily'` 用**请求发起时刻**判定过期（`expiresAt > atMs`），不是记账时刻；
 * - `kind='permanent'` 不过期（`expiresAt` 为 null）；
 * - `modelIds` 为空数组表示**不限模型**（等价于原来的钱包额度语义）；
 * - 消耗顺序：先每日（按过期时间升序），再永久（按创建时间升序）。
 */
import { roundGatewayMoney } from '../lib/money-precision';
import { computePeriodRemaining } from './wallet-balance';

export type GrantKind = 'daily' | 'permanent';

export type ModelDailyGrant = {
	id: string;
	/** 缺省按 daily 处理（兼容 0041 写入的行） */
	kind?: GrantKind;
	businessDay: string;
	/** 这笔赠送可用于哪些模型；空数组 = 不限模型 */
	modelIds: readonly string[];
	granted: number;
	spent: number;
	/** daily：业务日次日 00:00；permanent：null */
	expiresAt: string | Date | null;
	createdAt?: string | Date | null;
};

export type GrantAllocation = {
	grantId: string;
	amount: number;
	/** 这笔分配来自每日池还是永久池 */
	kind: GrantKind;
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
/** 有 `kind` 时以它为准；老数据没有 kind 时按「有无过期时间」推断。 */
export function grantKind(grant: Pick<ModelDailyGrant, 'kind' | 'expiresAt'>): GrantKind {
	if (grant.kind) return grant.kind;
	return toMs(grant.expiresAt) == null ? 'permanent' : 'daily';
}

export function isGrantActive(
	grant: Pick<ModelDailyGrant, 'kind' | 'modelIds' | 'expiresAt'>,
	modelId: string,
	atMs: number
): boolean {
	if (grant.modelIds.length > 0 && !grant.modelIds.includes(modelId)) return false;
	if (grantKind(grant) === 'permanent') return true;
	// 每日池必须有明确的过期时间；缺失视为不可用，避免脏数据被当成永久额度
	const expiresAt = toMs(grant.expiresAt);
	return expiresAt != null && expiresAt > atMs;
}

function createdMs(grant: ModelDailyGrant): number {
	return toMs(grant.createdAt) ?? 0;
}

function expiresMs(grant: ModelDailyGrant): number {
	return toMs(grant.expiresAt) ?? Number.POSITIVE_INFINITY;
}

function isPermanent(grant: ModelDailyGrant): boolean {
	return grantKind(grant) === 'permanent';
}

/** 命中的赠送，按「先每日、后永久」排序；同组按过期时间 / 创建时间升序。 */
export function listActiveGrantsForModel(
	grants: readonly ModelDailyGrant[],
	modelId: string,
	atMs: number
): ModelDailyGrant[] {
	return grants
		.filter((grant) => isGrantActive(grant, modelId, atMs) && grantRemaining(grant) > 0)
		.slice()
		.sort((a, b) => {
			const group = Number(isPermanent(a)) - Number(isPermanent(b));
			if (group !== 0) return group;
			if (isPermanent(a)) {
				return createdMs(a) - createdMs(b) || a.id.localeCompare(b.id);
			}
			return expiresMs(a) - expiresMs(b) || createdMs(a) - createdMs(b) || a.id.localeCompare(b.id);
		});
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
			if (grantKind(grant) === 'permanent') {
				return grant.modelIds.length === 0 || (modelId ? grant.modelIds.includes(modelId) : true);
			}
			const expiresAt = toMs(grant.expiresAt);
			if (expiresAt == null || expiresAt <= atMs) return false;
			if (grant.modelIds.length === 0) return true;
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
		out.push({ grantId: grant.id, amount: take, kind: isPermanent(grant) ? 'permanent' : 'daily' });
		rest = roundGatewayMoney(rest - take);
	}
	return { allocations: out, fromGrant: roundGatewayMoney(charged - rest) };
}

/**
 * 四段拆分：**每日赠送 → 周期额度 → 永久赠送 → 永久钱包**。
 *
 * 每日赠送当天就过期，先吃；周期额度按月清零，排在永久赠送前面；
 * 永久赠送与共享钱包都不过期，放最后。这样可以避免「学校发的月度额度过期浪费」。
 *
 * `walletRemaining` 传入时对钱包做余额钳制：钱包是最后一池，没有下一池可回落，
 * 不钳制就会把 `wallet_spent` 扣到超过 `wallet_granted`（永久额度显示为负）。
 * 钳掉的部分记为 `uncollected`（平台不追缴），与 0027 迁移「超支不追缴」口径一致。
 * 不传（`undefined`）保持旧行为，供尚未接入钱包快照的调用方使用。
 */
export function splitChargeWithGrants(
	cost: number,
	dailyAllocated: number,
	permanentAllocated: number,
	periodRemaining: number | null,
	walletRemaining?: number
): {
	fromGrant: number;
	fromDailyGrant: number;
	fromPermanentGrant: number;
	fromBudget: number;
	fromWallet: number;
	/** 因钱包余额不足而未扣的部分；不传 `walletRemaining` 时恒为 0 */
	uncollected: number;
} {
	const charged = roundGatewayMoney(cost);
	if (charged <= 0) {
		return {
			fromGrant: 0,
			fromDailyGrant: 0,
			fromPermanentGrant: 0,
			fromBudget: 0,
			fromWallet: 0,
			uncollected: 0,
		};
	}
	const fromDailyGrant = Math.min(Math.max(0, roundGatewayMoney(dailyAllocated)), charged);
	let rest = roundGatewayMoney(charged - fromDailyGrant);

	let fromBudget = 0;
	if (periodRemaining == null) {
		fromBudget = rest;
		rest = 0;
	} else {
		fromBudget = Math.min(rest, Math.max(0, roundGatewayMoney(periodRemaining)));
		rest = roundGatewayMoney(rest - fromBudget);
	}

	const fromPermanentGrant = Math.min(Math.max(0, roundGatewayMoney(permanentAllocated)), rest);
	rest = roundGatewayMoney(rest - fromPermanentGrant);

	// 钱包是最后一池：没有下一池可回落，必须按余额钳制，否则 wallet_spent 会超过 wallet_granted。
	const walletCap =
		walletRemaining === undefined ? rest : Math.max(0, roundGatewayMoney(walletRemaining));
	const fromWallet = Math.min(rest, walletCap);

	return {
		fromGrant: roundGatewayMoney(fromDailyGrant + fromPermanentGrant),
		fromDailyGrant,
		fromPermanentGrant,
		fromBudget,
		fromWallet: roundGatewayMoney(fromWallet),
		uncollected: roundGatewayMoney(rest - fromWallet),
	};
}

/** 旧签名（单池）保留：等价于「全是每日池」。 */
export function splitChargeWithGrant(
	cost: number,
	grantAllocated: number,
	periodRemaining: number | null,
	walletRemaining?: number
): { fromGrant: number; fromBudget: number; fromWallet: number } {
	const split = splitChargeWithGrants(cost, grantAllocated, 0, periodRemaining, walletRemaining);
	return { fromGrant: split.fromGrant, fromBudget: split.fromBudget, fromWallet: split.fromWallet };
}

/**
 * 从预算快照做四段拆分；无快照时余下部分整笔走周期（与旧路径一致）。
 *
 * 快照带 `walletGranted` / `walletSpent` 时按钱包余额钳制（见 `splitChargeWithGrants`）；
 * 两者都缺省时保持旧行为。
 */
export function splitChargeFromGrantSnapshot(
	snapshot: {
		budgetMax: number | null;
		budgetSpent: number;
		walletGranted?: number;
		walletSpent?: number;
	} | null,
	chargedCost: number,
	dailyAllocated: number,
	permanentAllocated: number = 0
): {
	fromGrant: number;
	fromDailyGrant: number;
	fromPermanentGrant: number;
	fromBudget: number;
	fromWallet: number;
	uncollected: number;
	afterPeriodSpent: number;
} {
	const periodRemaining = snapshot
		? computePeriodRemaining(snapshot.budgetMax, snapshot.budgetSpent)
		: null;
	const walletRemaining =
		snapshot && snapshot.walletGranted !== undefined && snapshot.walletSpent !== undefined
			? roundGatewayMoney(snapshot.walletGranted) - roundGatewayMoney(snapshot.walletSpent)
			: undefined;
	const split = splitChargeWithGrants(
		chargedCost,
		dailyAllocated,
		permanentAllocated,
		periodRemaining,
		walletRemaining
	);
	const beforeSpent = snapshot?.budgetSpent ?? 0;
	return {
		...split,
		afterPeriodSpent: roundGatewayMoney(beforeSpent + split.fromBudget),
	};
}

/**
 * 按拆分结果裁剪分配：周期额度够用时不要把永久赠送也扣掉。
 *
 * 拆分决定「这一笔各池各出多少」，事务只应消费被允许的部分，
 * 否则会出现「日志写周期、实际扣永久」的不一致。
 */
export function capGrantAllocations(
	allocations: readonly GrantAllocation[],
	fromDaily: number,
	fromPermanent: number
): GrantAllocation[] {
	let dailyLeft = Math.max(0, roundGatewayMoney(fromDaily));
	let permanentLeft = Math.max(0, roundGatewayMoney(fromPermanent));
	const out: GrantAllocation[] = [];
	for (const allocation of allocations) {
		const left = allocation.kind === 'permanent' ? permanentLeft : dailyLeft;
		if (left <= 0) continue;
		const amount = roundGatewayMoney(Math.min(allocation.amount, left));
		if (amount <= 0) continue;
		out.push({ ...allocation, amount });
		if (allocation.kind === 'permanent') {
			permanentLeft = roundGatewayMoney(permanentLeft - amount);
		} else {
			dailyLeft = roundGatewayMoney(dailyLeft - amount);
		}
	}
	return out;
}
