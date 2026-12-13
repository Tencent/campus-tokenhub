/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-13.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 管理台的品牌来自门户 `portal.app_config.school_name / logo`：
 * 读到就用，读不到（未共库 / 表缺失 / 查询失败）返回空值，页面回落到默认品牌。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GatewayDatabaseClient } from '@octafuse/core';
import { EMPTY_BRANDING, readPortalBranding } from './portal-branding';

function postgresRow(row: { school_name?: unknown; logo?: unknown }) {
	return { school_name: null, logo: null, ...row };
}

function postgresClient(handler: (sql: string) => unknown): GatewayDatabaseClient {
	return {
		driver: 'postgres',
		raw: (strings: TemplateStringsArray) => Promise.resolve(handler(strings.join(''))),
	} as unknown as GatewayDatabaseClient;
}

const PNG_DATA_URL = `data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}`;

describe('readPortalBranding', () => {
	it('读 portal.app_config 的校名与 Logo', async () => {
		const queries: string[] = [];
		const branding = await readPortalBranding(
			postgresClient((sql) => {
				queries.push(sql);
				return [postgresRow({ school_name: ' 腾讯教育演示校 ', logo: PNG_DATA_URL })];
			}),
		);

		assert.equal(branding.schoolName, '腾讯教育演示校');
		assert.equal(branding.logo?.type, 'image/png');
		assert.equal(branding.logo?.bytes.toString(), 'png-bytes');
		// 内容指纹随 Logo 内容变化，用于给 favicon URL 做缓存失效
		assert.match(branding.logo?.version ?? '', /^[0-9a-f]{8}$/);
		assert.match(queries[0], /portal\.app_config/);
	});

	it('Logo 非 data URL / 类型不在白名单时忽略，不影响校名', async () => {
		const branding = await readPortalBranding(
			postgresClient(() => [
				postgresRow({ school_name: '某某大学', logo: 'https://example.com/logo.png' }),
			]),
		);
		assert.equal(branding.schoolName, '某某大学');
		assert.equal(branding.logo, null);

		const gif = await readPortalBranding(
			postgresClient(() => [
				postgresRow({ logo: `data:image/gif;base64,${Buffer.from('gif').toString('base64')}` }),
			]),
		);
		assert.equal(gif.logo, null);
	});

	it('空值 / 无行时返回空品牌', async () => {
		assert.deepEqual(
			await readPortalBranding(postgresClient(() => [postgresRow({ school_name: '   ' })])),
			EMPTY_BRANDING,
		);
		// 门户未配置校名时存的是占位值，按「没配」处理，前端才能回落到产品名
		assert.deepEqual(
			await readPortalBranding(postgresClient(() => [postgresRow({ school_name: '学校' })])),
			EMPTY_BRANDING,
		);
		assert.deepEqual(await readPortalBranding(postgresClient(() => [])), EMPTY_BRANDING);
	});

	it('查询失败 / 无连接 / 非 Postgres 时返回空品牌，不抛错', async () => {
		assert.deepEqual(
			await readPortalBranding(
				postgresClient(() => {
					throw new Error('relation "portal.app_config" does not exist');
				}),
			),
			EMPTY_BRANDING,
		);
		assert.deepEqual(await readPortalBranding(undefined), EMPTY_BRANDING);
		assert.deepEqual(
			await readPortalBranding({
				driver: 'mysql',
				raw: () => [],
			} as unknown as GatewayDatabaseClient),
			EMPTY_BRANDING,
		);
	});
});
