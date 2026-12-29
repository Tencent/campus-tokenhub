/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-22.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * OpenAI `/v1/audio/speech` → 腾讯云 TokenHub 原生语音。
 *
 * - `tencent-tts-minimax`：`POST {providers.endpoints.tencent.endpoints["audio.speech"]}`，同步返回内联 hex 音频。
 * - `tencent-tts-tenlai`：`POST {providers.endpoints.tencent.endpoints["audio.speech.tenlai"]}`，非流式返回音频 URL，由网关拉取后以二进制返回（见 `dispatchTencentTenlaiTts`）。
 *
 * 约定：
 * - 两种形态的 TokenHub 路径不同，端点一律显式配置、不做路径猜测
 *   （`resolveUpstreamEndpoint('tencent', 'audio.speech' | 'audio.speech.tenlai', …)`）。
 * - 失败不产出任何音频字节；网关自造错误走 `gatewayErrorResponse` + `GatewayErrorCode`，
 *   并标记 `meta.gatewayOriginated = true`（不重试、不写熔断、不走上游错误体透传）。
 * - 上游非 2xx 错误体按现状透传，但 MUST 脱敏其中的 URL query 与疑似密钥。
 * - 日志前缀统一 `[Gateway Audio]`，只记协议 + host + 状态码。
 */
import { promises as dns } from 'node:dns';
import {
	applyRouteExtraHeaders,
	resolveProviderUpstreamSecret,
	resolveUpstreamEndpoint,
	type ProviderEndpointCapability,
} from '@octafuse/core';
import {
	applyUpstreamExtraFields,
	protectedUpstreamPathsForRoute,
} from '@octafuse/core/upstream-extra-fields';
import type { RouteResult } from '../model-router';
import { EMPTY_USAGE, type UsageFromStream } from '../proxy';
import type { ProxyDispatchResult } from '../failover-dispatch';
import { GatewayErrorCode } from '../gateway-error-codes';
import { gatewayErrorResponse } from '../gateway-error-response';
import type { RequestTimingAttempt, RequestTimingCollector } from '../request-timing';
import { AUDIO_CONTENT_TYPES, AUDIO_MAX_BYTES, hexToBytes } from './audio-bytes';
import type {
	AudioSpeechDispatchOptions,
	AudioSpeechResponseFormat,
	NormalizedAudioSpeechRequest,
} from './audio-speech-driver';
import { extractUpstreamRequestId } from './upstream-request-id';

export type TencentTtsDispatchOptions = AudioSpeechDispatchOptions & {
	/** 音频 URL 单跳拉取超时（仅 Tenlai 形态）。 */
	timeoutMs?: number;
	/** 音频 URL 整条跳转链的耗时上限（仅 Tenlai 形态）。 */
	totalTimeoutMs?: number;
	/** 音频 URL 主机解析（仅 Tenlai 形态；默认 `dns.promises.lookup`）。 */
	resolveHost?: (hostname: string) => Promise<readonly string[]>;
	/** 音频 URL 拉取实现（仅 Tenlai 形态；默认 `fetch`）。 */
	audioFetchImpl?: typeof fetch;
};

const LOG_PREFIX = '[Gateway Audio]';

/** Tenlai 上游硬限制：单次文本不超过 100 字。 */
const TENLAI_MAX_TEXT_CHARACTERS = 100;
/** Tenlai 上游仅支持 mp3 / pcm，其余显式拒绝（不做静默降级）。 */
const TENLAI_OUTPUT_FORMATS: ReadonlySet<string> = new Set(['mp3', 'pcm']);
/**
 * Tenlai 官方默认音色编号（云晓芙 402000）。
 * 官方 Tenlai 同步语音合成契约要求 `voice_setting.voice_id` 为音色编号（6 位数字），
 * 不是 OpenAI 的音色名；OpenAI 客户端传默认名（如 alloy）时回退到该编号并记日志。
 */
const TENLAI_DEFAULT_VOICE_ID = '402000';
const TENLAI_VOICE_ID = /^\d{6}$/;
/** 音频 URL 拉取守卫：最大跟随 3 跳、每跳 5s、整链 15s。 */
const AUDIO_URL_MAX_REDIRECT_HOPS = 3;
const AUDIO_URL_FETCH_TIMEOUT_MS = 5000;
const AUDIO_URL_TOTAL_TIMEOUT_MS = 15000;

/** 上游「模型未开通」类错误码：按模型级失败处理，不计入供应商级故障。 */
const MODEL_SCOPED_ERROR_CODES = new Set(['401007']);

function isObject(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === 'object' && !Array.isArray(value);
}

function finiteInteger(value: unknown): number | null {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function voiceId(voice: NormalizedAudioSpeechRequest['voice']): string {
	return typeof voice === 'string' ? voice : voice.id;
}

/** OpenAI `voice` → Tenlai 官方 `voice_setting.voice_id`（6 位音色编号，数字类型）；非法音色名回退默认并记日志。 */
function tenlaiVoiceId(voice: NormalizedAudioSpeechRequest['voice']): number {
	const id = voiceId(voice).trim();
	if (TENLAI_VOICE_ID.test(id)) return Number(id);
	if (id !== '') logLine(`tencent tenlai voice is not an official voice id, falling back to ${TENLAI_DEFAULT_VOICE_ID}`);
	return Number(TENLAI_DEFAULT_VOICE_ID);
}

function logLine(message: string): void {
	console.warn(`${LOG_PREFIX} ${message}`);
}

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return 'unknown';
	}
}

/** 网关自造错误：统一形状 + `gatewayOriginated` 标记。 */
function gatewayOriginatedResult(
	status: 400 | 502,
	message: string,
	upstreamRequestId: string | null,
): ProxyDispatchResult {
	return {
		response: gatewayErrorResponse({
			status,
			code: status === 400 ? GatewayErrorCode.invalidRequest : GatewayErrorCode.upstreamRequestFailed,
			message,
		}),
		usagePromise: Promise.resolve(EMPTY_USAGE),
		upstreamRequestId,
		meta: { gatewayOriginated: true },
	};
}

/** 脱敏上游错误体里的 URL query 与疑似密钥（只对新 `tencent` 协议生效）。 */
export function redactTencentUpstreamErrorText(text: string): string {
	return text
		.replace(/(https?:\/\/[^\s"'<>?]*)\?[^\s"'<>]*/gi, (_m, base: string) => `${base}?[redacted]`)
		.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
		.replace(/\bsk-[A-Za-z0-9._~+/-]{4,}/gi, 'sk-[redacted]')
		.replace(/((?:api[_-]?key|key|token|secret|signature)\s*[=:]\s*)([^\s"'&,;]+)/gi, '$1[redacted]');
}

/** 上游非 2xx：按现状透传，但脱敏错误体；模型未开通类错误码标记 `failureScope: 'model'`。 */
async function upstreamErrorResult(
	response: Response,
	upstreamRequestId: string | null,
): Promise<ProxyDispatchResult> {
	const rawText = await response.text();
	const redacted = redactTencentUpstreamErrorText(rawText);
	const headers = new Headers(response.headers);
	headers.delete('content-length');
	headers.delete('content-encoding');
	const meta: ProxyDispatchResult['meta'] = {};
	if (isModelScopedFailure(response.status, rawText)) meta.failureScope = 'model';
	logLine(`tencent upstream non-ok status=${response.status} host=${hostOf(response.url || '')}`);
	return {
		response: new Response(redacted, {
			status: response.status,
			statusText: response.statusText,
			headers,
		}),
		usagePromise: Promise.resolve(EMPTY_USAGE),
		upstreamRequestId,
		meta,
	};
}

function isModelScopedFailure(status: number, bodyText: string): boolean {
	if (status !== 402) return false;
	for (const code of MODEL_SCOPED_ERROR_CODES) {
		if (bodyText.includes(code)) return true;
	}
	return false;
}

function readCharacters(payload: unknown): number | null {
	if (!isObject(payload)) return null;
	const usage = isObject(payload.usage) ? payload.usage : null;
	const fromUsage = usage ? finiteInteger(usage.chars) : null;
	if (fromUsage != null) return fromUsage;
	const extraInfo = isObject(payload.extra_info) ? payload.extra_info : null;
	return extraInfo ? finiteInteger(extraInfo.usage_characters) : null;
}

function readInlineHexAudio(payload: unknown): string | null {
	if (!isObject(payload)) return null;
	const data = isObject(payload.data) ? payload.data : null;
	const hex = data && typeof data.audio === 'string' ? data.audio : null;
	return hex && hex !== '' ? hex : null;
}

/** 两种形态共用的步骤结果：失败分支一律是「不产出任何音频字节」的网关自造错误。 */
type SpeechStep<T> = { ok: true; value: T } | { ok: false; result: ProxyDispatchResult };

/** 读取上游 JSON 响应体；解析失败按网关自造 502 处理。 */
async function readJsonPayload(
	response: Response,
	upstreamRequestId: string | null,
): Promise<SpeechStep<unknown>> {
	try {
		return { ok: true, value: await response.json() };
	} catch {
		return {
			ok: false,
			result: gatewayOriginatedResult(502, 'TokenHub speech returned invalid JSON', upstreamRequestId),
		};
	}
}

/** 内联 hex → 字节：超限不解码、非法 hex 不抛未捕获异常。 */
function readInlineHexAudioBytes(
	payload: unknown,
	response: Response,
	upstreamRequestId: string | null,
): SpeechStep<Uint8Array> {
	const hex = readInlineHexAudio(payload);
	if (!hex) {
		return {
			ok: false,
			result: gatewayOriginatedResult(502, 'TokenHub speech returned no audio data', upstreamRequestId),
		};
	}
	if (hex.length / 2 > AUDIO_MAX_BYTES) {
		logLine(`tencent inline audio exceeds byte limit host=${hostOf(response.url || '')}`);
		return {
			ok: false,
			result: gatewayOriginatedResult(502, 'TokenHub speech audio exceeds the size limit', upstreamRequestId),
		};
	}
	try {
		return { ok: true, value: hexToBytes(hex, AUDIO_MAX_BYTES) };
	} catch {
		return {
			ok: false,
			result: gatewayOriginatedResult(502, 'TokenHub speech returned invalid audio data', upstreamRequestId),
		};
	}
}

/** 字符用量 meta：上游有 usage → `upstream`，否则 `estimated`（由路由层按输入长度兜底）。 */
function charactersMeta(payload: unknown, restoredPaths: string[]): ProxyDispatchResult['meta'] {
	const characters = readCharacters(payload);
	const meta: ProxyDispatchResult['meta'] = {
		restoredUpstreamPaths: restoredPaths,
		audioCharactersSource: characters == null ? 'estimated' : 'upstream',
		audioEmitted: true,
	};
	if (characters != null) meta.audioCharacters = characters;
	return meta;
}

/** 日志只记协议 + host + 状态码，绝不记完整 URL（路径 / query 可能带签名）与密钥。 */
function urlLogFields(rawUrl: string, status: number | string): string {
	let protocol = 'unknown';
	let host = 'unknown';
	try {
		const parsed = new URL(rawUrl);
		protocol = parsed.protocol;
		host = parsed.host;
	} catch {
		// 非法 URL：保持 unknown，不回显原始串
	}
	return `protocol=${protocol} host=${host} status=${status}`;
}

function stripBrackets(host: string): string {
	return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

function parseIpv4(address: string): number[] | null {
	const parts = address.split('.');
	if (parts.length !== 4) return null;
	const octets: number[] = [];
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		const value = Number(part);
		if (value > 255) return null;
		octets.push(value);
	}
	return octets;
}

function isBlockedIpv4(octets: readonly number[]): boolean {
	const [a, b] = octets;
	if (a === 0) return true; // 未指定地址
	if (a === 127) return true; // 回环
	if (a === 10) return true; // 私网
	if (a === 172 && b >= 16 && b <= 31) return true; // 私网
	if (a === 192 && b === 168) return true; // 私网
	if (a === 169 && b === 254) return true; // 链路本地（含 169.254.169.254 云元数据）
	if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT，非公网
	return false;
}

/** 用 WHATWG URL 规范化 IPv6（展开写法 / 大小写 / 内嵌 IPv4 写法）；无法解析即视为非法。 */
function normalizeIpv6(address: string): string | null {
	try {
		return stripBrackets(new URL(`https://[${address}]/`).hostname).toLowerCase();
	} catch {
		return null;
	}
}

function isBlockedIpv6(rawAddress: string): boolean {
	const lower = normalizeIpv6(rawAddress);
	if (!lower) return true; // 非法（含带 zone id 的链路本地写法）一律拒绝
	if (lower === '::' || lower === '::1') return true; // 未指定 / 回环
	if (lower.startsWith('::ffff:')) {
		const mapped = parseIpv4(lower.slice('::ffff:'.length));
		// IPv4-mapped IPv6：能解析出点分写法按内嵌 IPv4 判定，否则（规范化后的十六进制写法）保守拒绝
		return mapped ? isBlockedIpv4(mapped) : true;
	}
	if (lower.startsWith('::')) return true; // IPv4 兼容写法（如 ::7f00:1）保守拒绝
	if (/^fe[89ab]/.test(lower)) return true; // fe80::/10 链路本地
	if (/^f[cd]/.test(lower)) return true; // fc00::/7 唯一本地
	return false;
}

/** 地址是否禁止出站：非法地址一律按禁止处理。 */
function isBlockedAddress(rawAddress: string): boolean {
	const address = stripBrackets(rawAddress.trim());
	const ipv4 = parseIpv4(address);
	if (ipv4) return isBlockedIpv4(ipv4);
	if (address.includes(':')) return isBlockedIpv6(address);
	return true;
}

function isBlockedHostname(hostname: string): boolean {
	const host = stripBrackets(hostname).toLowerCase();
	return host === '' || host === 'localhost' || host.endsWith('.localhost');
}

async function defaultResolveHost(hostname: string): Promise<readonly string[]> {
	const records = await dns.lookup(hostname, { all: true });
	return records.map((record) => record.address);
}

type GuardVerdict = { ok: true; url: URL } | { ok: false; reason: string };

/**
 * 音频 URL 出站守卫：仅 `https:`，拒绝 localhost 与回环 / 私网 / 链路本地 / 云元数据地址。
 * 域名单独判定，IP 字面量直接判定；`resolveHost` 可注入以便单测构造「域名 → 内网地址」。
 * `budgetMs` 为剩余耗时预算，DNS 解析超出预算即拒绝（不让整链无限等待）。
 */
async function assertFetchableAudioUrl(
	rawUrl: string,
	resolveHost: (hostname: string) => Promise<readonly string[]>,
	budgetMs: number,
): Promise<GuardVerdict> {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		return { ok: false, reason: 'invalid-url' };
	}
	if (url.protocol !== 'https:') return { ok: false, reason: 'non-https' };
	if (url.username || url.password) return { ok: false, reason: 'url-credentials' };
	if (isBlockedHostname(url.hostname)) return { ok: false, reason: 'blocked-host' };

	const literal = stripBrackets(url.hostname);
	const isIpLiteral = parseIpv4(literal) !== null || literal.includes(':');
	if (isIpLiteral) {
		return isBlockedAddress(literal) ? { ok: false, reason: 'blocked-address' } : { ok: true, url };
	}

	if (budgetMs <= 0) return { ok: false, reason: 'total-timeout' };
	let addresses: readonly string[] | null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		addresses = await Promise.race([
			resolveHost(url.hostname),
			new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), budgetMs);
			}),
		]);
	} catch {
		return { ok: false, reason: 'dns-failed' };
	} finally {
		if (timer) clearTimeout(timer);
	}
	if (!addresses) return { ok: false, reason: 'dns-timeout' };
	if (addresses.length === 0) return { ok: false, reason: 'dns-empty' };
	for (const address of addresses) {
		if (isBlockedAddress(address)) return { ok: false, reason: 'blocked-address' };
	}
	return { ok: true, url };
}

function isAudioContentType(contentType: string | null, responseFormat: AudioSpeechResponseFormat): boolean {
	if (!contentType) return false;
	const base = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
	if (base.startsWith('audio/')) return true;
	// pcm 上游常以 application/octet-stream 返回，仅在请求 pcm 时放行
	return base === 'application/octet-stream' && responseFormat === 'pcm';
}

/**
 * 流式限读（形状对齐 core `oauth-client-metadata.ts` 的 `readLimitedText`）：
 * 超限即 cancel，不返回部分正文。
 */
async function readLimitedBytes(response: Response, maxBytes: number): Promise<Uint8Array | null> {
	const declared = Number(response.headers.get('content-length') ?? 0);
	if (Number.isFinite(declared) && declared > maxBytes) {
		await response.body?.cancel().catch(() => undefined);
		return null;
	}
	if (!response.body) return new Uint8Array(0);
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel().catch(() => undefined);
			return null;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

function isRedirectStatus(status: number): boolean {
	return status >= 300 && status < 400;
}

/**
 * 拉取上游返回的音频 URL 并返回字节：逐跳复检地址、最多 3 跳、单跳与整链独立超时、
 * 共用 `AUDIO_MAX_BYTES` 上限、content-type 必须为音频。任何失败都不交付部分正文。
 *
 * 超时用 `setTimeout` + `AbortController` 实现（不依赖 `AbortSignal.any` / `AbortSignal.timeout`，
 * 便于在 Workers 运行时运行）；整链预算按「剩余时间」分摊到每一跳（含 DNS 与正文读取）。
 */
async function fetchAudioUrlBytes(
	rawUrl: string,
	request: NormalizedAudioSpeechRequest,
	options: TencentTtsDispatchOptions | undefined,
): Promise<SpeechStep<Uint8Array>> {
	const fetchImpl = options?.audioFetchImpl ?? fetch;
	const resolveHost = options?.resolveHost ?? defaultResolveHost;
	const hopTimeoutMs = options?.timeoutMs ?? AUDIO_URL_FETCH_TIMEOUT_MS;
	const deadline = Date.now() + (options?.totalTimeoutMs ?? AUDIO_URL_TOTAL_TIMEOUT_MS);
	const reject = (rawCurrentUrl: string, status: number | string, reason: string): SpeechStep<Uint8Array> => {
		logLine(`tencent audio url rejected ${urlLogFields(rawCurrentUrl, status)} reason=${reason}`);
		return {
			ok: false,
			result: gatewayOriginatedResult(502, 'TokenHub speech audio could not be fetched', null),
		};
	};

	let current = rawUrl;
	let hops = 0;
	for (;;) {
		const remainingMs = deadline - Date.now();
		if (remainingMs <= 0) return reject(current, '-', 'total-timeout');

		const verdict = await assertFetchableAudioUrl(current, resolveHost, remainingMs);
		if (!verdict.ok) return reject(current, '-', verdict.reason);

		const controller = new AbortController();
		const timer = setTimeout(
			() => controller.abort(new Error('audio url fetch timeout')),
			Math.min(hopTimeoutMs, Math.max(1, deadline - Date.now()))
		);
		try {
			let response: Response;
			try {
				response = await fetchImpl(verdict.url.href, {
					method: 'GET',
					redirect: 'manual',
					signal: controller.signal,
				});
			} catch {
				return reject(current, '-', 'fetch-failed');
			}

			if (isRedirectStatus(response.status)) {
				await response.body?.cancel().catch(() => undefined);
				if (hops >= AUDIO_URL_MAX_REDIRECT_HOPS) return reject(current, response.status, 'too-many-redirects');
				const location = response.headers.get('location');
				if (!location) return reject(current, response.status, 'redirect-without-location');
				try {
					current = new URL(location, verdict.url.href).href;
				} catch {
					return reject(current, response.status, 'invalid-redirect-location');
				}
				hops += 1;
				continue;
			}

			if (!response.ok) {
				await response.body?.cancel().catch(() => undefined);
				return reject(current, response.status, 'non-ok');
			}
			if (!isAudioContentType(response.headers.get('content-type'), request.responseFormat)) {
				await response.body?.cancel().catch(() => undefined);
				return reject(current, response.status, 'non-audio-content-type');
			}
			const bytes = await readLimitedBytes(response, AUDIO_MAX_BYTES).catch(() => null);
			if (!bytes) return reject(current, response.status, 'body-unreadable-or-too-large');
			if (bytes.length === 0) return reject(current, response.status, 'empty-body');
			return { ok: true, value: bytes };
		} finally {
			clearTimeout(timer);
		}
	}
}

function readAudioUrl(payload: unknown): string | null {
	if (!isObject(payload)) return null;
	const data = isObject(payload.data) ? payload.data : null;
	const url = data && typeof data.audio_url === 'string' ? data.audio_url : null;
	return url && url.trim() !== '' ? url : null;
}

/** 腾讯云 TTS 业务错误以 HTTP 200 的 `Response.Error` 返回，须显式识别避免被误报为「无音频」。 */
function readTencentResponseError(payload: unknown): { code: string; message: string } | null {
	if (!isObject(payload) || !isObject(payload.Response) || !isObject(payload.Response.Error)) return null;
	const error = payload.Response.Error;
	return {
		code: typeof error.Code === 'string' && error.Code.trim() ? error.Code.trim() : 'UpstreamError',
		message: typeof error.Message === 'string' ? error.Message : 'upstream business error',
	};
}

function binaryResult(
	bytes: Uint8Array,
	request: NormalizedAudioSpeechRequest,
	upstreamRequestId: string | null,
	meta: ProxyDispatchResult['meta'],
): ProxyDispatchResult {
	const usage: UsageFromStream = { ...EMPTY_USAGE };
	if (meta?.audioCharactersSource === 'upstream' && typeof meta.audioCharacters === 'number') {
		usage.audio_characters = meta.audioCharacters;
	}
	return {
		response: new Response(bytes, {
			status: 200,
			headers: {
				'Content-Type': AUDIO_CONTENT_TYPES[request.responseFormat],
				'Cache-Control': 'no-cache',
			},
		}),
		usagePromise: Promise.resolve(usage),
		upstreamRequestId,
		meta,
	};
}

type PostedSpeech =
	| { ok: true; response: Response; upstreamRequestId: string | null }
	| { ok: false; result: ProxyDispatchResult };

async function postTencentSpeech(
	route: RouteResult,
	capability: ProviderEndpointCapability,
	body: Record<string, unknown>,
	requestSignal: AbortSignal | undefined,
	timing: RequestTimingCollector | null | undefined,
	attempt: RequestTimingAttempt | undefined,
	options: TencentTtsDispatchOptions | undefined,
): Promise<PostedSpeech> {
	let url: string;
	try {
		url = resolveUpstreamEndpoint('tencent', capability, route.providerEndpoints, {
			providerId: route.providerId,
		});
	} catch (error) {
		// 端点未配置：网关自造错误，不发起上游请求。
		logLine(
			`tencent speech endpoint not configured providerId=${route.providerId} capability=${capability} error=${error instanceof Error ? error.message : String(error)}`
		);
		return {
			ok: false,
			result: gatewayOriginatedResult(
				502,
				`TokenHub speech endpoint "${capability}" is not configured for this provider`,
				null,
			),
		};
	}
	const { secret } = await resolveProviderUpstreamSecret(route.providerApiKey);
	const response = await (options?.fetchImpl ?? fetch)(url, {
		method: 'POST',
		headers: applyRouteExtraHeaders(
			{
				Authorization: `Bearer ${secret}`,
				'Content-Type': 'application/json',
			},
			route.customParams
		),
		body: JSON.stringify(body),
		signal: requestSignal,
	});
	timing?.markAttemptHeaders(attempt, response.status);
	return { ok: true, response, upstreamRequestId: extractUpstreamRequestId(response.headers) };
}

/** 形态特定的取音频实现：内联 hex 或音频 URL 拉取，失败一律不产出字节。 */
type AudioAcquirer = (
	payload: unknown,
	response: Response,
	upstreamRequestId: string | null,
) => SpeechStep<Uint8Array> | Promise<SpeechStep<Uint8Array>>;

/**
 * 两种形态共用的主干：构建请求体 → 打上游 → 非 2xx 脱敏透传 → 解析 JSON →
 * 取音频（形态特定）→ 写 usage 并输出二进制。任何失败分支都不产出音频字节。
 */
async function runTencentSpeech(
	route: RouteResult,
	capability: ProviderEndpointCapability,
	request: NormalizedAudioSpeechRequest,
	requestSignal: AbortSignal | undefined,
	timing: RequestTimingCollector | null | undefined,
	attempt: RequestTimingAttempt | undefined,
	options: TencentTtsDispatchOptions | undefined,
	buildBody: () => Record<string, unknown>,
	acquireAudio: AudioAcquirer,
): Promise<ProxyDispatchResult> {
	let applied: { body: Record<string, unknown>; restoredPaths: string[] };
	try {
		applied = applyUpstreamExtraFields({
			built: buildBody(),
			customParams: route.customParams,
			extras: request.extraFields,
			protectedPaths: protectedUpstreamPathsForRoute(route),
		});
	} catch (error) {
		return gatewayOriginatedResult(
			400,
			error instanceof Error ? error.message : 'Invalid extra fields',
			null,
		);
	}

	const posted = await postTencentSpeech(
		route,
		capability,
		applied.body,
		requestSignal,
		timing,
		attempt,
		options,
	);
	if (!posted.ok) return posted.result;
	const { response, upstreamRequestId } = posted;
	if (!response.ok) {
		return await upstreamErrorResult(response, upstreamRequestId);
	}

	const parsed = await readJsonPayload(response, upstreamRequestId);
	if (!parsed.ok) return parsed.result;
	const audio = await acquireAudio(parsed.value, response, upstreamRequestId);
	if (!audio.ok) return audio.result;
	return binaryResult(audio.value, request, upstreamRequestId, charactersMeta(parsed.value, applied.restoredPaths));
}

/**
 * TokenHub MiniMax 形态：`text` / `voice_setting` / `audio_setting` / `output_format`，
 * 同步返回内联 hex 音频。
 */
export async function dispatchTencentMinimaxTts(
	route: RouteResult,
	request: NormalizedAudioSpeechRequest,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: TencentTtsDispatchOptions
): Promise<ProxyDispatchResult> {
	return runTencentSpeech(
		route,
		'audio.speech',
		request,
		requestSignal,
		timing,
		attempt,
		options,
		() => ({
			model: route.providerModelName,
			text: request.input,
			voice_setting: { voice_id: voiceId(request.voice), speed: request.speed },
			audio_setting: { format: request.responseFormat },
			output_format: 'hex',
		}),
		(payload, response, upstreamRequestId) =>
			readInlineHexAudioBytes(payload, response, upstreamRequestId)
	);
}

/**
 * TokenHub Tenlai 形态：按腾讯云《Tenlai 同步语音合成》官方契约提交
 * `voice_setting.voice_id`（6 位数字音色编号，默认 402000 云晓芙）、
 * `audio_setting.sample_rate` 与 `output_format`，非流式返回 `data.audio_url`，
 * 由网关拉取后以二进制返回。HTTP 200 中的 `Response.Error` 业务错误显式识别并透传。
 *
 * 上游硬限制在网关侧前置校验（超限即 400 且不打上游）：`text` ≤ 100 字、`output_format` 仅 `mp3` / `pcm`。
 */
export async function dispatchTencentTenlaiTts(
	route: RouteResult,
	request: NormalizedAudioSpeechRequest,
	requestSignal?: AbortSignal,
	timing?: RequestTimingCollector | null,
	attempt?: RequestTimingAttempt,
	options?: TencentTtsDispatchOptions
): Promise<ProxyDispatchResult> {
	const textCharacters = Array.from(request.input).length;
	if (textCharacters > TENLAI_MAX_TEXT_CHARACTERS) {
		logLine(`tencent tenlai text too long characters=${textCharacters}`);
		return gatewayOriginatedResult(
			400,
			`TokenHub Tenlai speech text must not exceed ${TENLAI_MAX_TEXT_CHARACTERS} characters`,
			null,
		);
	}
	if (!TENLAI_OUTPUT_FORMATS.has(request.responseFormat)) {
		logLine(`tencent tenlai unsupported output format=${request.responseFormat}`);
		return gatewayOriginatedResult(
			400,
			'TokenHub Tenlai speech only supports mp3 and pcm output formats',
			null,
		);
	}

	return runTencentSpeech(
		route,
		'audio.speech.tenlai',
		request,
		requestSignal,
		timing,
		attempt,
		options,
		() => ({
			model: route.providerModelName,
			text: request.input,
			voice_setting: {
				voice_id: tenlaiVoiceId(request.voice),
				...(typeof request.speed === 'number' ? { speed: request.speed } : {}),
			},
			audio_setting: { sample_rate: 16000 },
			output_format: request.responseFormat,
		}),
		async (payload, _response, upstreamRequestId) => {
			const bizError = readTencentResponseError(payload);
			if (bizError) {
				logLine(`tencent tenlai business error code=${bizError.code}`);
				return {
					ok: false,
					result: gatewayOriginatedResult(
						bizError.code === 'InvalidParameterValue' ? 400 : 502,
						`TokenHub Tenlai speech failed: ${redactTencentUpstreamErrorText(`${bizError.code} ${bizError.message}`)}`,
						upstreamRequestId,
					),
				};
			}
			const audioUrl = readAudioUrl(payload);
			if (!audioUrl) {
				return {
					ok: false,
					result: gatewayOriginatedResult(502, 'TokenHub speech returned no audio data', upstreamRequestId),
				};
			}
			return await fetchAudioUrlBytes(audioUrl, request, options);
		}
	);
}
