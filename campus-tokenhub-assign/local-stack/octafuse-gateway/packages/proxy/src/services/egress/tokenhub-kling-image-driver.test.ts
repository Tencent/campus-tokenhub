/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-01.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RouteResult } from '../model-router';
import { dispatchTokenhubKlingImage } from './tokenhub-kling-image-driver';

function route(): RouteResult {
	return {
		targetId: 'route-kling',
		modelSurfaceId: 'surface-kling',
		routePoolId: 'pool-kling',
		providerId: 'tencent-tokenhub-kling',
		providerName: 'Tencent TokenHub (Kling)',
		providerModelName: 'kling-image-v3',
		upstreamProtocol: 'volcengine',
		upstreamOperation: 'images.generations',
		adapter: 'tokenhub-kling-image',
		providerEndpoints: {
			volcengine: {
				endpoints: {
					'images.generations': 'https://tokenhub.example.com/v1/wand/kling-image/generation',
					'images.generations.tasks':
						'https://tokenhub.example.com/v1/wand/kling-image/tasks/{task_id}',
				},
			},
		},
		providerApiKey: 'sk-test',
		priceOverrideRaw: null,
		routeMeteredProfileJson: null,
		routeChargedProfileJson: null,
		customParams: null,
		routeGroup: 'default',
		routePriority: 0,
		routeWeight: 1,
	};
}

function submitted(taskId = 'task-1'): Response {
	return new Response(
		JSON.stringify({ code: 0, message: 'SUCCEED', data: { task_id: taskId, task_status: 'submitted' } }),
		{ status: 200, headers: { 'Content-Type': 'application/json' } }
	);
}

function task(status: string, extra: Record<string, unknown> = {}): Response {
	return new Response(
		JSON.stringify({ code: 0, message: 'SUCCEED', data: { task_status: status, ...extra } }),
		{ status: 200, headers: { 'Content-Type': 'application/json' } }
	);
}

describe('TokenHub Kling image driver', () => {
	it('提交后轮询到 succeed，转成 OpenAI images 响应', async () => {
		const calls: string[] = [];
		let posted: Record<string, unknown> | null = null;
		let polls = 0;

		const result = await dispatchTokenhubKlingImage(
			route(),
			{ prompt: '  一只橘猫  ', aspect_ratio: '1:1', negative_prompt: '低清' },
			undefined,
			null,
			undefined,
			{
				pollIntervalMs: 0,
				fetchImpl: async (url, init) => {
					calls.push(`${init?.method ?? 'GET'} ${String(url)}`);
					if (init?.method === 'POST') {
						posted = JSON.parse(String(init?.body)) as Record<string, unknown>;
						return submitted('task-abc');
					}
					polls += 1;
					if (polls < 3) {
						return task('processing');
					}
					return task('succeed', {
						task_result: { images: [{ index: 0, url: 'https://cdn.example/kling.png' }] },
					});
				},
			}
		);

		assert.deepEqual(posted, {
			model: 'kling-image-v3',
			prompt: '一只橘猫',
			negative_prompt: '低清',
			aspect_ratio: '1:1',
		});
		assert.deepEqual(calls, [
			'POST https://tokenhub.example.com/v1/wand/kling-image/generation',
			'GET https://tokenhub.example.com/v1/wand/kling-image/tasks/task-abc',
			'GET https://tokenhub.example.com/v1/wand/kling-image/tasks/task-abc',
			'GET https://tokenhub.example.com/v1/wand/kling-image/tasks/task-abc',
		]);

		assert.equal(result.response.status, 200);
		const body = (await result.response.json()) as { data: Array<{ url: string }> };
		assert.deepEqual(
			body.data.map((item) => item.url),
			['https://cdn.example/kling.png']
		);
		assert.equal(result.meta.imageCount, 1);
	});

	it('submitted 状态继续轮询，不当作完成', async () => {
		let polls = 0;
		const result = await dispatchTokenhubKlingImage(route(), { prompt: 'cat' }, undefined, null, undefined, {
			pollIntervalMs: 0,
			fetchImpl: async (_url, init) => {
				if (init?.method === 'POST') return submitted();
				polls += 1;
				if (polls === 1) return task('submitted');
				return task('succeed', { task_result: { images: [{ url: 'https://cdn.example/ok.png' }] } });
			},
		});
		assert.equal(polls, 2);
		assert.equal(result.response.status, 200);
	});

	it('缺 prompt 时直接 400，不打上游', async () => {
		let called = false;
		const result = await dispatchTokenhubKlingImage(route(), {}, undefined, null, undefined, {
			pollIntervalMs: 0,
			fetchImpl: async () => {
				called = true;
				return submitted();
			},
		});
		assert.equal(called, false);
		assert.equal(result.response.status, 400);
	});

	it('提交失败时透传上游状态与中文错误信息', async () => {
		const result = await dispatchTokenhubKlingImage(route(), { prompt: 'cat' }, undefined, null, undefined, {
			pollIntervalMs: 0,
			fetchImpl: async () =>
				new Response(
					JSON.stringify({ code: 400004, message: 'bad', message_zh: '模型或服务 ID 不存在' }),
					{ status: 400, headers: { 'Content-Type': 'application/json' } }
				),
		});
		assert.equal(result.response.status, 400);
		const body = (await result.response.json()) as { error: { message: string } };
		assert.equal(body.error.message, '模型或服务 ID 不存在');
		assert.equal(result.meta.imageCount, 0);
	});

	it('任务失败时返回 502 并带上游原因', async () => {
		const result = await dispatchTokenhubKlingImage(route(), { prompt: 'cat' }, undefined, null, undefined, {
			pollIntervalMs: 0,
			fetchImpl: async (_url, init) => {
				if (init?.method === 'POST') return submitted();
				return task('failed', { task_status_msg: '提示词触发安全审核' });
			},
		});
		assert.equal(result.response.status, 502);
		const body = (await result.response.json()) as { error: { message: string } };
		assert.equal(body.error.message, '提示词触发安全审核');
	});

	it('提交响应没有 task_id 时报 502', async () => {
		const result = await dispatchTokenhubKlingImage(route(), { prompt: 'cat' }, undefined, null, undefined, {
			pollIntervalMs: 0,
			fetchImpl: async () =>
				new Response(JSON.stringify({ code: 0, data: {} }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				}),
		});
		assert.equal(result.response.status, 502);
	});

	it('成功但没有图片时报 502', async () => {
		const result = await dispatchTokenhubKlingImage(route(), { prompt: 'cat' }, undefined, null, undefined, {
			pollIntervalMs: 0,
			fetchImpl: async (_url, init) => {
				if (init?.method === 'POST') return submitted();
				return task('succeed', { task_result: { images: [] } });
			},
		});
		assert.equal(result.response.status, 502);
	});

	it('adapter 不匹配时抛错，避免被错误分发', async () => {
		await assert.rejects(
			() =>
				dispatchTokenhubKlingImage(
					{ ...route(), adapter: 'volcengine-image' },
					{ prompt: 'cat' },
					undefined,
					null,
					undefined,
					{ pollIntervalMs: 0, fetchImpl: async () => submitted() }
				),
			/Unsupported Kling image adapter/
		);
	});
});
