/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-26.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * `isPortalAdminStillAllowed` 的判定契约。
 *
 * 目的只有一个：**门户管理员页加进来的人，管理台必须认**，并且撤权后立即不认。
 * 判定口径与门户 `resolvePortalAdmin` 严格一致：学校管理员只认名单（读不到即拒绝，
 * fail-closed；邮箱白名单已彻底移除），部署管理员 `local:<username>` 按共享的
 * `portal.login_config` 复核。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GatewayDatabaseClient } from '@octafuse/core';
import { isPortalAdminStillAllowed } from './portal-admin-guard';

const OWNER = '100051:1012173';
const LISTED = '100051:2000001';
const LOCAL = 'local:admin';

type ClientInput = {
	/** `portal.admins` 的返回；传 Error 表示查询失败 */
	subs?: { sub: string }[] | Error;
	/** `portal.login_config.local_admin_username`；传 Error 表示查询失败 */
	localAdminUsername?: string | null | Error;
};

function postgresClient({ subs = [], localAdminUsername = null }: ClientInput = {}): GatewayDatabaseClient {
	return {
		driver: 'postgres',
		raw: async (strings: TemplateStringsArray) => {
			const sql = strings.join('');
			if (sql.includes('portal.admins')) {
				if (subs instanceof Error) throw subs;
				return subs;
			}
			if (sql.includes('portal.login_config')) {
				if (localAdminUsername instanceof Error) throw localAdminUsername;
				return [{ local_admin_username: localAdminUsername }];
			}
			throw new Error(`unexpected query: ${sql}`);
		},
	} as unknown as GatewayDatabaseClient;
}

function repositories(owner: string | null = OWNER) {
	return { systemConfig: { getConfig: async () => owner } };
}

describe('isPortalAdminStillAllowed', () => {
	it('名单里的人放行（owner 不匹配也必须放行）', async () => {
		const allowed = await isPortalAdminStillAllowed(
			{ sub: LISTED, email: '' },
			repositories('someone-else'),
			postgresClient({ subs: [{ sub: OWNER }, { sub: LISTED }] }),
		);

		assert.equal(allowed, true);
	});

	it('名单非空但没命中 → 拒绝，即使这个 sub 是初始化 owner', async () => {
		const asOwner = await isPortalAdminStillAllowed(
			{ sub: OWNER, email: '' },
			repositories(OWNER),
			postgresClient({ subs: [{ sub: LISTED }] }),
		);
		assert.equal(asOwner, false);

		const outsider = await isPortalAdminStillAllowed(
			{ sub: '100051:3000003', email: '' },
			repositories(OWNER),
			postgresClient({ subs: [{ sub: LISTED }] }),
		);
		assert.equal(outsider, false);
	});

	it('邮箱不再参与判定：不在名单里就拒绝，哪怕邮箱曾在白名单里', async () => {
		const allowed = await isPortalAdminStillAllowed(
			{ sub: '100051:3000003', email: 'boss@school.edu' },
			repositories(OWNER),
			postgresClient({ subs: [{ sub: LISTED }] }),
		);

		assert.equal(allowed, false);
	});

	it('名单为空 → 拒绝（不再回落 owner，避免两套口径）', async () => {
		const allowed = await isPortalAdminStillAllowed(
			{ sub: OWNER, email: '' },
			repositories(OWNER),
			postgresClient({ subs: [] }),
		);

		assert.equal(allowed, false);
	});

	it('读不到名单表时拒绝（fail-closed，不再回落 owner）', async () => {
		const allowed = await isPortalAdminStillAllowed(
			{ sub: OWNER, email: '' },
			repositories(OWNER),
			postgresClient({ subs: new Error('relation "portal.admins" does not exist') }),
		);

		assert.equal(allowed, false);
	});

	it('没有连接时（网关独立部署）一律拒绝，机器密钥走 Bearer', async () => {
		assert.equal(
			await isPortalAdminStillAllowed({ sub: OWNER, email: '' }, repositories(OWNER)),
			false,
		);
		assert.equal(
			await isPortalAdminStillAllowed({ sub: LISTED, email: '' }, repositories(OWNER)),
			false,
		);
		assert.equal(
			await isPortalAdminStillAllowed({ sub: LOCAL, email: '' }, repositories(OWNER)),
			false,
		);
	});

	it('owner 未认领且名单为空时拒绝（fail-closed）', async () => {
		const allowed = await isPortalAdminStillAllowed(
			{ sub: OWNER, email: '' },
			repositories(null),
			postgresClient({ subs: [] }),
		);

		assert.equal(allowed, false);
	});

	it('名单里有空串脏数据时不会误放行空 sub', async () => {
		const allowed = await isPortalAdminStillAllowed(
			{ sub: '   ', email: '' },
			repositories(null),
			postgresClient({ subs: [{ sub: '' }] }),
		);

		assert.equal(allowed, false);
	});

	it('部署管理员按 portal.login_config 放行（名单里永远不会有这个身份）', async () => {
		const allowed = await isPortalAdminStillAllowed(
			{ sub: LOCAL, email: 'admin@local' },
			repositories(null),
			postgresClient({ subs: [], localAdminUsername: 'Admin' }),
		);

		assert.equal(allowed, true);
	});

	it('部署管理员账号与配置不一致 → 拒绝（名单里恰好有同名项也不放行）', async () => {
		const allowed = await isPortalAdminStillAllowed(
			{ sub: 'local:someoneelse', email: '' },
			repositories(null),
			postgresClient({ subs: [{ sub: 'local:someoneelse' }], localAdminUsername: 'admin' }),
		);

		assert.equal(allowed, false);
	});

	it('部署管理员凭据已清空（账号名为空）→ 拒绝', async () => {
		const allowed = await isPortalAdminStillAllowed(
			{ sub: LOCAL, email: '' },
			repositories(null),
			postgresClient({ subs: [], localAdminUsername: null }),
		);

		assert.equal(allowed, false);
	});

	it('读不到 login_config 时拒绝（fail-closed）', async () => {
		const allowed = await isPortalAdminStillAllowed(
			{ sub: LOCAL, email: '' },
			repositories(null),
			postgresClient({ subs: [], localAdminUsername: new Error('boom') }),
		);

		assert.equal(allowed, false);
	});
});
