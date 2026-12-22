/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-24.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GatewayRepositories, UserRow } from '@octafuse/core';
import { createAdminUser, updateAdminUser } from './users-service';

const USER_ID = '8c523806-1959-41eb-bfd7-8c5bd307e99a';

function baseUser(overrides: Partial<UserRow> = {}): UserRow {
	return {
		id: USER_ID,
		email: 'ops@example.com',
		name: null,
		budget_max: 9.9,
		budget_base: 9.9,
		budget_spent: 0,
		budget_period: 'none',
		budget_reset_at: null,
		wallet_granted: 20.5,
		wallet_spent: 17.20157,
		status: 'active',
		metadata: null,
		rate_limit: null,
		charged_cost_factors: null,
		external_system: 'soloent',
		external_user_id: USER_ID,
		created_at: '2026-08-26T12:19:56.000Z',
		updated_at: '2026-08-26T12:19:56.000Z',
		...overrides,
	};
}

function mockRepos(initial: UserRow) {
	const current: UserRow = { ...initial };
	const audits: Array<{
		eventType: string;
		reasonCode?: string | null;
		source?: string | null;
		reasonText?: string | null;
		changedFields?: string | null;
	}> = [];
	const repos = {
		// 预算周期边界按业务时区计算，建号/改周期会读这条配置
		systemConfig: { getConfig: async (key: string) => (key === 'BUSINESS_TIMEZONE' ? 'Asia/Shanghai' : null) },
		users: {
			getById: async (id: string) => (id === current.id ? { ...current } : null),
			setUserNameById: async (id: string, name: string | null) => {
				if (id !== current.id) return false;
				current.name = name;
				return true;
			},
			updateUserStatus: async (id: string, status: string) => {
				if (id !== current.id) return false;
				current.status = status;
				return true;
			},
			setUserMetadataById: async (id: string, metadata: string | null) => {
				if (id !== current.id) return false;
				current.metadata = metadata;
				return true;
			},
			setUserVisibleModelsById: async (id: string, visibleModelsJson: string | null) => {
				if (id !== current.id) return false;
				current.visible_models = visibleModelsJson ? (JSON.parse(visibleModelsJson) as string[]) : null;
				return true;
			},
			updateUserPlan: async (
				id: string,
				budget_max: number | null,
				budget_period: string,
				budget_reset_at: string | null,
				resetBudget = true,
				metadata?: string | null,
				budget_spent_override?: number | null,
				budget_base?: number | null,
				wallet_granted?: number | null,
				wallet_spent?: number | null
			) => {
				if (id !== current.id) return false;
				current.budget_max = budget_max;
				current.budget_period = budget_period;
				current.budget_reset_at = budget_reset_at;
				if (budget_spent_override !== undefined) {
					current.budget_spent = budget_spent_override ?? 0;
				} else if (resetBudget) {
					current.budget_spent = 0;
				}
				if (budget_base !== undefined) current.budget_base = budget_base ?? 0;
				if (wallet_granted !== undefined) current.wallet_granted = wallet_granted ?? 0;
				if (wallet_spent !== undefined) current.wallet_spent = wallet_spent ?? 0;
				if (metadata !== undefined) current.metadata = metadata;
				return true;
			},
		},
		userAuditLogs: {
			insertUserAuditLog: async (params: {
				eventType: string;
				reasonCode?: string | null;
				source?: string | null;
				reasonText?: string | null;
				changedFields?: string | null;
			}) => {
				audits.push(params);
			},
		},
	} as unknown as GatewayRepositories;
	return { repos, audits };
}

describe('updateAdminUser audit', () => {
	it('writes admin_patch_wallet when only wallet fields change', async () => {
		const { repos, audits } = mockRepos(baseUser());
		await updateAdminUser(
			repos,
			USER_ID,
			{ wallet_granted: 22, wallet_spent: 17.20157, reason: 'pa:gw:8c523806' },
			'admin_key:test'
		);
		assert.equal(audits.length, 1);
		assert.equal(audits[0].eventType, 'admin_adjust');
		assert.equal(audits[0].reasonCode, 'admin_patch_wallet');
		assert.equal(audits[0].source, 'admin_users');
		assert.equal(audits[0].reasonText, 'pa:gw:8c523806');
		const changed = JSON.parse(String(audits[0].changedFields ?? '[]')) as string[];
		assert.deepEqual(changed, ['wallet_granted']);
	});

	it('writes admin_patch_budget when only budget_max changes', async () => {
		const { repos, audits } = mockRepos(baseUser());
		await updateAdminUser(repos, USER_ID, { budget_max: 19.8, reason: 'raise budget' }, 'admin_key:test');
		assert.equal(audits.length, 1);
		assert.equal(audits[0].reasonCode, 'admin_patch_budget');
		const changed = JSON.parse(String(audits[0].changedFields ?? '[]')) as string[];
		assert.ok(changed.includes('budget_max'));
		assert.ok(!changed.includes('wallet_granted'));
		assert.ok(!changed.includes('wallet_spent'));
	});

	it('does not insert audit when wallet and budget values are unchanged', async () => {
		const { repos, audits } = mockRepos(baseUser());
		await updateAdminUser(
			repos,
			USER_ID,
			{ wallet_granted: 20.5, wallet_spent: 17.20157, budget_max: 9.9 },
			'admin_key:test'
		);
		assert.equal(audits.length, 0);
	});
});

describe('updateAdminUser visible_models', () => {
	it('写入可见模型并记录审计', async () => {
		const { repos, audits } = mockRepos(baseUser());
		const updated = await updateAdminUser(
			repos,
			USER_ID,
			{ visible_models: ['glm-5.3', 'hy4'] },
			'admin_key:test'
		);
		assert.deepEqual(updated?.visible_models, ['glm-5.3', 'hy4']);
		assert.equal(audits.length, 1);
		assert.equal(audits[0].reasonCode, 'admin_patch_visible_models');
		const changed = JSON.parse(String(audits[0].changedFields ?? '[]')) as string[];
		assert.ok(changed.includes('visible_models'));
	});

	it('null 或空数组都清空为不过滤', async () => {
		for (const value of [null, [] as string[]]) {
			const { repos, audits } = mockRepos(baseUser({ visible_models: ['glm-5.3'] }));
			const updated = await updateAdminUser(
				repos,
				USER_ID,
				{ visible_models: value },
				'admin_key:test'
			);
			assert.equal(updated?.visible_models, null);
			assert.equal(audits.length, 1);
			assert.equal(audits[0].reasonCode, 'admin_patch_visible_models');
		}
	});

	it('非法 visible_models 报 400', async () => {
		const { repos } = mockRepos(baseUser());
		await assert.rejects(
			() => updateAdminUser(repos, USER_ID, { visible_models: [1] as unknown as string[] }, 'admin_key:test'),
			/visible_models/
		);
	});
});

// ------------------------------------------------ createAdminUser：开户时写入默认限流
function createRepos(options: { existing?: UserRow | null }) {
	const state = {
		current: options.existing ? { ...options.existing } : null,
		rateLimitWrites: [] as (string | null)[],
		visibleModelsWrites: [] as (string | null)[],
		nameWrites: [] as (string | null)[],
		createdName: undefined as string | null | undefined,
	};
	const repos = {
		// 预算周期边界按业务时区计算，建号/改周期会读这条配置
		systemConfig: { getConfig: async (key: string) => (key === 'BUSINESS_TIMEZONE' ? 'Asia/Shanghai' : null) },
		users: {
			getByExternalPair: async () => (state.current ? { ...state.current } : null),
			createUser: async (params: {
				id: string;
				email: string;
				name?: string | null;
				budgetMax: number | null;
				budgetBase: number;
				budgetSpent: number;
				budgetPeriod: string;
				budgetResetAt: string | null;
				status: string;
				metadata: string | null;
				externalSystem: string | null;
				externalUserId: string | null;
			}) => {
				state.createdName = params.name ?? null;
				state.current = baseUser({
					id: params.id,
					email: params.email,
					name: params.name ?? null,
					budget_max: params.budgetMax,
					budget_base: params.budgetBase,
					budget_spent: params.budgetSpent,
					budget_period: params.budgetPeriod as UserRow['budget_period'],
					metadata: params.metadata,
					external_system: params.externalSystem,
					external_user_id: params.externalUserId,
				});
			},
			getById: async (id: string) => (state.current?.id === id ? { ...state.current } : null),
			updateUserRateLimit: async (_id: string, json: string | null) => {
				state.rateLimitWrites.push(json);
				return true;
			},
			setUserVisibleModelsById: async (_id: string, json: string | null) => {
				state.visibleModelsWrites.push(json);
				return true;
			},
			setUserNameById: async (_id: string, name: string | null) => {
				state.nameWrites.push(name);
				if (state.current) state.current.name = name;
				return true;
			},
		},
		userAuditLogs: { insertUserAuditLog: async () => {} },
	} as unknown as GatewayRepositories;
	return { repos, state };
}

describe('createAdminUser default rate limit', () => {
	const input = {
		email: 'student@example.com',
		external_system: 'school',
		external_user_id: 'sub-1',
		budget_max: 100,
		budget_period: 'monthly' as const,
	};

	it('writes rate_limit when the user is created', async () => {
		const { repos, state } = createRepos({});
		await createAdminUser(repos, { ...input, rate_limit: { rpm: 60, tpm: 200000 } }, 'admin');
		assert.deepEqual(state.rateLimitWrites, ['{"rpm":60,"tpm":200000}']);
	});

	it('ignores rate_limit when the user already exists', async () => {
		const { repos, state } = createRepos({
			existing: baseUser({ external_system: 'school', external_user_id: 'sub-1' }),
		});
		await createAdminUser(repos, { ...input, rate_limit: { rpm: 60 } }, 'admin');
		assert.deepEqual(state.rateLimitWrites, []);
	});

	it('does not touch rate_limit when the caller omits it', async () => {
		const { repos, state } = createRepos({});
		await createAdminUser(repos, input, 'admin');
		assert.deepEqual(state.rateLimitWrites, []);
	});

	it('rejects an invalid rate_limit on create', async () => {
		const { repos, state } = createRepos({});
		await assert.rejects(
			() => createAdminUser(repos, { ...input, rate_limit: { rpm: -1 } }, 'admin'),
			/rate_limit\.rpm must be a non-negative integer/
		);
		assert.deepEqual(state.rateLimitWrites, []);
	});

	it('accepts a JSON string and 0 as a valid limit', async () => {
		const { repos, state } = createRepos({});
		await createAdminUser(repos, { ...input, rate_limit: '{"tpm":0}' }, 'admin');
		assert.deepEqual(state.rateLimitWrites, ['{"tpm":0}']);
	});
});

describe('姓名写入与自愈', () => {
	const input = {
		email: 'student@example.com',
		external_system: 'school',
		external_user_id: 'sub-1',
		budget_max: 100,
		budget_period: 'monthly' as const,
	};

	it('新建用户时把 name 写进 users.name', async () => {
		const { repos, state } = createRepos({});
		await createAdminUser(repos, { ...input, name: '张亮' }, 'admin');
		assert.equal(state.createdName, '张亮');
		assert.equal(state.current?.name, '张亮');
	});

	it('内部空格与冒号原样保留（不再做邮箱式规整）', async () => {
		const { repos, state } = createRepos({});
		await createAdminUser(repos, { ...input, name: ' 张 亮:教授 ' }, 'admin');
		assert.equal(state.createdName, '张 亮:教授');
	});

	it('已存在且姓名为空时补写（登录自愈）', async () => {
		const { repos, state } = createRepos({
			existing: baseUser({ external_system: 'school', external_user_id: 'sub-1', name: null }),
		});
		await createAdminUser(repos, { ...input, name: '张亮' }, 'admin');
		assert.deepEqual(state.nameWrites, ['张亮']);
	});

	it('已存在且已有姓名时不覆盖（管理员手改的值优先）', async () => {
		const { repos, state } = createRepos({
			existing: baseUser({ external_system: 'school', external_user_id: 'sub-1', name: '张亮' }),
		});
		await createAdminUser(repos, { ...input, name: '张 亮' }, 'admin');
		assert.deepEqual(state.nameWrites, []);
		assert.equal(state.current?.name, '张亮');
	});

	it('name 等于 external_user_id 时视为无姓名，不写入', async () => {
		const { repos, state } = createRepos({});
		await createAdminUser(repos, { ...input, name: 'sub-1' }, 'admin');
		assert.equal(state.createdName, null);
	});

	it('没有 name 字段时写入 null', async () => {
		const { repos, state } = createRepos({});
		await createAdminUser(repos, input, 'admin');
		assert.equal(state.createdName, null);
	});

	it('writes visible_models when the user is created', async () => {
		const { repos, state } = createRepos({});
		await createAdminUser(
			repos,
			{ ...input, visible_models: ['glm-5.3', 'hy4'] },
			'admin'
		);
		assert.deepEqual(state.visibleModelsWrites, ['["glm-5.3","hy4"]']);
	});

	it('ignores visible_models when the user already exists', async () => {
		const { repos, state } = createRepos({
			existing: baseUser({ external_system: 'school', external_user_id: 'sub-1' }),
		});
		await createAdminUser(repos, { ...input, visible_models: ['glm-5.3'] }, 'admin');
		assert.deepEqual(state.visibleModelsWrites, []);
	});

	it('empty visible_models is stored as null (no filtering)', async () => {
		const { repos, state } = createRepos({});
		await createAdminUser(repos, { ...input, visible_models: [] }, 'admin');
		assert.deepEqual(state.visibleModelsWrites, [null]);
	});
});

describe('updateAdminUser 姓名审计', () => {
	it('只改姓名时写入 admin_patch_name，changedFields 含 name', async () => {
		const { repos, audits } = mockRepos(baseUser({ name: null }));
		await updateAdminUser(repos, USER_ID, { name: '张亮', reason: 'fix name' }, 'admin_key:test');
		assert.equal(audits.length, 1);
		assert.equal(audits[0].reasonCode, 'admin_patch_name');
		const changed = JSON.parse(String(audits[0].changedFields ?? '[]')) as string[];
		assert.ok(changed.includes('name'), `期望含 name，实际：${changed.join(',')}`);
	});

	it('姓名清空（null）也会记审计', async () => {
		const { repos, audits } = mockRepos(baseUser({ name: '张亮' }));
		await updateAdminUser(repos, USER_ID, { name: null }, 'admin_key:test');
		assert.equal(audits.length, 1);
		const changed = JSON.parse(String(audits[0].changedFields ?? '[]')) as string[];
		assert.ok(changed.includes('name'));
	});

	it('姓名未变时不产生审计', async () => {
		const { repos, audits } = mockRepos(baseUser({ name: '张亮' }));
		await updateAdminUser(repos, USER_ID, { name: '张亮' }, 'admin_key:test');
		assert.equal(audits.length, 0);
	});
});

describe('rename 与其他字段同改时的 reasonCode 口径', () => {
	it('name + status 同时改 → admin_patch_profile（不是 admin_patch_status）', async () => {
		const { repos, audits } = mockRepos(baseUser({ name: null, status: 'active' }));
		await updateAdminUser(repos, USER_ID, { name: '张亮', status: 'disabled' }, 'admin_key:test');
		assert.equal(audits.length, 1);
		assert.equal(audits[0].reasonCode, 'admin_patch_profile');
		const changed = JSON.parse(String(audits[0].changedFields ?? '[]')) as string[];
		assert.ok(changed.includes('name'));
		assert.ok(changed.includes('status'));
	});

	it('name + metadata 同时改 → admin_patch_profile', async () => {
		const { repos, audits } = mockRepos(baseUser({ name: null }));
		await updateAdminUser(repos, USER_ID, { name: '张亮', metadata: { a: 1 } }, 'admin_key:test');
		assert.equal(audits[0].reasonCode, 'admin_patch_profile');
	});
});
