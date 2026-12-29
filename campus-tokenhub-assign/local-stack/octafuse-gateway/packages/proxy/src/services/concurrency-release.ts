/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-22.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 并发名额的释放责任移交。
 *
 * - 中间件进入即占用名额，默认在 `finally` 兜底释放。
 * - 语音路由需要「正文结束后才释放」，因此可以接管释放责任：先成功包装正文、再标记已接管。
 * - 释放走**自带的一次性令牌**（`released` 标志 + 单次 `release()`），
 *   不依赖底层 `releaseConcurrency` / `releaseConcurrencyLayers` 的幂等：
 *   底层只在「计数不会变负」的意义上幂等，重复释放会偷走同 subject 上另一个在途请求的名额。
 */
import { releaseConcurrencyLayers } from '@octafuse/core';

export type ConcurrencyReleaser = {
	/** 路由接管释放责任；接管后中间件 `finally` 不再兜底释放。 */
	takeOver: () => void;
	isTakenOver: () => boolean;
	/** 释放本次占用的名额；重复调用只生效一次。 */
	release: () => Promise<void>;
};

export type ConcurrencyReleaseFn = (subjects: readonly string[]) => Promise<void>;

export function createConcurrencyReleaser(
	acquired: readonly string[],
	release: ConcurrencyReleaseFn = (subjects) => releaseConcurrencyLayers([...subjects])
): ConcurrencyReleaser {
	let released = false;
	let takenOver = false;
	return {
		takeOver: () => {
			takenOver = true;
		},
		isTakenOver: () => takenOver,
		release: async () => {
			// 先置位再 await：并发调用也只会真正释放一次。
			if (released) return;
			released = true;
			if (acquired.length === 0) return;
			await release(acquired);
		},
	};
}

/** 包装正文流：正常结束 / 客户端 cancel / 上游流 error 三条路径都释放一次。 */
function wrapBodyWithRelease(
	body: ReadableStream<Uint8Array>,
	releaser: ConcurrencyReleaser
): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read();
				if (done) {
					controller.close();
					await releaser.release();
					return;
				}
				controller.enqueue(value);
			} catch (error) {
				controller.error(error);
				await releaser.release();
			}
		},
		async cancel(reason) {
			try {
				await reader.cancel(reason);
			} finally {
				await releaser.release();
			}
		},
	});
}

/**
 * 语音路由接管并发释放。
 *
 * - 非 2xx 或无正文：立即释放，不接管（返回 `null`）。
 * - 包装正文抛异常：返回 `null` 且**不标记已接管**，由中间件 `finally` 兜底释放。
 * - 成功包装后**同步**标记已接管（标记在路由返回 Response 之前生效，中间件 `finally` 能立刻读到）。
 *
 * @returns 接管成功后的新 Response；未接管时为 `null`
 */
export async function takeOverResponseBodyForConcurrency(
	response: Response,
	releaser: ConcurrencyReleaser
): Promise<Response | null> {
	let body: ReadableStream<Uint8Array> | null;
	try {
		if (!response.ok) {
			await releaser.release();
			return null;
		}
		body = response.body;
	} catch {
		// 读取响应属性就抛异常：不标记已接管、不释放，由中间件 `finally` 兜底。
		return null;
	}
	if (!body) {
		await releaser.release();
		return null;
	}
	let taken: Response;
	try {
		taken = new Response(wrapBodyWithRelease(body, releaser), {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		});
	} catch {
		return null;
	}
	releaser.takeOver();
	return taken;
}
