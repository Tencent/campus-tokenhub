/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import type { GatewayRepositories } from '@octafuse/core';
import { describeChatOutcome } from '../../services/accounting';
import { GATEWAY_ERROR_CODE_HEADER, GATEWAY_REQUEST_ID_HEADER, GatewayErrorCode } from '../../services/gateway-error-codes';
import { buildRouteRequestBody } from '../../services/route-default-params';
import { parseJsonModelBody, runProxyPipeline, type AuthedEnv } from '../../services/proxy-pipeline';
import { isValidChatMessages, validateChatRequest } from './chat';

const VALID_BODY = {
	model: 'glm-5.3',
	messages: [{ role: 'user', content: 'hi' }],
	max_tokens: 4,
	stream: false,
};

describe('chat completions 请求体校验', () => {
	it('合法 messages 通过', () => {
		assert.equal(validateChatRequest(VALID_BODY), null);
	});

	it('assistant 带 tool_calls 且省略 content 时仍算合法', () => {
		assert.equal(validateChatRequest({ ...VALID_BODY, messages: [{ role: 'assistant', tool_calls: [] }] }), null);
	});

	it('缺少 messages / 非数组 / 空数组 / 元素非法都返回 400 文案', () => {
		for (const messages of [undefined, 'not-an-array', [], [null], [{}], [{ role: '  ' }]]) {
			const error = validateChatRequest({ model: 'glm-5.3', messages });
			assert.ok(error, `messages=${JSON.stringify(messages)} 应判为非法`);
			assert.match(error.message, /messages/);
			assert.equal(error.code, undefined);
		}
	});

	it('isValidChatMessages 覆盖边界', () => {
		assert.equal(isValidChatMessages([{ role: 'user', content: 'hi' }]), true);
		assert.equal(isValidChatMessages([{ role: '  ' }]), false);
		assert.equal(isValidChatMessages([{}]), false);
		assert.equal(isValidChatMessages([null]), false);
		assert.equal(isValidChatMessages([]), false);
		assert.equal(isValidChatMessages('not-an-array'), false);
		assert.equal(isValidChatMessages(undefined), false);
	});
});

// ---------------------------------------------------------------- 本地拒绝也要写请求日志

type Statement = { sql: string; values: unknown[] };

function fakeRepos(statements: Statement[]): GatewayRepositories {
	return {
		client: {
			driver: 'd1',
			raw: {
				prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ sql, values }) }),
				batch: async (batch: Statement[]) => {
					statements.push(...batch);
					return batch.map(() => ({ success: true }));
				},
			},
		},
		systemConfig: { getConfig: async () => null },
		modelRouting: {
			getModelById: async (id: string) => ({ id, status: 'active', display_name: 'GLM 5.3' }),
		},
	} as unknown as GatewayRepositories;
}

function parseInsertedLogRow(statements: Statement[]): Record<string, unknown> | null {
	const entry = statements.find(({ sql }) => sql.startsWith('INSERT INTO api_key_request_logs'));
	if (!entry) return null;
	const columns = entry.sql.match(/\(([^)]+)\)/)?.[1].split(',').map((col) => col.trim()) ?? [];
	return Object.fromEntries(columns.map((col, index) => [col, entry.values[index]]));
}

describe('chat 参数错误：网关侧 400 + 请求日志留痕', () => {
	it('不打上游、不扣费，但写一条 status=error 的请求日志', async () => {
		const statements: Statement[] = [];
		let dispatched = false;
		const app = new Hono<AuthedEnv>();
		app.post('/', (c) => {
			c.set('repositories', fakeRepos(statements));
			c.set('apiKey', {
				keyId: 'test-key-id',
				userId: 'test-user',
				userEmail: null,
				budgetMax: 1,
				budgetSpent: 0,
				walletGranted: 0,
				walletSpent: 0,
				budgetPeriod: 'monthly',
				budgetResetAt: null,
				metadata: null,
				chargedCostFactors: null,
				rateLimit: null,
				userRateLimit: null,
				ingressHost: null,
			});
			return runProxyPipeline(c, {
				requestProtocol: 'openai',
				requestOperation: 'chat',
				strategyCapability: 'chat',
				logTag: 'test',
				parseRequest: parseJsonModelBody,
				validateRequest: validateChatRequest,
				dispatch: async () => {
					dispatched = true;
					throw new Error('非法请求体不应进入 dispatch');
				},
				accounting: {
					requestBodyForLog: (body) => JSON.stringify(body),
					upstreamWireBodyForLog: (route, body) =>
						JSON.stringify({ ...buildRouteRequestBody(route, body), model: route.providerModelName }),
					requestBodyForSources: (body) => body,
					describeOutcome: describeChatOutcome,
				},
			});
		});

		const tasks: Promise<unknown>[] = [];
		const response = await app.request(
			'/',
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ model: 'glm-5.3', messages: 'not-an-array' }),
			},
			{},
			{ waitUntil: (task: Promise<unknown>) => tasks.push(task), passThroughOnException: () => {} }
		);
		await Promise.all(tasks);

		assert.equal(response.status, 400);
		assert.equal(response.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.invalidRequest);
		assert.equal(dispatched, false);

		const row = parseInsertedLogRow(statements);
		assert.ok(row, '参数错误也应写一条请求日志');
		assert.equal(row.id, response.headers.get(GATEWAY_REQUEST_ID_HEADER));
		assert.equal(row.status, 'error');
		assert.equal(row.model_id, 'glm-5.3');
		assert.equal(row.model_name, 'GLM 5.3');
		assert.equal(row.provider_id, 'gateway');
		assert.match(String(row.error_message), /"messages"/);
		assert.equal(Number(row.charged_cost), 0);
		assert.equal(Number(row.total_tokens), 0);
		assert.match(String(row.request_body), /glm-5\.3/);
	});
});

describe('chat 用户可见模型拦截：未开放模型返回 403 且不调上游', () => {
	function mountApp(
		apiKey: Record<string, unknown>,
		statements: Statement[],
		onDispatch: () => void
	): Hono<AuthedEnv> {
		const app = new Hono<AuthedEnv>();
		app.post('/', (c) => {
			c.set('repositories', fakeRepos(statements));
			c.set('apiKey', apiKey as never);
			return runProxyPipeline(c, {
				requestProtocol: 'openai',
				requestOperation: 'chat',
				strategyCapability: 'chat',
				logTag: 'test',
				parseRequest: parseJsonModelBody,
				validateRequest: validateChatRequest,
				dispatch: async () => {
					onDispatch();
					throw new Error('未开放模型不应进入 dispatch');
				},
				accounting: {
					requestBodyForLog: (body) => JSON.stringify(body),
					upstreamWireBodyForLog: (route, body) =>
						JSON.stringify({ ...buildRouteRequestBody(route, body), model: route.providerModelName }),
					requestBodyForSources: (body) => body,
					describeOutcome: describeChatOutcome,
				},
			});
		});
		return app;
	}

	const baseApiKey = {
		keyId: 'test-key-id',
		userId: 'test-user',
		userEmail: null,
		budgetMax: 1,
		budgetSpent: 0,
		walletGranted: 0,
		walletSpent: 0,
		budgetPeriod: 'monthly',
		budgetResetAt: null,
		metadata: null,
		chargedCostFactors: null,
		rateLimit: null,
		userRateLimit: null,
		visibleModels: ['glm-5.3'],
		ingressHost: null,
		requestStartedAt: new Date().toISOString(),
		grantRemaining: 0,
	};

	it('请求未在 visible_models 中的模型 → 403 gateway.model_not_visible + 请求日志留痕', async () => {
		const statements: Statement[] = [];
		let dispatched = false;
		const app = mountApp(baseApiKey, statements, () => {
			dispatched = true;
		});
		const tasks: Promise<unknown>[] = [];
		const response = await app.request(
			'/',
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...VALID_BODY, model: 'hy4' }),
			},
			{},
			{ waitUntil: (task: Promise<unknown>) => tasks.push(task), passThroughOnException: () => {} }
		);
		await Promise.all(tasks);

		assert.equal(response.status, 403);
		assert.equal(response.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.modelNotVisible);
		const body = (await response.json()) as { code: string; error: string };
		assert.equal(body.code, GatewayErrorCode.modelNotVisible);
		assert.equal(dispatched, false);

		const row = parseInsertedLogRow(statements);
		assert.ok(row, '可见模型拦截也应写一条请求日志');
		assert.equal(row.status, 'error');
		assert.equal(row.model_id, 'hy4');
		assert.equal(row.provider_id, 'gateway');
		assert.equal(Number(row.charged_cost), 0);
	});

	it('visible_models 包含目标模型时放行（不被可见性拦截）', async () => {
		const statements: Statement[] = [];
		const app = mountApp(baseApiKey, statements, () => {});
		const tasks: Promise<unknown>[] = [];
		const response = await app.request(
			'/',
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(VALID_BODY),
			},
			{},
			{ waitUntil: (task: Promise<unknown>) => tasks.push(task), passThroughOnException: () => {} }
		);
		await Promise.all(tasks);

		assert.notEqual(response.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.modelNotVisible);
		assert.notEqual(response.status, 403);
	});

	it('visibleModels 为 null 时不过滤', async () => {
		const statements: Statement[] = [];
		const app = mountApp({ ...baseApiKey, visibleModels: null }, statements, () => {});
		const tasks: Promise<unknown>[] = [];
		const response = await app.request(
			'/',
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...VALID_BODY, model: 'any-other-model' }),
			},
			{},
			{ waitUntil: (task: Promise<unknown>) => tasks.push(task), passThroughOnException: () => {} }
		);
		await Promise.all(tasks);

		assert.notEqual(response.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.modelNotVisible);
	});
});
