import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GatewayRepositories } from '@octafuse/core';
import { ModelGrantUnsupportedError } from '@octafuse/core';
import {
	ModelGrantValidationError,
	createAdminModelDailyGrant,
	listAdminModelDailyGrants,
} from './model-grants-service';

/** 非 PG 的假仓储：读配置正常，写入走 `ModelGrantUnsupportedError`。 */
function fakeRepos(): GatewayRepositories {
	return {
		systemConfig: {
			getConfig: async () => 'Asia/Shanghai',
		},
	} as unknown as GatewayRepositories;
}

test('金额必须为正', async () => {
	for (const amount of [0, -1, 'abc', undefined]) {
		await assert.rejects(
			createAdminModelDailyGrant(fakeRepos(), 'u1', {
				amount,
				model_ids: ['deepseek-v3.2'],
				external_ref: 'portal-activity/a/u1/2026-12-10',
			}),
			(error: unknown) => error instanceof ModelGrantValidationError
		);
	}
});

test('model_ids 必须是非空字符串数组', async () => {
	for (const modelIds of [undefined, null, ['', '  '], 'deepseek-v3.2', [1, 2], ['valid', null]]) {
		await assert.rejects(
			createAdminModelDailyGrant(fakeRepos(), 'u1', {
				amount: 5,
				model_ids: modelIds,
				external_ref: 'portal-activity/a/u1/2026-12-10',
			}),
			(error: unknown) => error instanceof ModelGrantValidationError
		);
	}
});

test('显式空数组表示全模型，继续进入存储层', async () => {
	await assert.rejects(createAdminModelDailyGrant(fakeRepos(), 'u1', {
		amount: 5, model_ids: [], external_ref: 'all-models',
	}), ModelGrantUnsupportedError);
});

test('external_ref 必填', async () => {
	await assert.rejects(
		createAdminModelDailyGrant(fakeRepos(), 'u1', {
			amount: 5,
			model_ids: ['deepseek-v3.2'],
			external_ref: '   ',
		}),
		(error: unknown) => error instanceof ModelGrantValidationError
	);
});

test('非 Postgres 部署抛出 ModelGrantUnsupportedError', async () => {
	await assert.rejects(
		createAdminModelDailyGrant(fakeRepos(), 'u1', {
			amount: 5,
			model_ids: ['deepseek-v3.2'],
			external_ref: 'portal-activity/a/u1/2026-12-10',
		}),
		(error: unknown) => error instanceof ModelGrantUnsupportedError
	);
});

test('查询在非 Postgres 部署返回空数组', async () => {
	assert.deepEqual(await listAdminModelDailyGrants(fakeRepos(), 'u1'), []);
});
