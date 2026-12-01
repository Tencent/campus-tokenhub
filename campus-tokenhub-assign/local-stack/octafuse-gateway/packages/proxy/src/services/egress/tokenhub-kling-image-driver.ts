/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-01.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * OpenAI `POST /v1/images/generations` → 腾讯云 TokenHub 的 Kling 生图（异步任务制）。
 *
 * 上游是两步：
 *   1. `POST {wand}/kling-image/generation` → `data.task_id`（`task_status: submitted`）
 *   2. `GET  {wand}/kling-image/tasks/{task_id}` → `processing` 反复几次后 `succeed`，
 *      图片在 `data.task_result.images[].url`
 *
 * 网关在内部把这两步串起来，对客户端仍是一次同步的 OpenAI 调用——否则前端拿到的
 * 是一个只含 task_id 的响应，等于多教一套轮询协议。
 *
 * 上游 state 取值以实测为准：`submitted` / `processing` / `succeed` / `failed`。
 */
import { applyRouteExtraHeaders, resolveProviderUpstreamSecret, resolveUpstreamEndpoint } from '@octafuse/core';
import { EMPTY_USAGE } from '../proxy';
import type { ProxyDispatchMeta, ProxyDispatchResult } from '../failover-dispatch';
import type { RouteResult } from '../model-router';
import type { RequestTimingAttempt, RequestTimingCollector } from '../request-timing';

export type KlingImageFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type TokenhubKlingImageOptions = {
	fetchImpl?: KlingImageFetch;
	/** 整次调用（提交 + 轮询）的总超时 */
	timeoutMs?: number;
	/** 轮询间隔 */
	pollIntervalMs?: number;
};

/**
 * 图像生成较慢，且上游排队波动大：同一模型实测 30s 出图，忙时到过 214s。
 * 留足余量取 5 分钟（nginx 侧 proxy_read_timeout 是 1 小时，不会先断）。
 */
const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_POLL_INTERVAL_MS = 5_000;

function asObject(value: unknown): Record<string, unknown> | null {
	return value != null && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function jsonResponse(status: number, payload: unknown): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
}

function fail(
	status: number,
	message: string,
	meta: ProxyDispatchMeta,
	abort?: ProxyDispatchMeta['imageAbortReason']
): ProxyDispatchResult {
	const payload = { error: { message } };
	meta.parsedBody = payload;
	meta.imageCount = 0;
	if (abort) meta.imageAbortReason = abort;
	return {
		response: jsonResponse(status, payload),
		usagePromise: Promise.resolve(EMPTY_USAGE),
		upstreamRequestId: null,
		meta,
	};
}

/** 上游用 `{code, message}` 表达错误，不是 OpenAI 的 `{error:{message}}`。 */
function upstreamErrorMessage(payload: unknown, status: number): string {
	const obj = asObject(payload);
	const message = obj?.message_zh ?? obj?.message;
	if (typeof message === 'string' && message.trim() !== '') return message.trim();
	return `HTTP ${status}`;
}

/** OpenAI 生图 body → Kling 提交 body。只映射 Kling 认的字段，其余丢弃。 */
function buildKlingBody(model: string, body: Record<string, unknown>): Record<string, unknown> {
	const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
	if (!prompt) throw new Error('prompt is required');

	const upstream: Record<string, unknown> = { model, prompt };
	if (typeof body.negative_prompt === 'string' && body.negative_prompt.trim() !== '') {
		upstream.negative_prompt = body.negative_prompt.trim();
	}
	// Kling 用画面比例而不是像素尺寸；调用方可以直接传 aspect_ratio。
	if (typeof body.aspect_ratio === 'string' && body.aspect_ratio.trim() !== '') {
		upstream.aspect_ratio = body.aspect_ratio.trim();
	}
	// 单图参考：OpenAI 侧用 image 传 URL / Base64
	if (typeof body.image === 'string' && body.image.trim() !== '') {
		upstream.image = body.image.trim();
	}
	return upstream;
}

type KlingTaskImage = { url?: unknown };

/** 轮询结果 → OpenAI images 响应。上游 `task_result.images[].url`。 */
function taskImagesToOpenAi(payload: unknown): { created: number; data: Array<{ url: string }> } | null {
	const data = asObject(asObject(payload)?.data);
	const taskResult = asObject(data?.task_result);
	const images = taskResult?.images;
	if (!Array.isArray(images)) return null;
	const urls = images
		.map((item) => (item as KlingTaskImage)?.url)
		.filter((url): url is string => typeof url === 'string' && url !== '');
	if (urls.length === 0) return null;
	return {
		created: Math.floor(Date.now() / 1000),
		data: urls.map((url) => ({ url })),
	};
}

async function waitForPoll(signal: AbortSignal, ms: number): Promise<void> {
	if (ms <= 0) return;
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			signal.removeEventListener('abort', onAbort);
			reject(new DOMException('Aborted', 'AbortError'));
		};
		signal.addEventListener('abort', onAbort, { once: true });
	});
}

/** 提交 + 轮询，直到出图或失败；对客户端表现为同步。 */
export async function dispatchTokenhubKlingImage(
	route: RouteResult,
	body: Record<string, unknown>,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options: TokenhubKlingImageOptions = {}
): Promise<ProxyDispatchResult> {
	if (route.adapter !== 'tokenhub-kling-image' || route.upstreamOperation !== 'images.generations') {
		throw new Error(`Unsupported Kling image adapter: ${route.adapter}`);
	}

	const fetchImpl = options.fetchImpl ?? fetch;
	const { secret } = await resolveProviderUpstreamSecret(route.providerApiKey);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	const onClientAbort = () => controller.abort();
	requestSignal?.addEventListener('abort', onClientAbort, { once: true });

	const meta: ProxyDispatchMeta = {
		imageUsage: null,
		parsedBody: null,
		imageBillingSize: null,
		imageCount: null,
	};

	try {
		let upstreamBody: Record<string, unknown>;
		try {
			upstreamBody = buildKlingBody(route.providerModelName, body);
		} catch (error) {
			return fail(400, error instanceof Error ? error.message : 'invalid image request', meta);
		}

		const submitUrl = resolveUpstreamEndpoint(
			'volcengine',
			'images.generations',
			route.providerEndpoints,
			{ providerId: route.providerId }
		);
		const submitResponse = await fetchImpl(submitUrl, {
			method: 'POST',
			headers: applyRouteExtraHeaders(
				{
					Authorization: `Bearer ${secret}`,
					'Content-Type': 'application/json',
				},
				route.customParams
			),
			body: JSON.stringify(upstreamBody),
			signal: controller.signal,
		});
		timing?.markAttemptHeaders(attempt, submitResponse.status);
		const submitBody = await submitResponse.json().catch(() => null);
		if (!submitResponse.ok) {
			return fail(submitResponse.status, upstreamErrorMessage(submitBody, submitResponse.status), meta);
		}

		const taskId = asObject(asObject(submitBody)?.data)?.task_id;
		if (typeof taskId !== 'string' || taskId.trim() === '') {
			return fail(502, 'Kling image generation returned no task_id', meta);
		}

		const queryUrl = resolveUpstreamEndpoint(
			'volcengine',
			'images.generations.tasks',
			route.providerEndpoints,
			{ providerId: route.providerId, taskId }
		);

		for (;;) {
			await waitForPoll(controller.signal, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
			const queryResponse = await fetchImpl(queryUrl, {
				method: 'GET',
				headers: applyRouteExtraHeaders({ Authorization: `Bearer ${secret}` }, route.customParams),
				signal: controller.signal,
			});
			const queryBody = await queryResponse.json().catch(() => null);
			if (!queryResponse.ok) {
				return fail(queryResponse.status, upstreamErrorMessage(queryBody, queryResponse.status), meta);
			}

			const data = asObject(asObject(queryBody)?.data);
			const status = typeof data?.task_status === 'string' ? data.task_status : '';
			if (status === 'submitted' || status === 'processing') continue;
			if (status !== 'succeed') {
				const reason =
					typeof data?.task_status_msg === 'string' && data.task_status_msg.trim() !== ''
						? data.task_status_msg.trim()
						: `Kling image generation ended with status ${status || 'UNKNOWN'}`;
				return fail(502, reason, meta);
			}

			const clientBody = taskImagesToOpenAi(queryBody);
			if (!clientBody) {
				return fail(502, 'Kling image generation finished without images', meta);
			}
			timing?.markStreamComplete();
			meta.parsedBody = clientBody;
			meta.imageCount = clientBody.data.length;
			return {
				response: jsonResponse(200, clientBody),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
				meta,
			};
		}
	} catch (error) {
		if (error instanceof Error && error.name === 'AbortError') {
			timing?.markStreamComplete();
			return fail(
				504,
				controller.signal.aborted ? 'Kling image generation timed out' : 'Kling image generation was cancelled',
				meta,
				requestSignal?.aborted ? 'client_abort' : 'gateway_timeout'
			);
		}
		// 上游网络层失败（fetch failed）时把 cause 一起打出来：只打 message 拿不到
		// ECONNRESET / 证书 / DNS 这些真实原因，排查只能靠猜。
		console.error('[Kling] 生图上游请求失败', {
			message: error instanceof Error ? error.message : String(error),
			cause: error instanceof Error ? (error.cause as Error | undefined)?.message : undefined,
			code: error instanceof Error ? (error.cause as { code?: string } | undefined)?.code : undefined,
		});
		throw error;
	} finally {
		clearTimeout(timer);
		requestSignal?.removeEventListener('abort', onClientAbort);
	}
}
