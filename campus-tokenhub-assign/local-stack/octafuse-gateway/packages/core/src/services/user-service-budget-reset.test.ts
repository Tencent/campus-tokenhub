/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-30.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */
/**
 * 预算周期重置边界：一律落在业务时区自然日 0 点（本校定制，与上游差异）。
 *
 * 上游 `computeFirstReset` = 「建号时刻 + 1 周期」，14:36 建号 → 每月 14:36 重置。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	addMonthsToBusinessDateKey,
	advanceByBudgetPeriod,
	alignBudgetResetToMidnight,
	businessDateKeyOf,
	businessDateKeyStartUtc,
} from '../lib/business-timezone';
import { computeFirstReset, isBudgetResetDue, maybeResetBudget } from './user-service';

const SHANGHAI = 'Asia/Shanghai';
/** 2026-11-26 14:36:08.9 北京时间，等价于用户看到的「12/26 14:36」那条数据的建号时刻 */
const CREATED_AT = new Date('2026-11-26T06:36:08.900Z');

test('computeFirstReset 按业务时区 0 点推进一个月', () => {
	// 北京 11/26 14:36 → 北京 12/26 00:00（= 12/25 16:00Z）
	assert.equal(computeFirstReset('monthly', SHANGHAI, CREATED_AT), '2026-12-25T16:00:00.000Z');
	// 同一时刻按 UTC 口径 → 12/26 00:00Z
	assert.equal(computeFirstReset('monthly', 'UTC', CREATED_AT), '2026-12-26T00:00:00.000Z');
});

test('computeFirstReset daily / weekly 也落在 0 点', () => {
	assert.equal(computeFirstReset('daily', SHANGHAI, CREATED_AT), '2026-11-26T16:00:00.000Z');
	assert.equal(computeFirstReset('weekly', SHANGHAI, CREATED_AT), '2026-12-02T16:00:00.000Z');
});

test('computeFirstReset 月底按目标月天数夹紧', () => {
	// 北京 2027-01-31 12:00 → 北京 2027-02-28 00:00
	const endOfMonth = new Date('2027-01-31T04:00:00.000Z');
	assert.equal(computeFirstReset('monthly', SHANGHAI, endOfMonth), '2027-02-27T16:00:00.000Z');
});

test('computeFirstReset none 周期返回空串', () => {
	assert.equal(computeFirstReset('none', SHANGHAI, CREATED_AT), '');
});

test('maybeResetBudget 未到期时原样返回', () => {
	const result = maybeResetBudget(
		'monthly',
		'2026-12-25T16:00:00.000Z',
		3.5,
		100,
		100,
		SHANGHAI,
		CREATED_AT
	);
	assert.equal(result.budget_reset_at, '2026-12-25T16:00:00.000Z');
	assert.equal(result.budget_spent, 3.5);
	assert.equal(result.budget_max, 100);
});

test('maybeResetBudget 旧数据（14:36 边界）在到期后收敛到 0 点', () => {
	// 存量：北京 12/26 14:36；到 12/27 触发懒重置 → 北京 2027-01-26 00:00
	const result = maybeResetBudget(
		'monthly',
		'2026-12-26T06:36:08.900Z',
		8,
		100,
		100,
		SHANGHAI,
		new Date('2026-12-27T00:00:00.000Z')
	);
	assert.equal(result.budget_reset_at, '2027-01-25T16:00:00.000Z');
	assert.equal(result.budget_spent, 0);
	assert.equal(result.budget_max, 100);
});

test('maybeResetBudget 跨多个周期追赶后仍落在 0 点', () => {
	// 北京 9/26 00:00 起，到 11-30 14:00Z 才被读 → 应推到 12/26 00:00
	const result = maybeResetBudget(
		'monthly',
		'2026-09-25T16:00:00.000Z',
		42,
		50,
		50,
		SHANGHAI,
		new Date('2026-11-30T14:00:00.000Z')
	);
	assert.equal(result.budget_reset_at, '2026-12-25T16:00:00.000Z');
	assert.equal(result.budget_spent, 0);
});

test('maybeResetBudget daily 追赶后落在次日 0 点', () => {
	const result = maybeResetBudget(
		'daily',
		'2026-09-25T16:00:00.000Z',
		5,
		10,
		10,
		SHANGHAI,
		new Date('2026-11-30T14:00:00.000Z')
	);
	// 北京 11/30 22:00 → 次日北京 12/01 00:00
	assert.equal(result.budget_reset_at, '2026-11-30T16:00:00.000Z');
});

test('isBudgetResetDue 只认已到期且有周期的行', () => {
	const now = new Date('2026-11-30T00:00:00.000Z');
	assert.equal(isBudgetResetDue('monthly', '2026-11-29T16:00:00.000Z', now), true);
	assert.equal(isBudgetResetDue('monthly', '2026-12-01T16:00:00.000Z', now), false);
	assert.equal(isBudgetResetDue('none', '2026-11-29T16:00:00.000Z', now), false);
	assert.equal(isBudgetResetDue('monthly', null, now), false);
	assert.equal(isBudgetResetDue('monthly', 'not-a-date', now), false);
});

test('时区工具：日期 key 与 0 点互相还原', () => {
	assert.equal(businessDateKeyOf(CREATED_AT, SHANGHAI), '2026-11-26');
	assert.equal(businessDateKeyOf(CREATED_AT, 'UTC'), '2026-11-26');
	// UTC 06:36 在北京是 14:36，但 UTC 03:00 在北京已是 11:00、在 UTC 仍是同日 03:00
	assert.equal(businessDateKeyOf(new Date('2026-11-26T20:00:00.000Z'), SHANGHAI), '2026-11-27');
	assert.equal(businessDateKeyStartUtc('2026-11-26', SHANGHAI).toISOString(), '2026-11-25T16:00:00.000Z');
	assert.equal(businessDateKeyStartUtc('2026-11-26', 'UTC').toISOString(), '2026-11-26T00:00:00.000Z');
});

test('addMonthsToBusinessDateKey 处理跨年与月底夹紧', () => {
	assert.equal(addMonthsToBusinessDateKey('2026-12-26', 1), '2027-01-26');
	assert.equal(addMonthsToBusinessDateKey('2026-01-31', 1), '2026-02-28');
	assert.equal(addMonthsToBusinessDateKey('2026-01-31', 13), '2027-02-28');
});

test('advanceByBudgetPeriod 不保留时分秒', () => {
	assert.equal(
		advanceByBudgetPeriod(new Date('2026-12-26T06:36:08.900Z'), 'monthly', SHANGHAI).toISOString(),
		'2027-01-25T16:00:00.000Z'
	);
});

test('alignBudgetResetToMidnight 把存量 14:36 对齐到 0 点', () => {
	const now = new Date('2026-11-30T14:00:00.000Z');
	// 未来时刻：同日 0 点，日期不变
	assert.equal(
		alignBudgetResetToMidnight('monthly', '2026-12-26T06:36:08.900Z', SHANGHAI, now),
		'2026-12-25T16:00:00.000Z'
	);
	// 已过期：先归零再按周期推到未来
	assert.equal(
		alignBudgetResetToMidnight('monthly', '2026-11-26T06:36:08.900Z', SHANGHAI, now),
		'2026-12-25T16:00:00.000Z'
	);
	// none / null / 非法值原样返回
	assert.equal(alignBudgetResetToMidnight('none', '2026-12-26T06:36:08.900Z', SHANGHAI, now), '2026-12-26T06:36:08.900Z');
	assert.equal(alignBudgetResetToMidnight('monthly', null, SHANGHAI, now), null);
	assert.equal(alignBudgetResetToMidnight('monthly', 'bad', SHANGHAI, now), 'bad');
});
