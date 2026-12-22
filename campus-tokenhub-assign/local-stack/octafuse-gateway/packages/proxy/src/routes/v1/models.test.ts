import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import type { GatewayRepositories, ModelRow, ModelRouteJoinRow } from '@octafuse/core';
import type { Env } from '../../app';
import { resetPublicModelListContextCacheForTests } from '../../services/public-models';
import { modelsRoutes } from './models';

const SK = 'sk-test-visible-models';

function modelRow(id: string): ModelRow {
	return {
		id,
		display_name: id,
		vendor: 'other',
		context_window: 128000,
		max_tokens: 8192,
		pricing_profile: null,
		tags: '[]',
		route_groups: '["default"]',
		note: null,
		metadata: null,
		input_modalities: '["text"]',
		output_modalities: '["text"]',
		released_at: null,
		created_at: '2026-08-26T12:19:56.000Z',
	} as ModelRow;
}

function routeRow(modelId: string): ModelRouteJoinRow {
	return {
		id: `${modelId}-active`,
		model_id: modelId,
		provider_id: 'p1',
		provider_model_name: modelId,
		priority: 10,
		status: 'active',
		route_group: 'default',
		weight: 1,
		price_override: null,
		custom_params: null,
		upstream_protocol: 'openai',
		route_pool_id: 'pool-1',
		upstream_operation: 'chat.completions',
		adapter: 'passthrough',
		surfaces: null,
		pool_name: null,
		pool_strategy: null,
		pool_tier_strategies: null,
		pool_status: 'active',
		model_name: modelId,
		provider_name: 'p1',
	} as ModelRouteJoinRow;
}

function resolvedKeyRow(userVisibleModels: string[] | null) {
	return {
		id: 'key-1',
		key: SK,
		user_id: 'user-1',
		name: null,
		status: 'active',
		metadata: null,
		last_used_at: null,
		rate_limit: null,
		created_at: '2026-08-26T12:19:56.000Z',
		updated_at: '2026-08-26T12:19:56.000Z',
		user_email: 'u@example.com',
		user_metadata: null,
		user_charged_cost_factors: null,
		user_rate_limit: null,
		user_visible_models: userVisibleModels,
		budget_max: null,
		budget_base: 0,
		budget_spent: 0,
		budget_period: 'none',
		budget_reset_at: null,
		wallet_granted: 0,
		wallet_spent: 0,
	};
}

function buildApp(userVisibleModels: string[] | null): Hono<Env> {
	const allModels = [modelRow('allowed-model'), modelRow('hidden-model')];
	const repos = {
		apiKeys: {
			getApiKeyWithUserByKey: async (key: string) =>
				key === SK ? resolvedKeyRow(userVisibleModels) : null,
		},
		modelRouting: {
			listModelsWithActiveRoutes: async () => allModels,
		},
		routes: {
			listModelRoutesWithJoins: async () => allModels.map((m) => routeRow(m.id)),
		},
		systemConfig: {
			getConfig: async (key: string) => (key === 'BUSINESS_TIMEZONE' ? 'UTC' : null),
		},
	} as unknown as GatewayRepositories;

	const app = new Hono<Env>();
	app.use('*', async (c, next) => {
		c.set('repositories', repos);
		await next();
	});
	app.route('/', modelsRoutes);
	return app;
}

async function listModelIds(app: Hono<Env>): Promise<string[]> {
	const response = await app.request(
		'/',
		{ method: 'GET', headers: { Authorization: `Bearer ${SK}` } },
		{},
		{ waitUntil: () => {}, passThroughOnException: () => {} }
	);
	assert.equal(response.status, 200);
	const body = (await response.json()) as { data: Array<{ id: string }> };
	return body.data.map((item) => item.id);
}

describe('GET /v1/models 按用户可见模型过滤', () => {
	beforeEach(() => {
		resetPublicModelListContextCacheForTests();
	});

	it('visible_models 非空时只返回清单内模型', async () => {
		const app = buildApp(['allowed-model']);
		assert.deepEqual(await listModelIds(app), ['allowed-model']);
	});

	it('visible_models 为 null 时返回全部模型', async () => {
		const app = buildApp(null);
		assert.deepEqual(await listModelIds(app), ['allowed-model', 'hidden-model']);
	});

	it('visible_models 为空数组时按不过滤返回全部模型', async () => {
		const app = buildApp([]);
		assert.deepEqual(await listModelIds(app), ['allowed-model', 'hidden-model']);
	});
});
