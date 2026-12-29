/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-24.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * Ingress 公共流水线：鉴权上下文之后的模型解析、预算、选路、策略、熔断、failover 与异步记账。
 * 各端点只提供协议相关的 parse / dispatch，以及 accounting.describeOutcome（解读口径 + 脱敏）。
 * 记账路径：dispatch → outcome → buildAccountingEvent → sink.flush（默认直接 recordUsage）。
 */
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
	hasPositiveTotalBalance,
	parseReasoningLevels,
	applyReasoningEffortToBody,
	type GatewayRepositories,
	type ModelRow,
	type ResolvedModelSurfaceRow,
	type UpstreamProtocol,
} from '@octafuse/core';
import { sumModelGrantRemaining } from './model-grant-charge';
import type { Env } from '../app';
import type { ApiKeyContext } from '../middleware/auth';
import { scheduleBackgroundWork } from '../runtime/schedule-background-work';
import {
	allocateRequestLogId,
	buildAccountingEvent,
	createDirectFlushAccountingSink,
	defaultHasUsage,
	type ProxyEndpointAccounting,
} from './accounting';
import { createPostgresRequestContentRepository } from '@octafuse/core/db/postgres/request-content';
import { createContentSink, type ContentSink } from './accounting/content-sink';
import { buildCapturedContent } from './content-capture/extract';
import { resolveContentMaxChars } from './content-capture/limits';
import { GatewayErrorCode, NO_AVAILABLE_ROUTE_MESSAGE, type GatewayErrorCodeValue } from './gateway-error-codes';
import { budgetExceededMessage } from './budget-exceeded-message';
import { gatewayErrorJson, withGatewayRequestIdHeader } from './gateway-error-response';
import { recordUsage } from './usage-tracker';
import { resolveModelRouting } from './resolve-model-route-group';
import { modelVisibilityDenied } from './model-visibility';
import { resolveRoutesForSurface, type RouteResult } from './model-router';
import {
	buildAffinityKey,
	buildTierKeyPrefix,
	resolveRouteStrategyPlan,
} from './route-strategies';
import { stickyConfigFromSurface } from './provider-sticky-routing';
import {
	formatHttpErrorTextForRequestLog,
	materializeNonOkResponse,
} from './request-log-record-status';
import {
	maybeBlockUserModelCircuit,
	maybeTriggerUserModelCircuitFromUpstream,
	markUserModelSuccess,
} from './user-model-circuit-route';
import { EMPTY_USAGE, type ProxyResult } from './proxy';
import { chargeTokenRateLimit, enforceTokenRateLimit } from './token-rate-limit';
import type { FailoverDispatchOptions } from './failover-dispatch';
import { RequestTimingCollector } from './request-timing';
import { requestParameterSourcesForLog } from './request-log-shared';
import {
	DEFAULT_USAGE_SAFETY_TIMEOUT_MS,
	resolveStreamTimeouts,
} from './stream-timeout-env';

/** `usagePromise` 未 resolve 的绝对上限（代码默认）。部署可用 `USAGE_SAFETY_TIMEOUT_MS` 覆盖。 */
export const USAGE_SAFETY_TIMEOUT_MS = DEFAULT_USAGE_SAFETY_TIMEOUT_MS;

export type AuthedEnv = Env & { Variables: { apiKey: ApiKeyContext } };

export type PipelineParseResult<TBody> = {
	body: TBody;
	rawModelId: string;
};

export type PipelineDispatchContext<TBody> = {
	repos: GatewayRepositories;
	routes: RouteResult[];
	body: TBody;
	requestSignal: AbortSignal;
	options: FailoverDispatchOptions;
	context: Context<AuthedEnv>;
};

/**
 * 请求体字段级校验结果：非 null 表示不合法，由流水线在**网关侧**返回 400，
 * 同时仍写一条 `status=error` 的请求日志（不打上游、不扣费）。
 */
export type RequestValidationError = {
	message: string;
	code?: GatewayErrorCodeValue;
};

export interface ProxyEndpointSpec<TBody> {
	requestProtocol: Extract<UpstreamProtocol, 'openai' | 'anthropic' | 'gemini'>;
	requestOperation: string;
	strategyCapability: string;
	logTag: string;
	parseRequest: (c: Context<AuthedEnv>) => Promise<PipelineParseResult<TBody> | Response>;
	/**
	 * 解析通过、模型已解析后的字段级校验（如 Chat 的 `messages`）。
	 * 返回非 null 时网关侧直接 400，仍会写一条 error 请求日志，但绝不打上游。
	 */
	validateRequest?: (body: TBody) => RequestValidationError | null;
	dispatch: (ctx: PipelineDispatchContext<TBody>) => Promise<ProxyResult>;
	accounting: ProxyEndpointAccounting<TBody>;
	afterRoutesResolved?: (
		c: Context<AuthedEnv>,
		input: { routes: RouteResult[]; body: TBody; rawModelId: string }
	) => Response | null;
	logForward?: boolean;
	logRouteResolutionError?: boolean;
	logEmptyRoutes?: boolean;
	logRecordUsageError?: boolean;
}

export type LoadedProxyRoutes = {
	routes: RouteResult[];
	poolStrategy: string | null;
	poolTierStrategies: string | null;
	stickySurface: ResolvedModelSurfaceRow | null;
};

export type ResolvedProxySurface = {
	model: ModelRow;
	baseModelId: string;
	effectiveRouteGroup: string;
	routes: RouteResult[];
	poolStrategy: string | null;
	poolTierStrategies: string | null;
	stickySurface: ResolvedModelSurfaceRow | null;
};

/** 仅解析 Surface 路由池；调用方已完成模型解析。 */
export async function loadProxyRouteSurface(
	repos: GatewayRepositories,
	input: {
		modelId: string;
		routeGroup: string;
		requestProtocol: UpstreamProtocol;
		requestOperation: string;
	}
): Promise<{ ok: true; loaded: LoadedProxyRoutes } | { ok: false; message: string; cause: unknown }> {
	try {
		const resolvedSurface = await resolveRoutesForSurface(repos, {
			modelId: input.modelId,
			routeGroup: input.routeGroup,
			requestProtocol: input.requestProtocol,
			requestOperation: input.requestOperation,
		});
		return {
			ok: true,
			loaded: {
				routes: resolvedSurface.routes,
				poolStrategy: resolvedSurface.surface?.pool_strategy ?? null,
				poolTierStrategies: resolvedSurface.surface?.pool_tier_strategies ?? null,
				stickySurface: resolvedSurface.surface,
			},
		};
	} catch (err) {
		return {
			ok: false,
			message: err instanceof Error ? err.message : 'Model route resolution failed',
			cause: err,
		};
	}
}

/** 模型解析 + Surface 选路；images / audio 与 LLM 流水线共用。 */
export async function resolveProxySurface(
	repos: GatewayRepositories,
	input: {
		rawModelId: string;
		requestProtocol: UpstreamProtocol;
		requestOperation: string;
		visibleModels?: readonly string[] | null;
	}
): Promise<
	| { ok: true; surface: ResolvedProxySurface }
	| { ok: false; status: 403 | 404 | 502; message: string; cause?: unknown; baseModelId?: string }
> {
	const resolved = await resolveModelRouting(repos, input.rawModelId);
	if (!resolved) {
		return { ok: false, status: 404, message: 'Model not found' };
	}
	const visibilityDenied = modelVisibilityDenied(input.visibleModels, resolved.baseModelId);
	if (visibilityDenied) {
		return { ok: false, status: 403, message: visibilityDenied.error };
	}
	const { model, baseModelId, explicitGroup } = resolved;
	const effectiveRouteGroup = explicitGroup?.trim() || 'default';
	const loaded = await loadProxyRouteSurface(repos, {
		modelId: baseModelId,
		routeGroup: effectiveRouteGroup,
		requestProtocol: input.requestProtocol,
		requestOperation: input.requestOperation,
	});
	if (!loaded.ok) {
		return {
			ok: false,
			status: 502,
			message: loaded.message,
			cause: loaded.cause,
			baseModelId,
		};
	}
	return {
		ok: true,
		surface: {
			model,
			baseModelId,
			effectiveRouteGroup,
			...loaded.loaded,
		},
	};
}

export async function buildProxyFailoverOptions(input: {
	repos: GatewayRepositories;
	apiKey: ApiKeyContext;
	model: Pick<ModelRow, 'route_policy'>;
	baseModelId: string;
	effectiveRouteGroup: string;
	protocol: UpstreamProtocol;
	capability: string;
	poolStrategy: string | null;
	poolTierStrategies: string | null;
	stickySurface: ResolvedModelSurfaceRow | null;
	routes: RouteResult[];
	timing: RequestTimingCollector;
	/** 默认启用；audio.speech 历史路径未挂 sticky，保持原行为。 */
	includeSticky?: boolean;
	inboundHeaders?: Headers;
}): Promise<FailoverDispatchOptions> {
	const strategyPlan = await resolveRouteStrategyPlan({
		routePolicyRaw: input.model.route_policy ?? null,
		poolStrategy: input.poolStrategy,
		poolTierStrategies: input.poolTierStrategies,
		protocol: input.protocol,
		capability: input.capability,
		routeGroup: input.effectiveRouteGroup,
		repos: input.repos,
	});
	return {
		affinityKey: buildAffinityKey(
			input.apiKey.userId,
			input.baseModelId,
			input.effectiveRouteGroup,
			input.protocol
		),
		tierKeyPrefix: buildTierKeyPrefix(input.baseModelId, input.effectiveRouteGroup, input.protocol),
		strategy: strategyPlan.base,
		tierStrategies: strategyPlan.tierOverrides,
		timing: input.timing,
		inboundHeaders: input.inboundHeaders,
		...(input.includeSticky === false
			? {}
			: {
					routePoolId: input.stickySurface?.route_pool_id ?? input.routes[0]?.routePoolId ?? null,
					sticky: stickyConfigFromSurface(input.stickySurface),
				}),
	};
}

export { defaultHasUsage };

export function modelDisplayName(model: Pick<ModelRow, 'display_name'>, baseModelId: string): string {
	return model.display_name != null && String(model.display_name).trim() !== ''
		? String(model.display_name).trim()
		: baseModelId;
}

const contentSinks = new WeakMap<object, ContentSink>();

/** 每个 Postgres client 复用同一个队列；非 PG 驱动返回 null（正文捕获仅支持 PG）。 */
function getContentSink(repos: GatewayRepositories): ContentSink | null {
	const client = repos.client;
	if (client.driver !== 'postgres') return null;
	const key = client as unknown as object;
	const existing = contentSinks.get(key);
	if (existing) return existing;
	const sink = createContentSink(createPostgresRequestContentRepository(client));
	contentSinks.set(key, sink);
	return sink;
}

/**
 * 本地拒绝（未出网关）也要留痕：写一条 `status=error` 的请求日志，
 * `provider_id=gateway`、金额与 token 均为 0，与熔断短路同一形状。
 *
 * 为什么不是「不写日志」：参数不对是使用者最常遇到的问题，日志页只留一片空白，
 * 管理员与用户都无法自查；而写日志又绝不能扣费或计入上游延迟，所以单独走这条路径。
 */
function recordLocalRejectionLog(
	c: Context<AuthedEnv>,
	repos: GatewayRepositories,
	apiKey: ApiKeyContext,
	input: {
		baseModelId: string;
		modelName: string;
		requestBodyForLog: string | null;
		requestProtocol: UpstreamProtocol;
		requestOperation: string;
		status: ContentfulStatusCode;
		code: GatewayErrorCodeValue;
		message: string;
		startMs: number;
		timing: RequestTimingCollector;
	}
): Response {
	const requestLogId = allocateRequestLogId();
	const latencyMs = Date.now() - input.startMs;
	input.timing.markGatewayComplete();
	scheduleBackgroundWork(
		c,
		recordUsage(repos, {
			requestLogId,
			api_key_id: apiKey.keyId,
			user_id: apiKey.userId,
			user_email: apiKey.userEmail,
			ingress_host: apiKey.ingressHost ?? null,
			model_id: input.baseModelId,
			provider_id: 'gateway',
			model_name: input.modelName,
			request_body: input.requestBodyForLog,
			request_protocol: input.requestProtocol,
			request_operation: input.requestOperation,
			upstream_protocol: input.requestProtocol,
			upstream_operation: input.requestOperation,
			usage: EMPTY_USAGE,
			user_charged_cost_factors_json: apiKey.chargedCostFactors,
			request_started_at_ms: input.startMs,
			route_group: 'default',
			status: 'error',
			latency_ms: latencyMs,
			timing: input.timing.snapshot(),
			error_message: input.message,
			suppress_error_alert: true,
		}).catch((err) => {
			console.error(
				'[Gateway] local rejection recordUsage failed',
				err instanceof Error ? err.message : String(err)
			);
		})
	);
	return withGatewayRequestIdHeader(
		gatewayErrorJson(c, { status: input.status, code: input.code, message: input.message }),
		requestLogId
	);
}

export async function runProxyPipeline<TBody>(
	c: Context<AuthedEnv>,
	spec: ProxyEndpointSpec<TBody>
): Promise<Response> {
	const repos = c.get('repositories');
	const apiKey = c.get('apiKey');
	const start = Date.now();
	const timing = new RequestTimingCollector();

	// TPM 准入：只对配了 tpm 的层生效，放在解析请求体之前，超限时连 body 都不用解。
	// 放在 pipeline 而非中间件，是因为同一路径可能按模型分流到不同 handler（Gemini 图片透传），
	// 中间件只能按路径匹配，会把不该计量的入口一起卡住。
	const tokenHit = await enforceTokenRateLimit(
		apiKey.keyId,
		apiKey.userId,
		apiKey.rateLimit,
		apiKey.userRateLimit
	);
	if (tokenHit) {
		console.warn(
			`[Gateway RateLimit] tpm exceeded subject=${tokenHit.subject} used=${tokenHit.used} limit=${tokenHit.limit} keyId=${apiKey.keyId} userId=${apiKey.userId} retryAfter=${tokenHit.retryAfterSeconds}s`
		);
		return gatewayErrorJson(c, {
			status: 429,
			code: GatewayErrorCode.rateLimited,
			message: 'Rate limit exceeded',
			headers: {
				'Retry-After': String(tokenHit.retryAfterSeconds),
				'X-OctaFuse-RateLimit-Dimension': 'tpm',
			},
		});
	}

	const parsed = await spec.parseRequest(c);
	if (parsed instanceof Response) return parsed;

	const { body, rawModelId } = parsed;
	const resolved = await resolveModelRouting(repos, rawModelId);
	if (!resolved) {
		return gatewayErrorJson(c, {
			status: 404,
			code: GatewayErrorCode.modelNotFound,
			message: 'Model not found',
		});
	}
	const { model, baseModelId, explicitGroup } = resolved;
	const effectiveRouteGroup = explicitGroup?.trim() || 'default';
	const nameForLog = modelDisplayName(model, baseModelId);
	const requestBodyForLog = spec.accounting.requestBodyForLog(body);

	// 用户可见模型：配置了 visible_models 时拦截未开放模型（空/未配置=不过滤）
	const visibilityDenied = modelVisibilityDenied(apiKey.visibleModels, baseModelId);
	if (visibilityDenied) {
		return recordLocalRejectionLog(c, repos, apiKey, {
			baseModelId,
			modelName: nameForLog,
			requestBodyForLog,
			requestProtocol: spec.requestProtocol,
			requestOperation: spec.requestOperation,
			status: 403,
			code: visibilityDenied.code,
			message: visibilityDenied.error,
			startMs: start,
			timing,
		});
	}

	// campus-tokenhub: 思考级别映射 —— 按模型 metadata.reasoning_levels 改写 reasoning_effort。
	// 仅对 OpenAI 的 chat / responses 文本请求生效；未配置该能力的模型零改动。
	if (
		spec.requestProtocol === 'openai' &&
		(spec.requestOperation === 'chat' || spec.requestOperation === 'responses')
	) {
		applyReasoningEffortToBody(
			body as unknown as Record<string, unknown>,
			parseReasoningLevels(model.metadata)
		);
	}

	// 字段级校验放在预算与选路之前：参数不对就是 400，不该先被余额/路由挡住，
	// 但仍要写一条 error 请求日志（不扣费、不打上游）。
	const invalidRequest = spec.validateRequest?.(body);
	if (invalidRequest) {
		return recordLocalRejectionLog(c, repos, apiKey, {
			baseModelId,
			modelName: nameForLog,
			requestBodyForLog,
			requestProtocol: spec.requestProtocol,
			requestOperation: spec.requestOperation,
			status: 400,
			code: invalidRequest.code ?? GatewayErrorCode.invalidRequest,
			message: invalidRequest.message,
			startMs: start,
			timing,
		});
	}

	// 赠送额度按模型限定：周期/永久都为 0 时，只有「该模型」有可用赠送才放行，
	// 否则「只给 A 送了额度」的用户去调 B 会被放行并透支。
	const hasAccountBalance = hasPositiveTotalBalance(
		apiKey.budgetMax,
		apiKey.budgetSpent,
		apiKey.walletGranted,
		apiKey.walletSpent,
		apiKey.grantRemaining
	);
	const hasPoolBalance = hasPositiveTotalBalance(
		apiKey.budgetMax,
		apiKey.budgetSpent,
		apiKey.walletGranted,
		apiKey.walletSpent,
		0
	);
	if (
		!hasAccountBalance ||
		(!hasPoolBalance && (await sumModelGrantRemaining(repos, apiKey.userId, baseModelId, new Date())) <= 0)
	) {
		return gatewayErrorJson(c, {
			status: 403,
			code: GatewayErrorCode.budgetExceeded,
			// 账户整体还有余额、只是这个模型没有可用额度时点明模型，避免用户以为号被封了。
			message: budgetExceededMessage({
				budgetMax: apiKey.budgetMax,
				budgetSpent: apiKey.budgetSpent,
				walletGranted: apiKey.walletGranted,
				walletSpent: apiKey.walletSpent,
				grantRemaining: apiKey.grantRemaining,
				budgetPeriod: apiKey.budgetPeriod,
				modelId: hasAccountBalance ? baseModelId : undefined,
			}),
		});
	}

	const loaded = await loadProxyRouteSurface(repos, {
		modelId: baseModelId,
		routeGroup: effectiveRouteGroup,
		requestProtocol: spec.requestProtocol,
		requestOperation: spec.requestOperation,
	});
	if (!loaded.ok) {
		if (spec.logRouteResolutionError) {
			console.error(`[Gateway ${spec.logTag}] model route resolution failed`, {
				baseModelId,
				err: loaded.cause,
			});
		}
		return gatewayErrorJson(c, {
			status: 502,
			code: GatewayErrorCode.routeResolutionFailed,
			message: loaded.message,
		});
	}

	const { routes, poolStrategy, poolTierStrategies, stickySurface } = loaded.loaded;
	if (routes.length === 0) {
		if (spec.logEmptyRoutes) {
			if (spec.logTag === 'Responses') {
				console.warn('[Gateway Responses] no openai.responses route for model', {
					baseModelId,
					effectiveRouteGroup,
				});
			} else {
				console.warn(`[Gateway ${spec.logTag}] no openai route for model`, {
					baseModelId,
					effectiveRouteGroup,
				});
			}
		}
		return gatewayErrorJson(c, {
			status: 404,
			code: GatewayErrorCode.noRoute,
			message: NO_AVAILABLE_ROUTE_MESSAGE,
		});
	}

	const blockedAfterRoutes = spec.afterRoutesResolved?.(c, { routes, body, rawModelId });
	if (blockedAfterRoutes) return blockedAfterRoutes;

	if (spec.logForward) {
		console.log(
			`[Gateway ${spec.logTag}] forwarding baseModelId=${baseModelId} clientModel=${rawModelId} providerIds=${routes.map((r) => r.providerId).join(',')} keyId=${apiKey.keyId}`
		);
	}

	const circuitBlocked = maybeBlockUserModelCircuit(c, repos, apiKey, {
		baseModelId,
		modelNameForLog: nameForLog,
		requestBodyForLog,
		requestProtocol: spec.requestProtocol,
		startMs: start,
		timing,
	});
	if (circuitBlocked) return circuitBlocked;

	const requestLogId = allocateRequestLogId();
	const streamTimeouts = resolveStreamTimeouts(c.env);
	const failoverOptions = {
		...(await buildProxyFailoverOptions({
			repos,
			apiKey,
			model,
			baseModelId,
			effectiveRouteGroup,
			protocol: spec.requestProtocol,
			capability: spec.strategyCapability,
			poolStrategy,
			poolTierStrategies,
			stickySurface,
			routes,
			timing,
			inboundHeaders: c.req.raw.headers,
		})),
		firstChunkTimeoutMs: streamTimeouts.firstChunkTimeoutMs,
		idleTimeoutMs: streamTimeouts.idleTimeoutMs,
		headersTimeoutMs: streamTimeouts.headersTimeoutMs,
	};
	timing.markGatewayComplete();
	const proxyResult = await spec.dispatch({
		repos,
		routes,
		body,
		requestSignal: c.req.raw.signal,
		options: failoverOptions,
		context: c,
	});
	if (proxyResult.stickyMutationPromise) {
		scheduleBackgroundWork(c, proxyResult.stickyMutationPromise);
	}
	const { response, errorBodyText } = await materializeNonOkResponse(proxyResult.response);

	let userModelCircuitEvent = null;
	if (response.ok) {
		markUserModelSuccess(apiKey.userId, baseModelId);
	} else if (errorBodyText != null) {
		userModelCircuitEvent = maybeTriggerUserModelCircuitFromUpstream(
			apiKey.userId,
			baseModelId,
			response.status,
			response.headers.get('content-type'),
			errorBodyText,
			formatHttpErrorTextForRequestLog(
				response.status,
				response.headers.get('content-type'),
				errorBodyText
			)
		);
	}

	const alertCircuitEvents = userModelCircuitEvent
		? [...proxyResult.circuitEvents, userModelCircuitEvent]
		: proxyResult.circuitEvents;
	const usageOrSafety = Promise.race([
		proxyResult.usagePromise.then((usage) => ({
			usage,
			timedOut: false as const,
		})),
		new Promise<{ usage: typeof EMPTY_USAGE; timedOut: true }>((resolve) =>
			setTimeout(
				() => resolve({ usage: EMPTY_USAGE, timedOut: true }),
				streamTimeouts.usageSafetyTimeoutMs
			)
		),
	]);
	const accountingSink = createDirectFlushAccountingSink(repos);

	scheduleBackgroundWork(
		c,
		usageOrSafety
			.then(async ({ usage: usageCollected, timedOut }) => {
				const latencyMs = Date.now() - start;
				if (timedOut) timing.markStreamComplete();
				const described = spec.accounting.describeOutcome({
					body,
					usage: usageCollected,
					timedOut,
					headerRequestId: proxyResult.upstreamRequestId,
					httpStatus: response.status,
				});
				const stickyTrace = proxyResult.stickyTrace ? await proxyResult.stickyTrace() : null;
				const timingSnapshot = timing.snapshot();
				const upstreamRequestBody = spec.accounting.upstreamWireBodyForLog(proxyResult.chosenRoute, body);
				const sourceBody = spec.accounting.requestBodyForSources?.(body);
				const event = buildAccountingEvent({
					requestLogId,
					apiKey,
					described,
					usage: usageCollected,
					responseOk: response.ok,
					errorBodyText,
					responseStatus: response.status,
					responseContentType: response.headers.get('content-type'),
					baseModelId,
					modelName: nameForLog,
					modelPricingProfile: model.pricing_profile ?? null,
					requestProtocol: spec.requestProtocol,
					requestOperation: spec.requestOperation,
					requestBodyForLog,
					upstreamRequestBody,
					requestParameterSources: sourceBody && timingSnapshot.finalUpstreamHeadersMs != null
						? requestParameterSourcesForLog(proxyResult.chosenRoute, sourceBody, upstreamRequestBody, c.req.raw.headers)
						: undefined,
					chosenRoute: proxyResult.chosenRoute,
					stickyTrace,
					requestStartedAtMs: start,
					latencyMs,
					timing: timingSnapshot,
					circuitEvents: alertCircuitEvents,
					suppressErrorAlert: proxyResult.suppressErrorAlert,
				});
				// TPM 记账：只有本层配了 tpm 才累加，失败只告警、不影响 recordUsage
				await chargeTokenRateLimit(
					apiKey.keyId,
					apiKey.userId,
					apiKey.rateLimit,
					apiKey.userRateLimit,
					usageCollected
				);
				await accountingSink.flush(event);
				const contentSink = getContentSink(repos);
				if (contentSink) {
					const streamed = proxyResult.capturePromise ? await proxyResult.capturePromise : null;
					const content = buildCapturedContent({
						operation: spec.requestOperation,
						requestBody: body,
						outputText: streamed?.text ?? '',
						outputTruncated: streamed?.truncated ?? false,
						maxChars: resolveContentMaxChars(),
					});
					if (content.inputChars > 0 || content.outputChars > 0) {
						contentSink.enqueue({
							requestLogId,
							createdAt: event.created_at ?? new Date(start).toISOString(),
							userId: apiKey.userId,
							modelId: baseModelId,
							requestProtocol: spec.requestProtocol,
							requestOperation: spec.requestOperation,
							status: event.status,
							content,
						});
					}
				}
			})
			.catch((err) => {
				if (spec.logRecordUsageError) {
					console.error(
						`[Gateway ${spec.logTag}] recordUsage failed baseModelId=${baseModelId} keyId=${apiKey.keyId} error=${err instanceof Error ? err.message : String(err)}`
					);
				}
			})
	);

	return withGatewayRequestIdHeader(response, requestLogId);
}

export async function parseJsonModelBody(
	c: Context<AuthedEnv>
): Promise<PipelineParseResult<Record<string, unknown>> | Response> {
	let body: { model?: string; [k: string]: unknown };
	try {
		body = await c.req.json();
	} catch {
		return gatewayErrorJson(c, {
			status: 400,
			code: GatewayErrorCode.invalidJson,
			message: 'Invalid JSON body',
		});
	}
	const rawModelId = typeof body.model === 'string' ? body.model.trim() : '';
	if (!rawModelId) {
		return gatewayErrorJson(c, {
			status: 400,
			code: GatewayErrorCode.missingModel,
			message: 'Missing model',
		});
	}
	return { body, rawModelId };
}
