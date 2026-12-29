/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-22.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 鉴权中间件的并发维度选择：图片 / 语音 / 其他三类别互不叠加，
 * 新维度未配置时按 `maxConcurrency` 回落（沿用新维度自己的 subject）。
 *
 * 用真实 `requireApiKey` + 假仓储驱动，下游路由可悬挂，从而观察「在途」状态。
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import {
	createMemoryApiKeyRateLimitStore,
	setApiKeyRateLimitStore,
	type ApiKeyRateLimit,
	type GatewayRepositories,
} from '@octafuse/core';
import type { Env } from '../app';
import {
	buildConcurrencyLayers,
	requireApiKey,
	resetConcurrencyFallbackLogForTests,
	resolveConcurrencyCategory,
} from './auth';

const KEY_ID = 'key-1';
const USER_ID = 'user-1';
const AUTH = { Authorization: 'Bearer sk-test-key' };

function fakeRepos(
	keyRateLimit: ApiKeyRateLimit | null,
	userRateLimit: ApiKeyRateLimit | null,
	budget?: { max: number | null; spent: number }
): GatewayRepositories {
	return {
		apiKeys: {
			getApiKeyWithUserByKey: async () => ({
				id: KEY_ID,
				user_id: USER_ID,
				user_email: 'user@example.com',
				budget_max: budget?.max ?? 1000,
				budget_spent: budget?.spent ?? 0,
				budget_base: 0,
				wallet_granted: 0,
				wallet_spent: 0,
				budget_period: 'monthly',
				budget_reset_at: '2999-01-01T00:00:00.000Z',
				user_metadata: null,
				metadata: null,
				user_charged_cost_factors: null,
				rate_limit: keyRateLimit,
				user_rate_limit: userRateLimit,
				user_visible_models: null,
			}),
		},
		systemConfig: { getConfig: async () => null },
	} as unknown as GatewayRepositories;
}

type Harness = {
	app: Hono<Env>;
	/** 已进入下游（仍在途）的请求数 */
	entered: () => number;
	/** 放行所有在途请求 */
	releaseAll: () => void;
	post: (path: string) => Promise<Response>;
	get: (path: string) => Promise<Response>;
};

function harness(options: {
	keyRateLimit?: ApiKeyRateLimit | null;
	userRateLimit?: ApiKeyRateLimit | null;
	budget?: { max: number | null; spent: number };
	paths?: string[];
}): Harness {
	const repos = fakeRepos(options.keyRateLimit ?? null, options.userRateLimit ?? null, options.budget);
	const gates: Array<() => void> = [];
	let entered = 0;
	const app = new Hono<Env>();
	app.use('*', async (c, next) => {
		c.set('repositories', repos);
		await next();
	});
	app.use('*', requireApiKey);
	const hanging = async (c: { text: (body: string) => Response }) => {
		entered += 1;
		await new Promise<void>((resolve) => gates.push(resolve));
		return c.text('ok');
	};
	for (const path of options.paths ?? []) {
		app.post(path, hanging);
	}
	app.get('/v1/models', (c) => c.text('models'));
	app.get('/v1/me', (c) => c.text('me'));

	return {
		app,
		entered: () => entered,
		releaseAll: () => {
			for (const gate of gates.splice(0)) gate();
		},
		post: (path: string) => app.request(path, { method: 'POST', headers: AUTH }),
		get: (path: string) => app.request(path, { method: 'GET', headers: AUTH }),
	};
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
	const start = Date.now();
	while (!predicate()) {
		if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for in-flight requests');
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

/** 启动 n 个悬挂请求并等到它们全部进入下游。 */
async function startInFlight(h: Harness, path: string, count: number): Promise<Promise<Response>[]> {
	const pending: Promise<Response>[] = [];
	const before = h.entered();
	for (let i = 0; i < count; i += 1) pending.push(h.post(path));
	await waitFor(() => h.entered() >= before + count);
	return pending;
}

async function captureWarnings<T>(run: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
	const lines: string[] = [];
	const original = console.warn;
	console.warn = (...args: unknown[]) => {
		lines.push(args.map((arg) => String(arg)).join(' '));
	};
	try {
		return { value: await run(), lines };
	} finally {
		console.warn = original;
	}
}

function fallbackLines(lines: string[]): string[] {
	return lines.filter((line) => line.includes('concurrency fallback to maxConcurrency'));
}

describe('并发类别判定（精确路径白名单）', () => {
	it('图片与语音入口按精确路径归类', () => {
		assert.equal(resolveConcurrencyCategory('POST', '/v1/images/generations'), 'image');
		assert.equal(resolveConcurrencyCategory('POST', '/v1/images/edits'), 'image');
		assert.equal(resolveConcurrencyCategory('POST', '/v1/audio/speech'), 'audio');
		assert.equal(resolveConcurrencyCategory('POST', '/v1/audio/transcriptions'), 'audio');
	});

	it('原生透传入口一律归 default（含后缀为 /images/generations 的火山入口）', () => {
		for (const path of [
			'/minimax/v1/image_generation',
			'/volcengine/api/v3/images/generations',
			'/v1/minimax/image_generation',
			'/v1/volcengine/images/generations',
			'/minimax/v1/t2a_v2',
			'/elevenlabs/v1/text-to-speech',
			'/v1/chat/completions',
		]) {
			assert.equal(resolveConcurrencyCategory('POST', path), 'default', path);
		}
	});

	it('非 POST 不命中图片 / 语音维度', () => {
		assert.equal(resolveConcurrencyCategory('GET', '/v1/images/generations'), 'default');
		assert.equal(resolveConcurrencyCategory('GET', '/v1/audio/speech'), 'default');
	});
});

describe('并发维度组装（subject 归属与回落）', () => {
	beforeEach(() => {
		resetConcurrencyFallbackLogForTests();
	});

	it('显式配置的新维度只用自己的 subject 与上限，不叠加 maxConcurrency', () => {
		const layers = buildConcurrencyLayers({
			method: 'POST',
			path: '/v1/images/generations',
			keyId: KEY_ID,
			userId: USER_ID,
			keyRateLimit: { maxConcurrency: 5, imageConcurrency: 2 },
			userRateLimit: { maxConcurrency: 7, imageConcurrency: 3 },
		});
		assert.deepEqual(layers, [
			{ subject: `ki:${KEY_ID}`, maxConcurrency: 2 },
			{ subject: `ui:${USER_ID}`, maxConcurrency: 3 },
		]);
	});

	it('回落沿用新维度自己的 subject，只把上限换成 maxConcurrency', () => {
		const image = buildConcurrencyLayers({
			method: 'POST',
			path: '/v1/images/generations',
			keyId: KEY_ID,
			userId: USER_ID,
			keyRateLimit: { maxConcurrency: 3 },
			userRateLimit: null,
		});
		assert.deepEqual(image, [
			{ subject: `ki:${KEY_ID}`, maxConcurrency: 3 },
			{ subject: `ui:${USER_ID}`, maxConcurrency: null },
		]);

		const audio = buildConcurrencyLayers({
			method: 'POST',
			path: '/v1/audio/speech',
			keyId: KEY_ID,
			userId: USER_ID,
			keyRateLimit: { maxConcurrency: 3 },
			userRateLimit: null,
		});
		assert.deepEqual(audio, [
			{ subject: `ka:${KEY_ID}`, maxConcurrency: 3 },
			{ subject: `ua:${USER_ID}`, maxConcurrency: null },
		]);
	});

	it('新维度为 0 时不回落；两者都未配置则不限', () => {
		const zero = buildConcurrencyLayers({
			method: 'POST',
			path: '/v1/audio/speech',
			keyId: KEY_ID,
			userId: USER_ID,
			keyRateLimit: { maxConcurrency: 5, audioConcurrency: 0 },
			userRateLimit: null,
		});
		assert.equal(zero[0]?.maxConcurrency, 0);

		const unlimited = buildConcurrencyLayers({
			method: 'POST',
			path: '/v1/audio/speech',
			keyId: KEY_ID,
			userId: USER_ID,
			keyRateLimit: null,
			userRateLimit: null,
		});
		assert.deepEqual(unlimited, [
			{ subject: `ka:${KEY_ID}`, maxConcurrency: null },
			{ subject: `ua:${USER_ID}`, maxConcurrency: null },
		]);
	});

	it('回落生效每个 subject 只记一条日志', async () => {
		const { lines } = await captureWarnings(async () => {
			for (let i = 0; i < 3; i += 1) {
				buildConcurrencyLayers({
					method: 'POST',
					path: '/v1/images/generations',
					keyId: KEY_ID,
					userId: USER_ID,
					keyRateLimit: { maxConcurrency: 3 },
					userRateLimit: null,
				});
				buildConcurrencyLayers({
					method: 'POST',
					path: '/v1/audio/speech',
					keyId: KEY_ID,
					userId: USER_ID,
					keyRateLimit: { maxConcurrency: 3 },
					userRateLimit: null,
				});
			}
		});
		const hits = fallbackLines(lines);
		assert.equal(hits.length, 2);
		assert.equal(hits.some((line) => line.includes(`subject=ki:${KEY_ID}`) && line.includes('limit=3')), true);
		assert.equal(hits.some((line) => line.includes(`subject=ka:${KEY_ID}`) && line.includes('limit=3')), true);
	});
});

describe('鉴权中间件并发闸门', () => {
	beforeEach(() => {
		setApiKeyRateLimitStore(createMemoryApiKeyRateLimitStore());
		resetConcurrencyFallbackLogForTests();
	});

	it('图片只受 imageConcurrency 约束', async () => {
		const h = harness({
			keyRateLimit: { maxConcurrency: 1, imageConcurrency: 2 },
			paths: ['/v1/images/generations'],
		});
		const pending = await startInFlight(h, '/v1/images/generations', 2);
		const third = await h.post('/v1/images/generations');
		assert.equal(third.status, 429);
		assert.equal(third.headers.get('X-OctaFuse-RateLimit-Dimension'), 'concurrency');
		h.releaseAll();
		await Promise.all(pending);
	});

	it('语音只受 audioConcurrency 约束，/v1/audio/speech 归入语音', async () => {
		const h = harness({
			keyRateLimit: { maxConcurrency: 1, audioConcurrency: 2 },
			paths: ['/v1/audio/speech'],
		});
		const pending = await startInFlight(h, '/v1/audio/speech', 2);
		const third = await h.post('/v1/audio/speech');
		assert.equal(third.status, 429);
		assert.equal(third.headers.get('X-OctaFuse-RateLimit-Dimension'), 'concurrency');
		h.releaseAll();
		await Promise.all(pending);
	});

	it('其余请求只受 maxConcurrency 约束', async () => {
		const h = harness({
			keyRateLimit: { maxConcurrency: 1, imageConcurrency: 5, audioConcurrency: 5 },
			paths: ['/v1/chat/completions'],
		});
		const pending = await startInFlight(h, '/v1/chat/completions', 1);
		const second = await h.post('/v1/chat/completions');
		assert.equal(second.status, 429);
		h.releaseAll();
		await Promise.all(pending);
	});

	it('新维度与 maxConcurrency 都未配置时不限', async () => {
		const h = harness({ keyRateLimit: null, paths: ['/v1/images/generations', '/v1/audio/speech'] });
		const pending = [
			...(await startInFlight(h, '/v1/images/generations', 3)),
			...(await startInFlight(h, '/v1/audio/speech', 3)),
		];
		assert.equal(h.entered(), 6);
		h.releaseAll();
		const responses = await Promise.all(pending);
		assert.equal(responses.every((res) => res.status === 200), true);
	});

	it('回落：maxConcurrency: 3 时第 4 个并发图片 / 语音请求 429，且与对话在途互不影响', async () => {
		const h = harness({
			keyRateLimit: { maxConcurrency: 3 },
			paths: ['/v1/chat/completions', '/v1/images/generations', '/v1/audio/speech'],
		});
		// 对话占满 3 个名额
		const chat = await startInFlight(h, '/v1/chat/completions', 3);
		assert.equal((await h.post('/v1/chat/completions')).status, 429);

		// 图片 / 语音仍各自拿到 maxConcurrency 个名额（subject 为 ki: / ka:，不与对话共享）
		const image = await startInFlight(h, '/v1/images/generations', 3);
		const fourthImage = await h.post('/v1/images/generations');
		assert.equal(fourthImage.status, 429);
		assert.equal(fourthImage.headers.get('X-OctaFuse-RateLimit-Dimension'), 'concurrency');

		const audio = await startInFlight(h, '/v1/audio/speech', 3);
		assert.equal((await h.post('/v1/audio/speech')).status, 429);

		h.releaseAll();
		await Promise.all([...chat, ...image, ...audio]);
	});

	it('新维度显式配置后不再叠加 maxConcurrency', async () => {
		const h = harness({
			keyRateLimit: { maxConcurrency: 1, imageConcurrency: 2 },
			paths: ['/v1/images/generations'],
		});
		const pending = await startInFlight(h, '/v1/images/generations', 2);
		assert.equal((await h.post('/v1/images/generations')).status, 429);
		h.releaseAll();
		await Promise.all(pending);
	});

	it('0 表示全拒且带并发维度响应头，不回落', async () => {
		const imageHarness = harness({
			keyRateLimit: { maxConcurrency: 5, imageConcurrency: 0 },
			paths: ['/v1/images/generations'],
		});
		const image = await imageHarness.post('/v1/images/generations');
		assert.equal(image.status, 429);
		assert.equal(image.headers.get('X-OctaFuse-RateLimit-Dimension'), 'concurrency');

		const audioHarness = harness({
			keyRateLimit: { maxConcurrency: 5, audioConcurrency: 0 },
			paths: ['/v1/audio/speech'],
		});
		const audio = await audioHarness.post('/v1/audio/speech');
		assert.equal(audio.status, 429);
		assert.equal(audio.headers.get('X-OctaFuse-RateLimit-Dimension'), 'concurrency');
	});

	it('原生图片透传入口仍按 maxConcurrency（后缀匹配不命中图片维度）', async () => {
		const h = harness({
			keyRateLimit: { maxConcurrency: 1, imageConcurrency: 5 },
			paths: ['/v1/volcengine/images/generations'],
		});
		const pending = await startInFlight(h, '/v1/volcengine/images/generations', 1);
		const second = await h.post('/v1/volcengine/images/generations');
		assert.equal(second.status, 429);
		h.releaseAll();
		await Promise.all(pending);
	});

	it('回落生效时每个 subject 只记一条日志（不逐请求记录）', async () => {
		const h = harness({
			keyRateLimit: { maxConcurrency: 2 },
			paths: ['/v1/images/generations', '/v1/audio/speech'],
		});
		const { lines } = await captureWarnings(async () => {
			const image = await startInFlight(h, '/v1/images/generations', 2);
			await h.post('/v1/images/generations');
			h.releaseAll();
			await Promise.all(image);
			const audio = await startInFlight(h, '/v1/audio/speech', 2);
			await h.post('/v1/audio/speech');
			h.releaseAll();
			await Promise.all(audio);
		});
		const hits = fallbackLines(lines);
		assert.equal(hits.length, 2);
	});

	it('豁免路径 GET /v1/models 与 GET /v1/me 不占任何并发维度', async () => {
		const h = harness({ keyRateLimit: { maxConcurrency: 1 }, paths: ['/v1/chat/completions'] });
		const pending = await startInFlight(h, '/v1/chat/completions', 1);
		assert.equal((await h.get('/v1/models')).status, 200);
		assert.equal((await h.get('/v1/me')).status, 200);
		// 豁免请求没有偷走名额：对话仍被占满
		assert.equal((await h.post('/v1/chat/completions')).status, 429);
		h.releaseAll();
		await Promise.all(pending);
	});

	it('并发类别判定不改变中间件预算闸门行为', async () => {
		// /v1/audio/speech 现状仍受中间件预算闸门约束（路由内另有校验）
		const speech = harness({
			keyRateLimit: null,
			budget: { max: 0, spent: 0 },
			paths: ['/v1/audio/speech'],
		});
		const blocked = await speech.post('/v1/audio/speech');
		assert.equal(blocked.status, 403);

		// /v1/audio/transcriptions 现状在中间件预算闸门豁免名单内
		const transcription = harness({
			keyRateLimit: null,
			budget: { max: 0, spent: 0 },
			paths: ['/v1/audio/transcriptions'],
		});
		const allowed = transcription.post('/v1/audio/transcriptions');
		await waitFor(() => transcription.entered() === 1);
		transcription.releaseAll();
		assert.equal((await allowed).status, 200);
	});
});
