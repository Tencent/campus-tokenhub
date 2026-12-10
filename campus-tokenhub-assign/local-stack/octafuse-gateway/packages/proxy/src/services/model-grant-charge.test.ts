import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GatewayRepositories } from '@octafuse/core';
import { EMPTY_GRANT_PLAN, planModelGrantCharge, sumActiveGrantRemaining } from './model-grant-charge';

function fakeRepos(overrides: Partial<GatewayRepositories> = {}): GatewayRepositories {
	return {
		systemConfig: { getConfig: async () => 'Asia/Shanghai' },
		...overrides,
	} as unknown as GatewayRepositories;
}

test('无模型或零费用时不做任何查询', async () => {
	let queried = false;
	const repos = fakeRepos({
		systemConfig: {
			getConfig: async () => {
				queried = true;
				return 'Asia/Shanghai';
			},
		},
	} as unknown as Partial<GatewayRepositories>);

	assert.deepEqual(await planModelGrantCharge(repos, 'u1', null, 1, new Date()), EMPTY_GRANT_PLAN);
	assert.deepEqual(await planModelGrantCharge(repos, 'u1', 'deepseek-v3.2', 0, new Date()), EMPTY_GRANT_PLAN);
	assert.equal(queried, false);
});

test('账本不可用（非 PG / 读库失败）时按「没有赠送」继续', async () => {
	const repos = fakeRepos({
		systemConfig: {
			getConfig: async () => {
				throw new Error('db down');
			},
		},
	} as unknown as Partial<GatewayRepositories>);

	assert.deepEqual(await planModelGrantCharge(repos, 'u1', 'deepseek-v3.2', 1, new Date()), EMPTY_GRANT_PLAN);
	assert.equal(await sumActiveGrantRemaining(repos, 'u1'), 0);
});

test('无数据库客户端时读取返回 0 而不是抛错', async () => {
	const repos = fakeRepos();
	assert.equal(await sumActiveGrantRemaining(repos, 'u1'), 0);
});
