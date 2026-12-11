/**
 * Postgres 按模型每日赠送池集成测试（真库）。
 *
 * 需要 `DATABASE_URL`；未设置时整体跳过，保证无 PG 环境（CI）下 `test:unit` 不红。
 * 覆盖：幂等写入、按业务日/过期时间过滤、条件扣减不透支。
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
	createPostgresDatabaseClient,
	type PostgresDatabaseClient,
} from '../../storage/database-client';
import {
	consumeModelGrant,
	insertModelDailyGrant,
	listActiveModelGrantsForUser,
} from './model-grants.impl';

const DATABASE_URL = process.env.DATABASE_URL?.trim() ?? '';
const REQUIRE_PG = process.env.REQUIRE_PG === '1';

if (REQUIRE_PG && !DATABASE_URL) {
	throw new Error('REQUIRE_PG=1 但未设置 DATABASE_URL：集成测试不能静默跳过');
}

const skip = DATABASE_URL ? false : 'DATABASE_URL 未设置，跳过 Postgres 集成测试';

const ID_PREFIX = 'test-grant-';
const USER_ID = `${ID_PREFIX}user`;
const DAY = '2026-12-10';

describe('user_model_daily_grants repository', { skip }, () => {
	let client: PostgresDatabaseClient;

	before(async () => {
		client = await createPostgresDatabaseClient(DATABASE_URL);
		await client.raw.unsafe('DELETE FROM user_model_daily_grants WHERE user_id LIKE $1', [`${ID_PREFIX}%`]);
		await client.raw.unsafe('DELETE FROM users WHERE id LIKE $1', [`${ID_PREFIX}%`]);
		await client.raw.unsafe('INSERT INTO users (id, email) VALUES ($1, $2)', [
			USER_ID,
			'test-grant@example.com',
		]);
	});

	after(async () => {
		await client.raw.unsafe('DELETE FROM user_model_daily_grants WHERE user_id LIKE $1', [`${ID_PREFIX}%`]);
		await client.raw.unsafe('DELETE FROM users WHERE id LIKE $1', [`${ID_PREFIX}%`]);
		await client.raw.end({ timeout: 5 });
	});

	it('同 (user_id, external_ref) 重放返回 duplicate', async () => {
		const first = await insertModelDailyGrant(client, {
			id: `${ID_PREFIX}g1`,
			userId: USER_ID,
			kind: 'daily',
			businessDay: DAY,
			modelIds: ['deepseek-v3.2'],
			granted: 5,
			expiresAt: '2026-12-11T00:00:00.000Z',
			externalRef: `${ID_PREFIX}ref-1`,
		});
		const second = await insertModelDailyGrant(client, {
			id: `${ID_PREFIX}g1-dup`,
			userId: USER_ID,
			kind: 'daily',
			businessDay: DAY,
			modelIds: ['deepseek-v3.2'],
			granted: 5,
			expiresAt: '2026-12-11T00:00:00.000Z',
			externalRef: `${ID_PREFIX}ref-1`,
		});

		assert.equal(first.status, 'applied');
		assert.equal(second.status, 'duplicate');
		assert.equal(second.grant.id, `${ID_PREFIX}g1`);
	});

	it('按有效期过滤，永久池不过期', async () => {
		// 已过期的每日赠送
		await insertModelDailyGrant(client, {
			id: `${ID_PREFIX}g2`,
			userId: USER_ID,
			kind: 'daily',
			businessDay: '2026-12-09',
			modelIds: ['glm-4'],
			granted: 3,
			expiresAt: '2026-12-10T00:00:00.000Z',
			externalRef: `${ID_PREFIX}ref-2`,
		});
		// 永久赠送：不限模型
		await insertModelDailyGrant(client, {
			id: `${ID_PREFIX}g3`,
			userId: USER_ID,
			kind: 'permanent',
			businessDay: '2026-12-01',
			modelIds: [],
			granted: 8,
			expiresAt: null,
			externalRef: `${ID_PREFIX}ref-3`,
		});

		const active = await listActiveModelGrantsForUser(client, USER_ID, new Date('2026-12-10T12:00:00Z'));
		assert.deepEqual(
			active.map((item) => item.id),
			[`${ID_PREFIX}g1`, `${ID_PREFIX}g3`]
		);
		assert.equal(active[1].kind, 'permanent');
		assert.equal(active[1].expiresAt, null);
		assert.deepEqual(active[1].modelIds, []);

		// 发起时刻已过 0 点：前一天那笔不再有效，永久那笔仍在
		const afterMidnight = await listActiveModelGrantsForUser(
			client,
			USER_ID,
			new Date('2026-12-11T00:00:01Z')
		);
		assert.deepEqual(
			afterMidnight.map((item) => item.id),
			[`${ID_PREFIX}g3`]
		);
	});

	it('条件扣减不会透支', async () => {
		const ok = await client.drizzle.transaction((tx) => consumeModelGrant(tx, `${ID_PREFIX}g1`, 5));
		assert.equal(ok, true);

		const overshoot = await client.drizzle.transaction((tx) =>
			consumeModelGrant(tx, `${ID_PREFIX}g1`, 0.01)
		);
		assert.equal(overshoot, false);

		const rows = await listActiveModelGrantsForUser(client, USER_ID, new Date('2026-12-10T12:00:00Z'));
		const grant = rows.find((item: { id: string }) => item.id === `${ID_PREFIX}g1`);
		assert.ok(grant);
		assert.equal(grant.spent, 5);
		assert.equal(grant.granted, 5);
	});
});
