/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 导入模板的默认限流来自门户 `portal.app_config`：
 * 读到就用，读不到（未共库 / 表缺失 / 查询失败）返回空值，不能让模板下载失败。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GatewayDatabaseClient } from '@octafuse/core';
import { readPortalQuotaDefaults } from './portal-quota-defaults';

function postgresClient(handler: (sql: string) => unknown): GatewayDatabaseClient {
	return {
		driver: 'postgres',
		raw: (strings: TemplateStringsArray) => Promise.resolve(handler(strings.join(''))),
	} as unknown as GatewayDatabaseClient;
}

describe('readPortalQuotaDefaults', () => {
	it('读 portal.app_config 的两列默认限流', async () => {
		const queries: string[] = [];
		const defaults = await readPortalQuotaDefaults(
			postgresClient((sql) => {
				queries.push(sql);
				return [{ default_rate_limit_rpm: 50, default_rate_limit_tpm: 1_000_000 }];
			}),
		);

		assert.deepEqual(defaults, { rpm: 50, tpm: 1_000_000 });
		assert.equal(queries.length, 1);
		assert.match(queries[0], /portal\.app_config/);
	});

	it('列为空 / 无行时返回 null（门户没配默认值）', async () => {
		assert.deepEqual(
			await readPortalQuotaDefaults(
				postgresClient(() => [{ default_rate_limit_rpm: null, default_rate_limit_tpm: null }]),
			),
			{ rpm: null, tpm: null },
		);
		assert.deepEqual(
			await readPortalQuotaDefaults(postgresClient(() => [])),
			{ rpm: null, tpm: null },
		);
	});

	it('查询失败 / 无连接 / 非 Postgres 时回落空值，不抛错', async () => {
		assert.deepEqual(
			await readPortalQuotaDefaults(
				postgresClient(() => {
					throw new Error('relation "portal.app_config" does not exist');
				}),
			),
			{ rpm: null, tpm: null },
		);
		assert.deepEqual(await readPortalQuotaDefaults(undefined), { rpm: null, tpm: null });
		assert.deepEqual(
			await readPortalQuotaDefaults({ driver: 'mysql', raw: () => [] } as unknown as GatewayDatabaseClient),
			{ rpm: null, tpm: null },
		);
	});
});
