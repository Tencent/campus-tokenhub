/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-10.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 门户管理员名单（`portal.admins`）读取契约。
 *
 * 关键区分：`ok` + 空数组 = 「表在、没人」；`unavailable` = 「读不到」。
 * 后者必须让调用方 fail-closed，否则共库前提不成立时会静默提权。
 *
 * 表名必须与门户 `ADMINS_TABLE` 一致：合并后只有 `portal.admins`；
 * 旧 schema 已不存在，也不再做回退读取（回退会掩盖迁移失败）。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GatewayDatabaseClient } from '@octafuse/core';
import { readPortalLocalAdminSub, readPortalMemberAdminSubs } from './portal-admin-store';

/** 桩：与 postgres.js 一致，`raw` 作为标签模板函数使用；表名是插值，要拼回去 */
function postgresClient(handler: (sql: string) => unknown): GatewayDatabaseClient {
	return {
		driver: 'postgres',
		raw: (strings: TemplateStringsArray, ...values: unknown[]) =>
			Promise.resolve(
				handler(
					strings.reduce(
						(acc, part, index) => acc + part + (index < values.length ? String(values[index]) : ''),
						''
					)
				)
			),
	} as unknown as GatewayDatabaseClient;
}

describe('readPortalMemberAdminSubs', () => {
	it('只读 portal.admins，且每个请求只查一次', async () => {
		const queries: string[] = [];
		const result = await readPortalMemberAdminSubs(
			postgresClient((sql) => {
				queries.push(sql);
				return [];
			}),
		);

		assert.deepEqual(result, { status: 'ok', subs: [] });
		assert.equal(queries.length, 1);
		assert.match(queries[0], /portal\.admins/);
	});

	it('读出名单并去掉空白项', async () => {
		const result = await readPortalMemberAdminSubs(
			postgresClient(() => [{ sub: '100051:1012173' }, { sub: '  ' }, { sub: '100051:2' }]),
		);

		assert.deepEqual(result, { status: 'ok', subs: ['100051:1012173', '100051:2'] });
	});

	it('表存在但没人时返回 ok + 空数组（不是 unavailable）', async () => {
		const result = await readPortalMemberAdminSubs(postgresClient(() => []));

		assert.deepEqual(result, { status: 'ok', subs: [] });
	});

	it('只读 portal.admins：失败时不再回退旧 schema', async () => {
		const queries: string[] = [];
		const result = await readPortalMemberAdminSubs(
			postgresClient((sql) => {
				queries.push(sql);
				throw new Error('relation "portal.admins" does not exist');
			}),
		);

		assert.deepEqual(result, { status: 'unavailable', reason: 'query' });
		assert.equal(queries.length, 1);
		assert.match(queries[0], /portal\.admins/);
	});

	it('没给连接时返回 unavailable:no_client', async () => {
		assert.deepEqual(await readPortalMemberAdminSubs(undefined), {
			status: 'unavailable',
			reason: 'no_client',
		});
	});

	it('非 Postgres 驱动不尝试查询', async () => {
		let called = false;
		const client = {
			driver: 'mysql',
			raw: () => {
				called = true;
				return Promise.resolve([]);
			},
		} as unknown as GatewayDatabaseClient;

		assert.deepEqual(await readPortalMemberAdminSubs(client), {
			status: 'unavailable',
			reason: 'driver',
		});
		assert.equal(called, false);
	});
});

describe('readPortalLocalAdminSub', () => {
	it('读出部署管理员账号并拼成 local:<username>', async () => {
		const queries: string[] = [];
		const result = await readPortalLocalAdminSub(
			postgresClient((sql) => {
				queries.push(sql);
				return [{ local_admin_username: 'admin' }];
			}),
		);

		assert.deepEqual(result, { status: 'ok', sub: 'local:admin' });
		assert.equal(queries.length, 1);
		assert.match(queries[0], /portal\.login_config/);
	});

	it('账号名按门户口径归一（去空白 + 小写）', async () => {
		const result = await readPortalLocalAdminSub(
			postgresClient(() => [{ local_admin_username: '  Admin ' }]),
		);

		assert.deepEqual(result, { status: 'ok', sub: 'local:admin' });
	});

	it('账号名为空 / NULL / 无行时 sub 为 null（凭据已清空）', async () => {
		for (const rows of [[{ local_admin_username: '' }], [{ local_admin_username: null }], []]) {
			const result = await readPortalLocalAdminSub(postgresClient(() => rows));
			assert.deepEqual(result, { status: 'ok', sub: null });
		}
	});

	it('查询失败时返回 unavailable:query（调用方 fail-closed）', async () => {
		const result = await readPortalLocalAdminSub(
			postgresClient(() => {
				throw new Error('relation "portal.login_config" does not exist');
			}),
		);

		assert.deepEqual(result, { status: 'unavailable', reason: 'query' });
	});

	it('没给连接 / 非 Postgres 驱动时不查询', async () => {
		assert.deepEqual(await readPortalLocalAdminSub(undefined), {
			status: 'unavailable',
			reason: 'no_client',
		});

		let called = false;
		const client = {
			driver: 'mysql',
			raw: () => {
				called = true;
				return Promise.resolve([]);
			},
		} as unknown as GatewayDatabaseClient;

		assert.deepEqual(await readPortalLocalAdminSub(client), {
			status: 'unavailable',
			reason: 'driver',
		});
		assert.equal(called, false);
	});
});
