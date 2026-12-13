/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-13.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 导入模板与新建用户都用门户 `portal.app_config` 的默认值：
 * 读到就用，读不到（未共库 / 表缺失 / 查询失败）返回空值，不能让模板下载或建号失败。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GatewayDatabaseClient } from '@octafuse/core';
import { EMPTY_QUOTA_DEFAULTS, readPortalQuotaDefaults } from './portal-quota-defaults';

function postgresClient(handler: (sql: string) => unknown): GatewayDatabaseClient {
	return {
		driver: 'postgres',
		raw: (strings: TemplateStringsArray) => Promise.resolve(handler(strings.join(''))),
	} as unknown as GatewayDatabaseClient;
}

describe('readPortalQuotaDefaults', () => {
	it('读 portal.app_config 的默认限流与默认额度', async () => {
		const queries: string[] = [];
		const defaults = await readPortalQuotaDefaults(
			postgresClient((sql) => {
				queries.push(sql);
				return [
					{
						default_rate_limit_rpm: 50,
						default_rate_limit_tpm: 1_000_000,
						default_budget_max: 100,
						default_budget_period: 'monthly',
					},
				];
			}),
		);

		assert.deepEqual(defaults, {
			rpm: 50,
			tpm: 1_000_000,
			budgetMax: 100,
			budgetPeriod: 'monthly',
		});
		assert.equal(queries.length, 1);
		assert.match(queries[0], /portal\.app_config/);
	});

	it('列为空 / 无行时返回 null（门户没配默认值）', async () => {
		assert.deepEqual(
			await readPortalQuotaDefaults(
				postgresClient(() => [
					{
						default_rate_limit_rpm: null,
						default_rate_limit_tpm: null,
						default_budget_max: null,
						default_budget_period: null,
					},
				]),
			),
			EMPTY_QUOTA_DEFAULTS,
		);
		assert.deepEqual(await readPortalQuotaDefaults(postgresClient(() => [])), EMPTY_QUOTA_DEFAULTS);
	});

	it('额度周期只认网关支持的取值，非法值当未配置', async () => {
		const defaults = await readPortalQuotaDefaults(
			postgresClient(() => [
				{ default_budget_max: '30', default_budget_period: 'yearly' },
			]),
		);
		assert.equal(defaults.budgetMax, 30);
		assert.equal(defaults.budgetPeriod, null);
	});

	it('查询失败 / 无连接 / 非 Postgres 时回落空值，不抛错', async () => {
		assert.deepEqual(
			await readPortalQuotaDefaults(
				postgresClient(() => {
					throw new Error('relation "portal.app_config" does not exist');
				}),
			),
			EMPTY_QUOTA_DEFAULTS,
		);
		assert.deepEqual(await readPortalQuotaDefaults(undefined), EMPTY_QUOTA_DEFAULTS);
		assert.deepEqual(
			await readPortalQuotaDefaults({
				driver: 'mysql',
				raw: () => [],
			} as unknown as GatewayDatabaseClient),
			EMPTY_QUOTA_DEFAULTS,
		);
	});
});
