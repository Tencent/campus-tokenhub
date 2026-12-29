import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	allocateGrantCharge,
	capGrantAllocations,
	grantRemaining,
	isGrantActive,
	listActiveGrantsForModel,
	splitChargeFromGrantSnapshot,
	splitChargeWithGrant,
	sumGrantRemaining,
	type ModelDailyGrant,
} from './model-grant';

const DAY = '2026-12-10';
const NOON = Date.parse('2026-12-10T12:00:00Z');
const NEXT_MIDNIGHT = '2026-12-11T00:00:00Z';

function grant(overrides: Partial<ModelDailyGrant> = {}): ModelDailyGrant {
	return {
		id: 'g1',
		businessDay: DAY,
		modelIds: ['deepseek-v3.2'],
		granted: 5,
		spent: 0,
		expiresAt: NEXT_MIDNIGHT,
		createdAt: '2026-12-10T01:00:00Z',
		...overrides,
	};
}

test('剩余额度不会为负', () => {
	assert.equal(grantRemaining({ granted: 5, spent: 2.5 }), 2.5);
	assert.equal(grantRemaining({ granted: 5, spent: 6 }), 0);
	assert.equal(grantRemaining({ granted: 0, spent: 0 }), 0);
});

test('有效期以请求发起时刻判定，模型必须在范围内', () => {
	assert.equal(isGrantActive(grant(), 'deepseek-v3.2', NOON), true);
	assert.equal(isGrantActive(grant(), 'glm-4', NOON), false);
	// 空 model_ids = 不限模型
	assert.equal(isGrantActive(grant({ modelIds: [] }), 'glm-4', NOON), true);
	// 永久池：expiresAt 为 null 时不会过期
	assert.equal(isGrantActive(grant({ kind: 'permanent', expiresAt: null }), 'deepseek-v3.2', NOON), true);
	// 发起时刻早于过期时间即有效，即使记账时已过 0 点
	const justBeforeExpiry = Date.parse('2026-12-10T23:59:59Z');
	assert.equal(isGrantActive(grant(), 'deepseek-v3.2', justBeforeExpiry), true);
	const atExpiry = Date.parse(NEXT_MIDNIGHT);
	assert.equal(isGrantActive(grant(), 'deepseek-v3.2', atExpiry), false);
});

test('按创建时间升序取可用赠送', () => {
	const early = grant({ id: 'g-early', createdAt: '2026-12-10T01:00:00Z' });
	const late = grant({ id: 'g-late', createdAt: '2026-12-10T02:00:00Z' });
	const otherModel = grant({ id: 'g-other', modelIds: ['glm-4'] });
	const exhausted = grant({ id: 'g-empty', granted: 1, spent: 1 });
	const expired = grant({ id: 'g-expired', expiresAt: '2026-12-10T00:00:00Z' });

	const ordered = listActiveGrantsForModel([late, exhausted, otherModel, early, expired], 'deepseek-v3.2', NOON);
	assert.deepEqual(
		ordered.map((item) => item.id),
		['g-early', 'g-late']
	);
});

test('剩余总额：可按模型过滤，也可统计全部', () => {
	const grants = [grant({ id: 'a', granted: 5, spent: 1 }), grant({ id: 'b', modelIds: ['glm-4'], granted: 3 })];
	assert.equal(sumGrantRemaining(grants, NOON), 7);
	assert.equal(sumGrantRemaining(grants, NOON, 'glm-4'), 3);
	assert.equal(sumGrantRemaining(grants, NOON, 'unknown-model'), 0);
});

test('费用分配：单笔吃满、跨池顺序吃、超过总额的部分不计入赠送', () => {
	const first = grant({ id: 'g1', granted: 1, createdAt: '2026-12-10T01:00:00Z' });
	const second = grant({ id: 'g2', granted: 2, createdAt: '2026-12-10T02:00:00Z' });

	assert.deepEqual(allocateGrantCharge([first, second], 'deepseek-v3.2', NOON, 0.6), {
		allocations: [{ grantId: 'g1', amount: 0.6, kind: 'daily' }],
		fromGrant: 0.6,
	});

	assert.deepEqual(allocateGrantCharge([first, second], 'deepseek-v3.2', NOON, 2), {
		allocations: [
			{ grantId: 'g1', amount: 1, kind: 'daily' },
			{ grantId: 'g2', amount: 1, kind: 'daily' },
		],
		fromGrant: 2,
	});

	assert.deepEqual(allocateGrantCharge([first, second], 'deepseek-v3.2', NOON, 5), {
		allocations: [
			{ grantId: 'g1', amount: 1, kind: 'daily' },
			{ grantId: 'g2', amount: 2, kind: 'daily' },
		],
		fromGrant: 3,
	});

	assert.deepEqual(allocateGrantCharge([first], 'deepseek-v3.2', NOON, 0), { allocations: [], fromGrant: 0 });
	assert.deepEqual(allocateGrantCharge([first], 'glm-4', NOON, 1), { allocations: [], fromGrant: 0 });
});

test('三池拆分：赠送优先，余下走周期再走永久', () => {
	assert.deepEqual(splitChargeWithGrant(1, 1, 10), { fromGrant: 1, fromBudget: 0, fromWallet: 0 });
	assert.deepEqual(splitChargeWithGrant(1, 0.4, 0.3), { fromGrant: 0.4, fromBudget: 0.3, fromWallet: 0.3 });
	// 无赠送时与旧实现完全一致
	assert.deepEqual(splitChargeWithGrant(10, 0, 4), { fromGrant: 0, fromBudget: 4, fromWallet: 6 });
	assert.deepEqual(splitChargeWithGrant(5, 0, null), { fromGrant: 0, fromBudget: 5, fromWallet: 0 });
});

test('快照拆分：afterPeriodSpent 只累加周期部分', () => {
	assert.deepEqual(splitChargeFromGrantSnapshot({ budgetMax: 10, budgetSpent: 2 }, 1, 0.5), {
		fromGrant: 0.5,
		fromDailyGrant: 0.5,
		fromPermanentGrant: 0,
		fromBudget: 0.5,
		fromWallet: 0,
		uncollected: 0,
		afterPeriodSpent: 2.5,
	});
	assert.deepEqual(splitChargeFromGrantSnapshot(null, 1, 0), {
		fromGrant: 0,
		fromDailyGrant: 0,
		fromPermanentGrant: 0,
		fromBudget: 1,
		fromWallet: 0,
		uncollected: 0,
		afterPeriodSpent: 1,
	});
});

test('四段顺序：每日 -> 周期 -> 永久 -> 钱包', () => {
	// 每日 0.2，周期剩 0.3，永久 0.4，费用 1 → 每日 0.2 + 周期 0.3 + 永久 0.4 + 钱包 0.1
	assert.deepEqual(splitChargeFromGrantSnapshot({ budgetMax: 1, budgetSpent: 0.7 }, 1, 0.2, 0.4), {
		fromGrant: 0.6,
		fromDailyGrant: 0.2,
		fromPermanentGrant: 0.4,
		fromBudget: 0.3,
		fromWallet: 0.1,
		uncollected: 0,
		afterPeriodSpent: 1,
	});

	// 周期额度足够时，永久赠送不动
	assert.deepEqual(splitChargeFromGrantSnapshot({ budgetMax: 5, budgetSpent: 0 }, 1, 0.2, 0.4), {
		fromGrant: 0.2,
		fromDailyGrant: 0.2,
		fromPermanentGrant: 0,
		fromBudget: 0.8,
		fromWallet: 0,
		uncollected: 0,
		afterPeriodSpent: 0.8,
	});
});

test('钱包按余额钳制：wallet_spent 不会被扣穿 wallet_granted', () => {
	// 周期用尽、永久赠送为 0，钱包只剩 0.05：只能扣 0.05，剩下 0.95 不追缴
	assert.deepEqual(
		splitChargeFromGrantSnapshot(
			{ budgetMax: 1, budgetSpent: 1, walletGranted: 1, walletSpent: 0.95 },
			1,
			0,
			0
		),
		{
			fromGrant: 0,
			fromDailyGrant: 0,
			fromPermanentGrant: 0,
			fromBudget: 0,
			fromWallet: 0.05,
			uncollected: 0.95,
			afterPeriodSpent: 1,
		}
	);

	// 钱包余额为 0：整笔不扣钱包
	assert.deepEqual(
		splitChargeFromGrantSnapshot(
			{ budgetMax: 1, budgetSpent: 1, walletGranted: 0, walletSpent: 0 },
			0.5,
			0,
			0
		),
		{
			fromGrant: 0,
			fromDailyGrant: 0,
			fromPermanentGrant: 0,
			fromBudget: 0,
			fromWallet: 0,
			uncollected: 0.5,
			afterPeriodSpent: 1,
		}
	);

	// 钱包已被扣穿（存量脏数据）：余额按 0 处理，不再继续透支
	assert.deepEqual(
		splitChargeFromGrantSnapshot(
			{ budgetMax: 1, budgetSpent: 1, walletGranted: 1, walletSpent: 1.02 },
			0.2,
			0,
			0
		),
		{
			fromGrant: 0,
			fromDailyGrant: 0,
			fromPermanentGrant: 0,
			fromBudget: 0,
			fromWallet: 0,
			uncollected: 0.2,
			afterPeriodSpent: 1,
		}
	);

	// 钱包余额充足时与旧行为一致
	assert.deepEqual(
		splitChargeFromGrantSnapshot(
			{ budgetMax: 1, budgetSpent: 1, walletGranted: 5, walletSpent: 0 },
			0.3,
			0,
			0
		),
		{
			fromGrant: 0,
			fromDailyGrant: 0,
			fromPermanentGrant: 0,
			fromBudget: 0,
			fromWallet: 0.3,
			uncollected: 0,
			afterPeriodSpent: 1,
		}
	);

	// 旧签名同样支持钳制
	assert.deepEqual(splitChargeWithGrant(1, 0, 0, 0.4), { fromGrant: 0, fromBudget: 0, fromWallet: 0.4 });
	assert.deepEqual(splitChargeWithGrant(1, 0, 0, 0), { fromGrant: 0, fromBudget: 0, fromWallet: 0 });
});

test('按拆分裁剪分配：周期额度够用时不动永久池', () => {
	const allocations = [
		{ grantId: 'g1', amount: 0.2, kind: 'daily' as const },
		{ grantId: 'g2', amount: 0.4, kind: 'permanent' as const },
	];

	// 周期额度足够，永久池不该被扣
	assert.deepEqual(capGrantAllocations(allocations, 0.2, 0), [
		{ grantId: 'g1', amount: 0.2, kind: 'daily' },
	]);

	// 周期不足，永久池出剩余部分
	assert.deepEqual(capGrantAllocations(allocations, 0.2, 0.15), [
		{ grantId: 'g1', amount: 0.2, kind: 'daily' },
		{ grantId: 'g2', amount: 0.15, kind: 'permanent' },
	]);
});
