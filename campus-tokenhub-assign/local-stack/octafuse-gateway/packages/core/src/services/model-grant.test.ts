import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	allocateGrantCharge,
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
		allocations: [{ grantId: 'g1', amount: 0.6 }],
		fromGrant: 0.6,
	});

	assert.deepEqual(allocateGrantCharge([first, second], 'deepseek-v3.2', NOON, 2), {
		allocations: [
			{ grantId: 'g1', amount: 1 },
			{ grantId: 'g2', amount: 1 },
		],
		fromGrant: 2,
	});

	assert.deepEqual(allocateGrantCharge([first, second], 'deepseek-v3.2', NOON, 5), {
		allocations: [
			{ grantId: 'g1', amount: 1 },
			{ grantId: 'g2', amount: 2 },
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
		fromBudget: 0.5,
		fromWallet: 0,
		afterPeriodSpent: 2.5,
	});
	assert.deepEqual(splitChargeFromGrantSnapshot(null, 1, 0), {
		fromGrant: 0,
		fromBudget: 1,
		fromWallet: 0,
		afterPeriodSpent: 1,
	});
});
