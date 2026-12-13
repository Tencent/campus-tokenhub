/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-13.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 部门树根节点的展示名来自门户 `portal.app_config.school_name`：
 * 读到就用，读不到（未共库 / 表缺失 / 查询失败）返回 null，树照常显示占位名。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GatewayDatabaseClient } from '@octafuse/core';
import { readPortalSchoolName } from './portal-school-name';

function postgresClient(handler: (sql: string) => unknown): GatewayDatabaseClient {
	return {
		driver: 'postgres',
		raw: (strings: TemplateStringsArray) => Promise.resolve(handler(strings.join(''))),
	} as unknown as GatewayDatabaseClient;
}

describe('readPortalSchoolName', () => {
	it('读 portal.app_config.school_name', async () => {
		const queries: string[] = [];
		const name = await readPortalSchoolName(
			postgresClient((sql) => {
				queries.push(sql);
				return [{ school_name: ' 腾讯教育演示校 ' }];
			}),
		);

		assert.equal(name, '腾讯教育演示校');
		assert.match(queries[0], /portal\.app_config/);
	});

	it('空值 / 无行时返回 null', async () => {
		assert.equal(await readPortalSchoolName(postgresClient(() => [{ school_name: null }])), null);
		assert.equal(await readPortalSchoolName(postgresClient(() => [{ school_name: '   ' }])), null);
		assert.equal(await readPortalSchoolName(postgresClient(() => [])), null);
	});

	it('查询失败 / 无连接 / 非 Postgres 时返回 null，不抛错', async () => {
		assert.equal(
			await readPortalSchoolName(
				postgresClient(() => {
					throw new Error('relation "portal.app_config" does not exist');
				}),
			),
			null,
		);
		assert.equal(await readPortalSchoolName(undefined), null);
		assert.equal(
			await readPortalSchoolName({
				driver: 'mysql',
				raw: () => [],
			} as unknown as GatewayDatabaseClient),
			null,
		);
	});
});
