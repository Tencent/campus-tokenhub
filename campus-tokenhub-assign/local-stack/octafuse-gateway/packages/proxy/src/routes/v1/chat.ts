/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 用户路由：`POST /v1/chat/completions`（OpenAI 协议）。
 * 公共流水线见 `proxy-pipeline.ts`；本文件只保留 Chat 的脱敏与 dispatch。
 */
import { Hono } from 'hono';
import { requireApiKey } from '../../middleware/auth';
import { describeChatOutcome } from '../../services/accounting';
import type { RouteResult } from '../../services/model-router';
import { proxyChatCompletions } from '../../services/proxy';
import { finalizeRequestLogJson } from '../../services/request-log-shared';
import { summarizeMessagesShapeForLog } from '../../services/request-log-messages-shape';
import { summarizeOpenAiToolsForLog } from '../../services/request-log-tools-summary';
import { buildRouteRequestBody } from '../../services/route-default-params';
import {
	parseJsonModelBody,
	runProxyPipeline,
	type AuthedEnv,
	type RequestValidationError,
} from '../../services/proxy-pipeline';

/** OpenAI Chat Completions：去掉消息与内嵌多模态 data，保留采样/工具等元数据。 */
function openAiBodyRedactedForLog(body: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(body)) {
		if (k === 'messages' || k === 'input' || k === 'prompt' || k === 'data') {
			continue;
		}
		if (k === 'tools') {
			Object.assign(out, summarizeOpenAiToolsForLog(v));
			continue;
		}
		out[k] = v;
	}
	if (Array.isArray(body.messages)) {
		out._messages_count = body.messages.length;
		const shape = summarizeMessagesShapeForLog(body.messages);
		if (shape) out._messages_shape = shape;
	}
	return out;
}

function openAiRequestBodyForLog(body: Record<string, unknown>): string | null {
	return finalizeRequestLogJson(openAiBodyRedactedForLog(body));
}

/** 与 openai-driver 一致：`{ ...buildRouteRequestBody, model }` 再脱敏（与 messages 分写，便于日后分叉）。 */
function openAiUpstreamWireBodyForLog(route: RouteResult, body: Record<string, unknown>): string | null {
	const merged = buildRouteRequestBody(route, body);
	const wire = { ...merged, model: route.providerModelName };
	return finalizeRequestLogJson(openAiBodyRedactedForLog(wire));
}

/**
 * Chat Completions 的 `messages` 本地预校验：缺失、非数组、空数组、元素不是带 `role` 的对象，
 * 一律在网关侧 400，不打上游；但**照常写一条 `status=error` 的请求日志**（金额 0），
 * 便于在请求日志页直接看到「参数不对」。
 *
 * 为什么必须在本地拦：非法 `messages` 打到上游只会换回 400，除了白跑一次上游之外，
 * 还会被记成 `client_error` 打开 user+model 熔断（20s → 1min → 3min → 5min → 10min），
 * 把用户随后携带正确请求体的调用一起挡掉。
 *
 * 只校验 `role`，不校验 `content`：assistant 的 `tool_calls` 消息允许省略 `content`。
 */
export function isValidChatMessages(messages: unknown): boolean {
	if (!Array.isArray(messages) || messages.length === 0) {
		return false;
	}
	return messages.every((item) => {
		if (item === null || typeof item !== 'object' || Array.isArray(item)) {
			return false;
		}
		const role = (item as Record<string, unknown>).role;
		return typeof role === 'string' && role.trim().length > 0;
	});
}

/** 提供给 `runProxyPipeline` 的字段级校验入口：不合法时返回 400 文案，流水线负责写 error 日志。 */
export function validateChatRequest(body: Record<string, unknown>): RequestValidationError | null {
	if (isValidChatMessages(body.messages)) {
		return null;
	}
	return {
		message: 'Invalid request: "messages" must be a non-empty array of objects with a non-empty "role"',
	};
}

export const chatRoutes = new Hono<AuthedEnv>();

chatRoutes.use('*', requireApiKey);

/** body 须含 `model` 与合法的 `messages`；流式结束时异步记账，含 usage 兜底超时。 */
chatRoutes.post('/', async (c) =>
	runProxyPipeline(c, {
		requestProtocol: 'openai',
		requestOperation: 'chat',
		strategyCapability: 'chat',
		logTag: 'Chat',
		parseRequest: parseJsonModelBody,
		validateRequest: validateChatRequest,
		dispatch: ({ repos, routes, body, requestSignal, options }) =>
			proxyChatCompletions(repos, routes, body, requestSignal, options),
		accounting: {
			requestBodyForLog: openAiRequestBodyForLog,
			upstreamWireBodyForLog: openAiUpstreamWireBodyForLog,
			requestBodyForSources: (body) => body,
			describeOutcome: describeChatOutcome,
		},
		logForward: true,
		logRouteResolutionError: true,
		logEmptyRoutes: true,
		logRecordUsageError: true,
	})
);
