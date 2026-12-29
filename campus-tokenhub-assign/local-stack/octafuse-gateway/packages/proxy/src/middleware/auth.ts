/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-24.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 用户 API 鉴权中间件：从多种客户端约定位置提取 sk，校验后写入 `c.set('apiKey', …)`。
 * 预算在「大部分路由」上于此拦截；`/v1/chat/completions` 等在具体路由内结合模型 free 通道再判断。
 */
import { createMiddleware } from 'hono/factory';
import { authenticateApiKey } from '../services/api-key-auth';
import type { Env } from '../app';
import { GatewayErrorCode } from '../services/gateway-error-codes';
import { clientIpFromHeaders, ipRestrictedMessage, isIpAllowed, loadIpAllowlist } from '../services/ip-allowlist';
import { sumActiveGrantRemaining } from '../services/model-grant-charge';
import { gatewayErrorJson } from '../services/gateway-error-response';
import { budgetExceededMessage } from '../services/budget-exceeded-message';
import { createConcurrencyReleaser } from '../services/concurrency-release';
import type { ApiKeyRateLimit } from '@octafuse/core';
import { isRealtimeUpgradePath, parseDashScopeRealtimeAuthProtocol } from '@octafuse/core/realtime-protocol';
import {
	acquireConcurrencyLayers,
	consumeRateLimitLayers,
	isOAuthAccessTokenValue,
	hasPositiveTotalBalance,
	keyAudioConcurrencySubject,
	keyImageConcurrencySubject,
	keyRateLimitSubject,
	rateLimitAudioConcurrencyOf,
	rateLimitConcurrencyOf,
	rateLimitImageConcurrencyOf,
	rateLimitRpmOf,
	resolveIngressHost,
	userAudioConcurrencySubject,
	userImageConcurrencySubject,
	userRateLimitSubject,
	type ConcurrencyLayer,
} from '@octafuse/core';

/** 与 `authenticateApiKey` 结果一致，供 `/v1/*` 处理器使用。 */
export type ApiKeyContext = {
  /** `api_keys.id` */
  keyId: string;
  userId: string;
  userEmail: string | null;
  budgetMax: number | null;
  budgetSpent: number;
  walletGranted: number;
  walletSpent: number;
  budgetPeriod: string;
  budgetResetAt: string | null;
  metadata: Record<string, unknown> | null;
  chargedCostFactors: string | null;
  /** `api_keys.rate_limit`; null = unlimited */
  rateLimit: ApiKeyRateLimit | null;
  /** `users.rate_limit`; null = user layer unlimited */
  userRateLimit: ApiKeyRateLimit | null;
  /** `users.visible_models`; null / empty = no model restriction */
  visibleModels: string[] | null;
  /** Request Host (observe only) */
  ingressHost: string | null;
  /** 当日按模型赠送剩余总额（鉴权时快照，仅用于预检与 /v1/me 展示） */
  grantRemaining: number;
  /**
   * 鉴权通过时刻（ISO）。赠送池的业务日按它算，避免响应结束跨 00:00 后记账算错天。
   */
  requestStartedAt: string;
};

/**
 * Canonical `/v1/messages`, plus temporary SoloEnt Agent aliases.
 *
 * TEMP(soloent): `/messages` and `/v1/v1/messages` exist only so old SoloEnt
 * clients can authenticate with `x-api-key`. Remove those two branches together
 * with the alias routes in `app.ts` once SoloEnt Agent 0.17.x and 0.18.0–0.18.5
 * are gone and their plugin JWTs (30 days) have expired. Keep `/v1/messages`.
 */
export function isAnthropicMessagesPath(path: string): boolean {
  return (
    path.startsWith('/v1/messages') ||
    path === '/messages' ||
    path.startsWith('/messages/') ||
    path === '/v1/v1/messages' ||
    path.startsWith('/v1/v1/messages/')
  );
}

/** 日志中脱敏展示密钥前缀。 */
export function maskKey(key: string): string {
  if (key.length <= 12) return '***';
  return `${key.slice(0, 8)}...${key.slice(-4)}`;
}

/**
 * 按路径兼容多 SDK：`Authorization: Bearer`、Anthropic `x-api-key`、Gemini 查询参数 `key` 或 `x-goog-api-key`。
 * @returns 明文 sk 或 null
 */
export function extractApiKey(c: { req: { header: (name: string) => string | undefined; path: string; url: string } }): string | null {
  const auth = c.req.header('Authorization');
  // 官方 DashScope SDK 的 WebSocket 握手写小写 `bearer`；HTTP 鉴权方案名本就不区分大小写。
  const bearer = auth && /^bearer\s/i.test(auth) ? auth.slice(7).trim() : '';
  if (bearer) {
    return bearer;
  }

	// 浏览器 WebSocket 无法自定义 Authorization；实时入口从协商子协议读取 Key。
	if (isRealtimeUpgradePath(c.req.path)) {
		const realtimeAuth = parseDashScopeRealtimeAuthProtocol(
			c.req.header('Sec-WebSocket-Protocol')
		);
		if (realtimeAuth) return realtimeAuth.apiKey;
	}

  const path = c.req.path;

  // Anthropic SDK commonly sends x-api-key. Also cover legacy SoloEnt Agent paths.
  if (isAnthropicMessagesPath(path)) {
    const anthropicKey = c.req.header('x-api-key')?.trim() ?? '';
    if (anthropicKey) {
      return anthropicKey;
    }
  }

  // ElevenLabs SDK sends xi-api-key on the native /elevenlabs/* surface.
  if (path.startsWith('/elevenlabs/')) {
    const elevenLabsKey = c.req.header('xi-api-key')?.trim() ?? '';
    if (elevenLabsKey) {
      return elevenLabsKey;
    }
  }

  // Gemini SDK commonly sends API key in query string or x-goog-api-key.
  if (path.startsWith('/v1beta/')) {
    try {
      const url = new URL(c.req.url);
      const queryKey = url.searchParams.get('key')?.trim() ?? '';
      if (queryKey) {
        return queryKey;
      }
    } catch {
      // ignore URL parse errors and continue header fallback
    }
    const googHeaderKey = c.req.header('x-goog-api-key')?.trim() ?? '';
    if (googHeaderKey) {
      return googHeaderKey;
    }
  }

  return null;
}

/**
 * MCP 清单请求不占 RPM。只在 JSON-RPC `tools/call` 时计数。
 * `batch=true` 表示请求体是 JSON-RPC 数组：底层 SDK 会逐条执行，而这里只能看到一个对象，
 * 调用方必须拒绝，否则一个请求可以绕过 RPM 执行多次 `tools/call`。
 */
export async function readJsonRpcMethod(c: {
  req: { method: string; raw: Request };
}): Promise<{ method: string | null; batch: boolean }> {
  if (c.req.method !== 'POST') {
    return { method: null, batch: false };
  }
  try {
    const text = await c.req.raw.clone().text();
    if (!text) return { method: null, batch: false };
    const body = JSON.parse(text) as unknown;
    if (Array.isArray(body)) return { method: null, batch: true };
    const method = (body as { method?: unknown } | null)?.method;
    return { method: typeof method === 'string' ? method : null, batch: false };
  } catch {
    return { method: null, batch: false };
  }
}

/** Only these REST endpoints resolve their own price before checking balance. */
export function isToolPriceCheckedRoute(method: string, path: string): boolean {
  if (method === 'GET') return path === '/v1/tools/pricing' || path === '/v1/tools/pricing/';
  return method === 'POST' && /^\/v1\/tools\/(web-search|web-fetch|web-deep-search|ai-detection)\/?$/.test(path);
}

/**
 * 并发类别：图片 / 语音各自独立一维，其余（对话等）沿用 `maxConcurrency`。
 *
 * 判定用**精确路径白名单**，与预算闸门的 `isImagesRoute` / `isAudioRoute`（后缀匹配）是两个独立函数：
 * 原生图片 / 音频透传入口（如 `/volcengine/api/v3/images/generations`）一律归 `default`，
 * 避免后缀相同的透传入口被误判进图片维度。
 */
export type ConcurrencyCategory = 'default' | 'image' | 'audio';

const IMAGE_CONCURRENCY_PATHS: ReadonlySet<string> = new Set([
  '/v1/images/generations',
  '/v1/images/edits',
]);
const AUDIO_CONCURRENCY_PATHS: ReadonlySet<string> = new Set([
  '/v1/audio/speech',
  '/v1/audio/transcriptions',
]);

export function resolveConcurrencyCategory(method: string, path: string): ConcurrencyCategory {
  if (method !== 'POST') return 'default';
  if (IMAGE_CONCURRENCY_PATHS.has(path)) return 'image';
  if (AUDIO_CONCURRENCY_PATHS.has(path)) return 'audio';
  return 'default';
}

/** 已记过回落日志的 subject；每个 subject 只记一条，避免逐请求刷日志。 */
const loggedConcurrencyFallbackSubjects = new Set<string>();

export function resetConcurrencyFallbackLogForTests(): void {
  loggedConcurrencyFallbackSubjects.clear();
}

function logConcurrencyFallbackOnce(subject: string, limit: number): void {
  if (loggedConcurrencyFallbackSubjects.has(subject)) return;
  loggedConcurrencyFallbackSubjects.add(subject);
  console.warn(
    `[Gateway RateLimit] concurrency fallback to maxConcurrency subject=${subject} limit=${limit}`
  );
}

/**
 * 按类别取上限：新维度显式配置则只用它（不与 `maxConcurrency` 叠加，`0` 是有效值不回落）；
 * 新维度未配置但已配 `maxConcurrency` 时按其回落——**subject 仍是新维度自己的**，
 * 只换上限，因此回落不会与对话共享在途计数。
 */
function resolveCategoryConcurrencyLimit(
  category: ConcurrencyCategory,
  limit: ApiKeyRateLimit | null,
  subject: string
): number | null {
  if (category === 'default') return rateLimitConcurrencyOf(limit);
  const own = category === 'image' ? rateLimitImageConcurrencyOf(limit) : rateLimitAudioConcurrencyOf(limit);
  if (own != null) return own;
  const fallback = rateLimitConcurrencyOf(limit);
  if (fallback == null) return null;
  logConcurrencyFallbackOnce(subject, fallback);
  return fallback;
}

/** 按请求类别组装并发层（Key 层 → User 层）；回落逻辑集中在这里。 */
export function buildConcurrencyLayers(params: {
  method: string;
  path: string;
  keyId: string;
  userId: string;
  keyRateLimit: ApiKeyRateLimit | null;
  userRateLimit: ApiKeyRateLimit | null;
}): ConcurrencyLayer[] {
  const category = resolveConcurrencyCategory(params.method, params.path);
  const keySubject =
    category === 'image'
      ? keyImageConcurrencySubject(params.keyId)
      : category === 'audio'
        ? keyAudioConcurrencySubject(params.keyId)
        : keyRateLimitSubject(params.keyId);
  const userSubject =
    category === 'image'
      ? userImageConcurrencySubject(params.userId)
      : category === 'audio'
        ? userAudioConcurrencySubject(params.userId)
        : userRateLimitSubject(params.userId);
  return [
    {
      subject: keySubject,
      maxConcurrency: resolveCategoryConcurrencyLimit(category, params.keyRateLimit, keySubject),
    },
    {
      subject: userSubject,
      maxConcurrency: resolveCategoryConcurrencyLimit(category, params.userRateLimit, userSubject),
    },
  ];
}

/**
 * 校验 API Key 并注入上下文；未授权返回 401，超额预算返回 403（部分路由豁免，见内联注释）。
 *
 * 这里只做 **RPM**：`requireApiKey` 挂在所有 `/v1/*` 入口上，而 TPM 只对具备统一 token 语义的
 * 5 个入口生效；同一路由下可能按模型分流到不同 handler（如 Gemini 图片透传），路径无法区分，
 * 因此 TPM 准入放在 `runProxyPipeline`（见 services/token-rate-limit.ts 的注释）。
 */
export const requireApiKey = createMiddleware<Env>(async (c, next) => {
  const key = extractApiKey(c);
  if (!key) {
    console.warn('[Gateway Auth] 401: missing API key in supported auth locations');
    return gatewayErrorJson(c, {
      status: 401,
      code: GatewayErrorCode.authFailed,
      message: 'Missing or invalid API key',
    });
  }

  // `oat_` 访问令牌只能访问 /mcp*（由 requireMcpCaller 校验）；其它入口一律拒绝，不当作用户 Key 处理。
  if (isOAuthAccessTokenValue(key)) {
    console.warn(`[Gateway Auth] 403 access token on non-MCP path=${c.req.path}`);
    return gatewayErrorJson(c, {
      status: 403,
      code: GatewayErrorCode.scopeDenied,
      message: 'OAuth access tokens can only be used with MCP endpoints',
    });
  }

  const repos = c.get('repositories');
  const authResult = await authenticateApiKey(repos, key);
  if (!authResult) {
    console.warn(`[Gateway Auth] 401 API key not found keyPrefix=${maskKey(key)}`);
    return gatewayErrorJson(c, {
      status: 401,
      code: GatewayErrorCode.authFailed,
      message: 'Invalid API key',
    });
  }
  console.log(`[Gateway Auth] key valid keyId=${authResult.keyId} userId=${authResult.userId}`);

  const ingressHost = resolveIngressHost(c.req.header('Host'), c.req.url);
  // 赠送池按「请求进入鉴权的时刻」定业务日：响应结束可能已跨 00:00
  const requestStartedAt = new Date().toISOString();

  // Allow GET /v1/me even when budget is 0 or rate-limited, so clients can show key / budget state
  const isKeyInfoRoute = c.req.method === 'GET' && c.req.path.endsWith('/me');
  // Allow GET /v1/models even when budget is exceeded or rate-limited (list only; Agent refreshes ~60s)
  const isModelsRoute = c.req.method === 'GET' && c.req.path.endsWith('/models');
  // 赠送额度也算可用余额：否则「有赠送、周期与永久都是 0」的用户会被下面误判 403
  const grantRemaining = isModelsRoute ? 0 : await sumActiveGrantRemaining(repos, authResult.userId);

  if (!isKeyInfoRoute && !isModelsRoute) {
    // 全校级访问来源限制：只在已鉴权的模型接口上校验，配置为空时不生效
    const ipAllowlist = await loadIpAllowlist(repos);
    if (ipAllowlist) {
      const clientIp = clientIpFromHeaders({
        cfConnectingIp: c.req.header('cf-connecting-ip'),
        realIp: c.req.header('x-real-ip'),
        forwardedFor: c.req.header('x-forwarded-for'),
      });
      if (!isIpAllowed(clientIp, ipAllowlist)) {
        // 回显被拦截的来源 IP：用户多在校内 NAT 后面，自己并不知道出口 IP，
        // 报给管理员加白名单时必须有这一条，否则只能干瞪眼。
        const blockedIp = clientIp || 'unknown';
        console.warn(
          `[Gateway IpAllowlist] 403 ip=${blockedIp} keyId=${authResult.keyId} userId=${authResult.userId} path=${c.req.path}`
        );
        return gatewayErrorJson(c, {
          status: 403,
          code: GatewayErrorCode.ipRestricted,
          message: ipRestrictedMessage(clientIp),
        });
      }
    }

    const { exceeded, retryAfterSeconds, hit } = await consumeRateLimitLayers([
      { subject: keyRateLimitSubject(authResult.keyId), rpm: rateLimitRpmOf(authResult.rateLimit) },
      { subject: userRateLimitSubject(authResult.userId), rpm: rateLimitRpmOf(authResult.userRateLimit) },
    ]);
    if (exceeded) {
      console.warn(
        `[Gateway RateLimit] rpm exceeded subject=${hit?.subject ?? '-'} used=${hit?.used ?? '-'} limit=${hit?.limit ?? '-'} keyId=${authResult.keyId} userId=${authResult.userId} retryAfter=${retryAfterSeconds}s`
      );
      return gatewayErrorJson(c, {
        status: 429,
        code: GatewayErrorCode.rateLimited,
        message: 'Rate limit exceeded',
        headers: {
          'Retry-After': String(retryAfterSeconds),
          'X-OctaFuse-RateLimit-Dimension': 'rpm',
        },
      });
    }

    // 并发闸门：进入即占用、响应结束释放；语音路由可接管释放责任（正文结束后才释放，见 5.3）。
    // 按请求类别选维度：图片 `imageConcurrency`（`ki:` / `ui:`）、语音 `audioConcurrency`（`ka:` / `ua:`）、
    // 其余 `maxConcurrency`（`k:` / `u:`）；三者互不叠加，新维度未配置时按 `maxConcurrency` 回落
    // （沿用新维度自己的 subject，只换上限）。未配置任何并发维度时 acquired 为空，等于不生效。
    const concurrency = await acquireConcurrencyLayers(
      buildConcurrencyLayers({
        method: c.req.method,
        path: c.req.path,
        keyId: authResult.keyId,
        userId: authResult.userId,
        keyRateLimit: authResult.rateLimit,
        userRateLimit: authResult.userRateLimit,
      })
    );
    if (concurrency.exceeded) {
      console.warn(
        `[Gateway RateLimit] concurrency exceeded subject=${concurrency.hit?.subject ?? '-'} inFlight=${concurrency.hit?.used ?? '-'} limit=${concurrency.hit?.limit ?? '-'} keyId=${authResult.keyId} userId=${authResult.userId}`
      );
      return gatewayErrorJson(c, {
        status: 429,
        code: GatewayErrorCode.rateLimited,
        message: 'Concurrency limit exceeded',
        headers: {
          'Retry-After': '1',
          'X-OctaFuse-RateLimit-Dimension': 'concurrency',
        },
      });
    }
    // 释放统一走一次性令牌：中间件兜底与路由接管共用同一个令牌，重复释放只释放本次占用的名额。
    const concurrencyReleaser = createConcurrencyReleaser(concurrency.acquired);
    c.set('concurrencyReleaser', concurrencyReleaser);
    try {
      // Budget check for chat / images / audio is done in route after resolving model (and pre-estimate)
      const isChatRoute = c.req.method === 'POST' && c.req.path.endsWith('/chat/completions');
      const isImagesRoute =
        c.req.method === 'POST' &&
        (c.req.path.endsWith('/images/generations') || c.req.path.endsWith('/images/edits'));
      const isAudioRoute =
        c.req.method === 'POST' && c.req.path.endsWith('/audio/transcriptions');
      if (
        !isKeyInfoRoute &&
        !isModelsRoute &&
        !isChatRoute &&
        !isImagesRoute &&
        !isAudioRoute &&
        !isToolPriceCheckedRoute(c.req.method, c.req.path) &&
        !hasPositiveTotalBalance(
          authResult.budgetMax,
          authResult.budgetSpent,
          authResult.walletGranted,
          authResult.walletSpent,
          grantRemaining
        )
      ) {
        return gatewayErrorJson(c, {
          status: 403,
          code: GatewayErrorCode.budgetExceeded,
          message: budgetExceededMessage({
            budgetMax: authResult.budgetMax,
            budgetSpent: authResult.budgetSpent,
            walletGranted: authResult.walletGranted,
            walletSpent: authResult.walletSpent,
            grantRemaining,
            budgetPeriod: authResult.budgetPeriod,
          }),
        });
      }

      c.set('apiKey', {
        keyId: authResult.keyId,
        userId: authResult.userId,
        userEmail: authResult.userEmail,
        budgetMax: authResult.budgetMax,
        budgetSpent: authResult.budgetSpent,
        walletGranted: authResult.walletGranted,
        walletSpent: authResult.walletSpent,
        budgetPeriod: authResult.budgetPeriod,
        budgetResetAt: authResult.budgetResetAt,
        metadata: authResult.metadata,
        chargedCostFactors: authResult.chargedCostFactors,
        rateLimit: authResult.rateLimit,
        userRateLimit: authResult.userRateLimit,
        visibleModels: authResult.visibleModels,
        ingressHost,
        requestStartedAt,
        grantRemaining,
      });
      await next();
    } finally {
      // 语音名额由语音路由接管、正文结束后才释放；未接管（含接管前抛异常 / 提前 return）在此兜底释放。
      if (!concurrencyReleaser.isTakenOver()) await concurrencyReleaser.release();
    }
  } else {
    // `GET /v1/models`（列表）与 `GET /v1/me`（自身状态）刻意跳过限流与预算校验，
    // 但**必须**继续执行下游路由，且必须写入同样的 apiKey 上下文——
    // 漏掉上下文时路由读到 undefined（如 chargedCostFactors）会 500；
    // 漏掉 next 时请求进不了路由，Hono 会抛 "Context is not finalized"。
    c.set('apiKey', {
      keyId: authResult.keyId,
      userId: authResult.userId,
      userEmail: authResult.userEmail,
      budgetMax: authResult.budgetMax,
      budgetSpent: authResult.budgetSpent,
      walletGranted: authResult.walletGranted,
      walletSpent: authResult.walletSpent,
      budgetPeriod: authResult.budgetPeriod,
      budgetResetAt: authResult.budgetResetAt,
      metadata: authResult.metadata,
      chargedCostFactors: authResult.chargedCostFactors,
      rateLimit: authResult.rateLimit,
      userRateLimit: authResult.userRateLimit,
      visibleModels: authResult.visibleModels,
      ingressHost,
      requestStartedAt,
      grantRemaining,
    });
    await next();
  }
});
