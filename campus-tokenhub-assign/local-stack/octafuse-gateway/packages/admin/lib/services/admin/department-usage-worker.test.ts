import assert from 'node:assert/strict';
import test from 'node:test';
import { isDayFullyComputed } from './department-usage-worker';

const TZ = 'Asia/Shanghai';
// 2026-12-22 业务日结束 = 2026-12-23T00:00:00+08:00
const DAY = '2026-12-22';
const DAY_END_EPOCH = Date.parse('2026-12-23T00:00:00+08:00') / 1000;

test('完整窗口（覆盖到当天结束）的成功记录视为已算完', () => {
	assert.equal(
		isDayFullyComputed({ status: 'success', computedUntilEpoch: DAY_END_EPOCH }, DAY, TZ),
		true
	);
});

test('手动刷新只算到当天中途的成功记录必须重算', () => {
	// 12-22 15:53 手动刷新：窗口上界落在当天中途
	const partial = Date.parse('2026-12-22T15:53:00+08:00') / 1000;
	assert.equal(isDayFullyComputed({ status: 'success', computedUntilEpoch: partial }, DAY, TZ), false);
});

test('未记录窗口上界的存量成功行按未完成处理，触发一次完整重算', () => {
	assert.equal(isDayFullyComputed({ status: 'success', computedUntilEpoch: null }, DAY, TZ), false);
});

test('失败、运行中与缺失记录都不算完成', () => {
	assert.equal(isDayFullyComputed({ status: 'failed', computedUntilEpoch: DAY_END_EPOCH }, DAY, TZ), false);
	assert.equal(isDayFullyComputed({ status: 'running', computedUntilEpoch: DAY_END_EPOCH }, DAY, TZ), false);
	assert.equal(isDayFullyComputed(null, DAY, TZ), false);
});

test('窗口上界按业务时区判定，UTC 部署不会把当天末尾误判成未完成', () => {
	const utcDayEnd = Date.parse('2026-12-23T00:00:00Z') / 1000;
	assert.equal(isDayFullyComputed({ status: 'success', computedUntilEpoch: utcDayEnd }, DAY, 'UTC'), true);
	assert.equal(
		isDayFullyComputed({ status: 'success', computedUntilEpoch: utcDayEnd - 3600 }, DAY, 'UTC'),
		false
	);
});
