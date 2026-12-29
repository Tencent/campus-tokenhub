/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-22.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 语音入口接管并发名额释放：正文结束 / 客户端 cancel / 流 error 才释放；
 * 无正文或非 2xx 立即释放；未接管（含包装前抛异常）由中间件兜底；
 * 释放走自带的一次性令牌，重复释放只释放本次占用的名额。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	acquireConcurrencyLayers,
	createMemoryApiKeyRateLimitStore,
	releaseConcurrencyLayers,
} from '@octafuse/core';
import {
	createConcurrencyReleaser,
	takeOverResponseBodyForConcurrency,
	type ConcurrencyReleaser,
} from './concurrency-release';

const SUBJECT = 'ka:key-1';

function trackingReleaser(): { releaser: ConcurrencyReleaser; releases: () => number } {
	let releases = 0;
	const releaser = createConcurrencyReleaser([SUBJECT], async () => {
		releases += 1;
	});
	return { releaser, releases: () => releases };
}

function streamOf(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(chunk);
			controller.close();
		},
	});
}

function erroringStream(): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new Uint8Array([1]));
			controller.error(new Error('upstream stream broken'));
		},
	});
}

describe('并发释放令牌', () => {
	it('未接管时由调用方（中间件）兜底释放', async () => {
		const { releaser, releases } = trackingReleaser();
		assert.equal(releaser.isTakenOver(), false);
		await releaser.release();
		assert.equal(releases(), 1);
	});

	it('重复释放只生效一次，不依赖底层幂等', async () => {
		const { releaser, releases } = trackingReleaser();
		await releaser.release();
		await releaser.release();
		await releaser.release();
		assert.equal(releases(), 1);
	});

	it('inFlight = 2 时重复释放只释放本次名额，计数停在 1', async () => {
		const store = createMemoryApiKeyRateLimitStore();
		const layers = [{ subject: SUBJECT, maxConcurrency: 2 }];
		const first = await acquireConcurrencyLayers(layers, store);
		const second = await acquireConcurrencyLayers(layers, store);
		assert.equal(first.exceeded, false);
		assert.equal(second.exceeded, false);

		const releaser = createConcurrencyReleaser(second.acquired, (subjects) =>
			releaseConcurrencyLayers([...subjects], store)
		);
		await releaser.release();
		await releaser.release();
		await releaser.release();

		// 另一个在途请求的名额 MUST NOT 被偷走：仍剩 1 个在途
		const third = await acquireConcurrencyLayers(layers, store);
		assert.equal(third.exceeded, false);
		const fourth = await acquireConcurrencyLayers(layers, store);
		assert.equal(fourth.exceeded, true);
		assert.equal(fourth.hit?.used, 2);
	});

	it('没有占用任何名额时释放是空操作', async () => {
		let called = 0;
		const releaser = createConcurrencyReleaser([], async () => {
			called += 1;
		});
		await releaser.release();
		assert.equal(called, 0);
	});
});

describe('语音响应接管并发释放', () => {
	it('正文正常结束后释放', async () => {
		const { releaser, releases } = trackingReleaser();
		const response = new Response(streamOf([new Uint8Array([1, 2]), new Uint8Array([3])]), {
			status: 200,
			headers: { 'Content-Type': 'audio/mpeg' },
		});
		const taken = await takeOverResponseBodyForConcurrency(response, releaser);
		assert.notEqual(taken, null);
		assert.equal(releaser.isTakenOver(), true);
		assert.equal(releases(), 0);

		const bytes = new Uint8Array(await taken!.arrayBuffer());
		assert.deepEqual(bytes, new Uint8Array([1, 2, 3]));
		assert.equal(releases(), 1);
		assert.equal(taken!.headers.get('content-type'), 'audio/mpeg');
	});

	it('客户端 cancel 正文时释放', async () => {
		const { releaser, releases } = trackingReleaser();
		const response = new Response(streamOf([new Uint8Array([1])]), { status: 200 });
		const taken = await takeOverResponseBodyForConcurrency(response, releaser);
		assert.notEqual(taken, null);
		await taken!.body!.cancel();
		assert.equal(releases(), 1);
	});

	it('上游流 error 时释放', async () => {
		const { releaser, releases } = trackingReleaser();
		const response = new Response(erroringStream(), { status: 200 });
		const taken = await takeOverResponseBodyForConcurrency(response, releaser);
		assert.notEqual(taken, null);
		await assert.rejects(async () => {
			await taken!.arrayBuffer();
		});
		assert.equal(releases(), 1);
	});

	it('非 2xx 立即释放且不接管', async () => {
		const { releaser, releases } = trackingReleaser();
		const response = new Response('upstream failed', { status: 502 });
		const taken = await takeOverResponseBodyForConcurrency(response, releaser);
		assert.equal(taken, null);
		assert.equal(releaser.isTakenOver(), false);
		assert.equal(releases(), 1);
	});

	it('无正文的 2xx 立即释放且不接管', async () => {
		const { releaser, releases } = trackingReleaser();
		const response = new Response(null, { status: 200 });
		const taken = await takeOverResponseBodyForConcurrency(response, releaser);
		assert.equal(taken, null);
		assert.equal(releaser.isTakenOver(), false);
		assert.equal(releases(), 1);
	});

	it('包装正文前抛异常时不标记已接管，由中间件兜底释放', async () => {
		const { releaser, releases } = trackingReleaser();
		const broken = {
			ok: true,
			status: 200,
			statusText: 'OK',
			headers: new Headers(),
			get body(): ReadableStream<Uint8Array> {
				throw new Error('body unavailable');
			},
		} as unknown as Response;

		const taken = await takeOverResponseBodyForConcurrency(broken, releaser);
		assert.equal(taken, null);
		assert.equal(releaser.isTakenOver(), false);
		assert.equal(releases(), 0);

		// 中间件 finally 的兜底路径
		if (!releaser.isTakenOver()) await releaser.release();
		assert.equal(releases(), 1);
	});

	it('路由提前 return（未调用接管）时由中间件兜底释放', async () => {
		const { releaser, releases } = trackingReleaser();
		if (!releaser.isTakenOver()) await releaser.release();
		assert.equal(releases(), 1);
	});
});
