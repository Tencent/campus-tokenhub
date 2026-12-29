/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-22.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * Provider `endpoints` JSON：按协议配置 `base`（标准派生）或按 capability 的完整 URL 模板。
 * 权威列为 `providers.endpoints`。
 */
import {
	buildGeminiUpstreamActionUrl,
	isGeminiUpstreamAuthScheme,
	type GeminiContentAction,
	type GeminiUpstreamAction,
	type GeminiUpstreamAuthScheme,
} from './gemini-upstream-url';
import {
	GEMINI_EMBED_OPERATION,
	GEMINI_GENERATE_OPERATION,
	GEMINI_LEGACY_GENERATE_OPERATIONS,
	canonicalizeRequestOperation,
} from './route-topology';
import {
	buildOpenAiCompatibleImagesUrl,
	type UpstreamProtocol,
	UPSTREAM_PROTOCOLS,
} from './upstream-protocol';

/** 上游协议 capability；DashScope 音频把 HTTP、任务查询和两类 WSS 明确拆开。 */
export type ProviderEndpointCapability =
	| 'chat'
	| 'responses'
	| 'images.generations'
	| 'images.generations.multimodal'
	/** 异步生图的任务查询（Kling 这类提交后返回 task_id 的上游）。 */
	| 'images.generations.tasks'
	| 'images.edits'
	| 'audio.transcriptions'
	| 'audio.transcriptions.multimodal'
	| 'audio.transcriptions.tasks'
	| 'audio.speech'
	/** TokenHub Tenlai 原生语音合成（与 MiniMax 的 `audio.speech` 路径不同）。 */
	| 'audio.speech.tenlai'
	| 'embeddings'
	| 'audio.speech.multimodal'
	| 'audio.speech.realtime'
	| 'audio.transcriptions.realtime'
	| 'audio.realtime.inference'
	| 'audio.realtime.session'
	| 'audio.hotwords'
	| 'audio.voices'
	| 'messages'
	| 'models.generate'
	| 'models.embed'
	| 'generateContent'
	| 'streamGenerateContent';

export const OPENAI_ENDPOINT_CAPABILITIES = [
	'chat',
	'responses',
	'images.generations',
	'images.edits',
	'audio.transcriptions',
	'audio.speech',
	'embeddings',
] as const satisfies readonly ProviderEndpointCapability[];

export const ANTHROPIC_ENDPOINT_CAPABILITIES = ['messages'] as const satisfies readonly ProviderEndpointCapability[];

/** Canonical Gemini capability (drives UI / listConfiguredCapabilities). */
export const GEMINI_ENDPOINT_CAPABILITIES = [
	GEMINI_GENERATE_OPERATION,
	GEMINI_EMBED_OPERATION,
] as const satisfies readonly ProviderEndpointCapability[];

/** Legacy per-action Gemini endpoint keys still accepted on read/write. */
export const GEMINI_LEGACY_ENDPOINT_CAPABILITIES = [
	...GEMINI_LEGACY_GENERATE_OPERATIONS,
] as const satisfies readonly ProviderEndpointCapability[];

/** DashScope 原生音频 / 生图能力；同一 base 可派生官方 HTTP 与 WebSocket 路径。 */
export const DASHSCOPE_ENDPOINT_CAPABILITIES = [
	'audio.transcriptions',
	'audio.transcriptions.multimodal',
	'audio.transcriptions.tasks',
	'audio.speech',
	'audio.speech.multimodal',
	'audio.realtime.inference',
	'audio.realtime.session',
	'audio.hotwords',
	'audio.voices',
	'images.generations.multimodal',
] as const satisfies readonly ProviderEndpointCapability[];

/** MiniMax 原生能力：文件转写、同步语音合成、文生图。 */
export const MINIMAX_ENDPOINT_CAPABILITIES = [
	'audio.transcriptions',
	'audio.speech',
	'images.generations',
] as const satisfies readonly ProviderEndpointCapability[];

/**
 * ElevenLabs 原生能力：文件转写、文本转语音（voice_id 在路径里）、
 * 以及两条 WebSocket：TTS `stream-input`、实时转写。
 */
export const ELEVENLABS_ENDPOINT_CAPABILITIES = [
	'audio.transcriptions',
	'audio.transcriptions.realtime',
	'audio.speech',
	'audio.speech.realtime',
] as const satisfies readonly ProviderEndpointCapability[];

/** 火山方舟 / BytePlus ModelArk 原生能力。 */
export const VOLCENGINE_ENDPOINT_CAPABILITIES = [
	'images.generations',
	// 腾讯云 TokenHub 的 Kling 走异步任务制，复用 volcengine 协议挂任务查询路径
	'images.generations.tasks',
] as const satisfies readonly ProviderEndpointCapability[];

/**
 * 腾讯云 TokenHub 原生能力：只有文本转语音，MiniMax 与 Tenlai 路径不同
 * （`/v1/wand/minimax-tts/sync_tts`、`/v1/tenlai/ttsproxy/text_to_voice`）。
 * MUST 显式配置 `endpoints['audio.speech']`（MiniMax）与
 * `endpoints['audio.speech.tenlai']`（Tenlai）模板，不做路径猜测。
 */
export const TENCENT_ENDPOINT_CAPABILITIES = [
	'audio.speech',
	'audio.speech.tenlai',
] as const satisfies readonly ProviderEndpointCapability[];

const CAPABILITIES_BY_PROTOCOL: Record<UpstreamProtocol, readonly ProviderEndpointCapability[]> = {
	openai: OPENAI_ENDPOINT_CAPABILITIES,
	anthropic: ANTHROPIC_ENDPOINT_CAPABILITIES,
	gemini: GEMINI_ENDPOINT_CAPABILITIES,
	dashscope: DASHSCOPE_ENDPOINT_CAPABILITIES,
	minimax: MINIMAX_ENDPOINT_CAPABILITIES,
	volcengine: VOLCENGINE_ENDPOINT_CAPABILITIES,
	elevenlabs: ELEVENLABS_ENDPOINT_CAPABILITIES,
	tencent: TENCENT_ENDPOINT_CAPABILITIES,
};

/** Write-side whitelist: gemini accepts canonical + legacy keys. */
export const WRITABLE_CAPABILITIES_BY_PROTOCOL: Record<
	UpstreamProtocol,
	readonly ProviderEndpointCapability[]
> = {
	openai: OPENAI_ENDPOINT_CAPABILITIES,
	anthropic: ANTHROPIC_ENDPOINT_CAPABILITIES,
	gemini: [...GEMINI_ENDPOINT_CAPABILITIES, ...GEMINI_LEGACY_ENDPOINT_CAPABILITIES],
	dashscope: DASHSCOPE_ENDPOINT_CAPABILITIES,
	minimax: MINIMAX_ENDPOINT_CAPABILITIES,
	volcengine: VOLCENGINE_ENDPOINT_CAPABILITIES,
	elevenlabs: ELEVENLABS_ENDPOINT_CAPABILITIES,
	tencent: TENCENT_ENDPOINT_CAPABILITIES,
};

const ALL_CAPABILITIES = new Set<string>([
	...OPENAI_ENDPOINT_CAPABILITIES,
	...ANTHROPIC_ENDPOINT_CAPABILITIES,
	...GEMINI_ENDPOINT_CAPABILITIES,
	...GEMINI_LEGACY_ENDPOINT_CAPABILITIES,
	...DASHSCOPE_ENDPOINT_CAPABILITIES,
	...MINIMAX_ENDPOINT_CAPABILITIES,
	...VOLCENGINE_ENDPOINT_CAPABILITIES,
	...ELEVENLABS_ENDPOINT_CAPABILITIES,
	...TENCENT_ENDPOINT_CAPABILITIES,
]);

/** 单协议配置：`base` 与/或按 capability 的完整 URL 模板。 */
export type ProtocolEndpointsConfig = {
	base?: string;
	endpoints?: Partial<Record<ProviderEndpointCapability, string>>;
	/**
	 * Gemini 上游鉴权。仅 `gemini` 协议有效；省略则为 `query-key`。
	 * Vertex 兼容聚合商（七牛、ZenMux 等）须显式写 `bearer`。
	 */
	auth?: GeminiUpstreamAuthScheme;
};

/** 解析后的 `providers.endpoints` 对象（仅含已配置协议）。 */
export type ProviderEndpointsMap = Partial<Record<UpstreamProtocol, ProtocolEndpointsConfig>>;

/** 供 `parseProviderEndpoints` 读取的 provider 行字段。 */
export type ProviderEndpointsSource = {
	endpoints?: string | ProviderEndpointsMap | null;
};

function trimSlash(url: string): string {
	return url.replace(/\/+$/, '');
}

function nonEmptyTrimmed(raw: unknown): string | null {
	if (raw == null) return null;
	const s = String(raw).trim();
	return s === '' ? null : s;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function normalizeProtocolConfig(
	raw: unknown,
	protocol: UpstreamProtocol
): ProtocolEndpointsConfig | null {
	if (!isPlainObject(raw)) return null;
	const base = nonEmptyTrimmed(raw.base);
	const endpointsRaw = raw.endpoints;
	let endpoints: ProtocolEndpointsConfig['endpoints'];
	if (isPlainObject(endpointsRaw)) {
		const mapped: Partial<Record<ProviderEndpointCapability, string>> = {};
		for (const [cap, url] of Object.entries(endpointsRaw)) {
			const trimmed = nonEmptyTrimmed(url);
			if (!trimmed) continue;
			if (!ALL_CAPABILITIES.has(cap)) continue;
			mapped[cap as ProviderEndpointCapability] = trimmed;
		}
		if (Object.keys(mapped).length > 0) endpoints = mapped;
	}
	if (!base && !endpoints) return null;
	const cfg: ProtocolEndpointsConfig = {};
	if (base) cfg.base = trimSlash(base);
	if (endpoints) cfg.endpoints = endpoints;
	if (protocol === 'gemini' && isGeminiUpstreamAuthScheme(raw.auth)) cfg.auth = raw.auth;
	return cfg;
}

function normalizeEndpointsMap(raw: unknown): ProviderEndpointsMap | null {
	if (!isPlainObject(raw)) return null;
	const out: ProviderEndpointsMap = {};
	for (const protocol of UPSTREAM_PROTOCOLS) {
		if (!(protocol in raw)) continue;
		const cfg = normalizeProtocolConfig(raw[protocol], protocol);
		if (cfg) out[protocol] = cfg;
	}
	return Object.keys(out).length > 0 ? out : null;
}

/**
 * 解析 provider 的 endpoints 配置（`providers.endpoints` 列）。
 * NULL / 非法 / 空对象时返回空 map。
 */
export function parseProviderEndpoints(provider: ProviderEndpointsSource): ProviderEndpointsMap {
	const col = provider.endpoints;
	if (col != null && col !== '') {
		if (typeof col === 'string') {
			try {
				const parsed = normalizeEndpointsMap(JSON.parse(col) as unknown);
				if (parsed) return parsed;
			} catch {
				return {};
			}
		} else {
			const parsed = normalizeEndpointsMap(col);
			if (parsed) return parsed;
		}
	}
	return {};
}

/** 该协议下是否配置了 `base` 或任一 capability endpoint。 */
export function protocolHasEndpointsConfig(
	map: ProviderEndpointsMap,
	protocol: UpstreamProtocol
): boolean {
	const cfg = map[protocol];
	if (!cfg) return false;
	if (cfg.base) return true;
	return !!(cfg.endpoints && Object.keys(cfg.endpoints).length > 0);
}

/** 序列化为入库 JSON 文本；空配置返回 null。 */
export function serializeProviderEndpoints(map: ProviderEndpointsMap): string | null {
	const cleaned: ProviderEndpointsMap = {};
	for (const protocol of UPSTREAM_PROTOCOLS) {
		const cfg = map[protocol];
		if (!cfg) continue;
		const entry: ProtocolEndpointsConfig = {};
		if (cfg.base) entry.base = trimSlash(cfg.base);
		if (cfg.endpoints) {
			const eps: Partial<Record<ProviderEndpointCapability, string>> = {};
			for (const [cap, url] of Object.entries(cfg.endpoints)) {
				const t = nonEmptyTrimmed(url);
				if (t) eps[cap as ProviderEndpointCapability] = t;
			}
			if (Object.keys(eps).length > 0) entry.endpoints = eps;
		}
		if (protocol === 'gemini' && isGeminiUpstreamAuthScheme(cfg.auth)) {
			entry.auth = cfg.auth;
		}
		if (entry.base || entry.endpoints) cleaned[protocol] = entry;
	}
	return Object.keys(cleaned).length > 0 ? JSON.stringify(cleaned) : null;
}

function assertHttpUrl(url: string, label: string): void {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error(`${label} is not a valid URL`);
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error(`${label} must be http(s)`);
	}
}

function assertWebSocketUrl(url: string, label: string): void {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error(`${label} is not a valid URL`);
	}
	if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
		throw new Error(`${label} must be ws(s)`);
	}
}

function isDashScopeRealtimeCapability(capability: string): boolean {
	return capability === 'audio.realtime.inference' || capability === 'audio.realtime.session';
}

function isElevenLabsRealtimeCapability(capability: string): boolean {
	return capability === 'audio.speech.realtime' || capability === 'audio.transcriptions.realtime';
}

/**
 * 校验并规范化 admin 写入的 endpoints（对象或 JSON 字符串）。
 * @throws Error 结构 / 协议名 / capability / URL / Gemini `{model}` 不合法
 */
export function validateAndNormalizeProviderEndpoints(raw: unknown): ProviderEndpointsMap {
	let value: unknown = raw;
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (trimmed === '') return {};
		try {
			value = JSON.parse(trimmed) as unknown;
		} catch {
			throw new Error('endpoints must be valid JSON');
		}
	}
	if (value == null) return {};
	if (!isPlainObject(value)) {
		throw new Error('endpoints must be a JSON object');
	}

	const out: ProviderEndpointsMap = {};
	for (const [key, protoRaw] of Object.entries(value)) {
		if (!(UPSTREAM_PROTOCOLS as readonly string[]).includes(key)) {
			throw new Error(`endpoints: unknown protocol ${JSON.stringify(key)}`);
		}
		const protocol = key as UpstreamProtocol;
		if (!isPlainObject(protoRaw)) {
			throw new Error(`endpoints.${protocol} must be an object`);
		}
		const allowed = new Set<string>(WRITABLE_CAPABILITIES_BY_PROTOCOL[protocol]);
		const base = nonEmptyTrimmed(protoRaw.base);
		if (base) assertHttpUrl(base, `endpoints.${protocol}.base`);

		let endpoints: ProtocolEndpointsConfig['endpoints'];
		if (protoRaw.endpoints !== undefined && protoRaw.endpoints !== null) {
			if (!isPlainObject(protoRaw.endpoints)) {
				throw new Error(`endpoints.${protocol}.endpoints must be an object`);
			}
			const mapped: Partial<Record<ProviderEndpointCapability, string>> = {};
			for (const [cap, urlRaw] of Object.entries(protoRaw.endpoints)) {
				if (!allowed.has(cap)) {
					throw new Error(
						`endpoints.${protocol}.endpoints: unknown capability ${JSON.stringify(cap)}`
					);
				}
				const url = nonEmptyTrimmed(urlRaw);
				if (!url) continue;
				const urlForValidation = url
					.replace(/\{model\}/g, 'm')
					.replace(/\{action\}/g, 'a')
					.replace(/\{task_id\}/g, 't')
					.replace(/\{voice_id\}/g, 'v');
				if (
					(protocol === 'dashscope' && isDashScopeRealtimeCapability(cap)) ||
					(protocol === 'elevenlabs' && isElevenLabsRealtimeCapability(cap))
				) {
					assertWebSocketUrl(urlForValidation, `endpoints.${protocol}.endpoints.${cap}`);
				} else {
					assertHttpUrl(urlForValidation, `endpoints.${protocol}.endpoints.${cap}`);
				}
				if (protocol === 'gemini') {
					if (!url.includes('{model}')) {
						throw new Error(
							`endpoints.${protocol}.endpoints.${cap} must include {model} placeholder`
						);
					}
					if (
						(cap === GEMINI_GENERATE_OPERATION || cap === GEMINI_EMBED_OPERATION) &&
						!url.includes('{action}')
					) {
						throw new Error(
							`endpoints.${protocol}.endpoints.${cap} must include {action} placeholder`
						);
					}
				}
				if (
					protocol === 'dashscope' &&
					cap === 'audio.transcriptions.tasks' &&
					!url.includes('{task_id}')
				) {
					throw new Error(
						`endpoints.${protocol}.endpoints.${cap} must include {task_id} placeholder`
					);
				}
				if (
					protocol === 'elevenlabs' &&
					(cap === 'audio.speech' || cap === 'audio.speech.realtime') &&
					!url.includes('{voice_id}')
				) {
					throw new Error(
						`endpoints.${protocol}.endpoints.${cap} must include {voice_id} placeholder`
					);
				}
				mapped[cap as ProviderEndpointCapability] = url;
			}
			if (Object.keys(mapped).length > 0) endpoints = mapped;
		}

		// TokenHub 语音端点必须显式配置：MiniMax 用 `audio.speech`，Tenlai 用 `audio.speech.tenlai`；
		// 写入期即拒绝两个模板都缺的配置，不把错误推迟到运行期解析（`resolveUpstreamEndpoint`）。
		if (protocol === 'tencent' && !endpoints?.['audio.speech'] && !endpoints?.['audio.speech.tenlai']) {
			throw new Error(
				'endpoints.tencent must configure an explicit "audio.speech" (MiniMax) or "audio.speech.tenlai" (Tenlai) endpoint template (TokenHub 语音端点必须显式配置，不做路径猜测)'
			);
		}

		if (!base && !endpoints) {
			continue;
		}
		if (protoRaw.auth !== undefined && protoRaw.auth !== null && protoRaw.auth !== '') {
			if (protocol !== 'gemini') {
				throw new Error('endpoints.auth is only supported on gemini');
			}
			if (!isGeminiUpstreamAuthScheme(protoRaw.auth)) {
				throw new Error('endpoints.gemini.auth must be "query-key" or "bearer"');
			}
		}
		const cfg: ProtocolEndpointsConfig = {};
		if (base) cfg.base = trimSlash(base);
		if (endpoints) cfg.endpoints = endpoints;
		if (protocol === 'gemini' && isGeminiUpstreamAuthScheme(protoRaw.auth)) {
			cfg.auth = protoRaw.auth;
		}
		out[protocol] = cfg;
	}
	return out;
}

function fillEndpointTemplate(
	template: string,
	vars: { model?: string; action?: string; taskId?: string; voiceId?: string }
): string {
	return template
		.replace(/\{model\}/g, () => encodeURIComponent(vars.model ?? ''))
		.replace(/\{action\}/g, () => encodeURIComponent(vars.action ?? ''))
		.replace(/\{task_id\}/g, () => encodeURIComponent(vars.taskId ?? ''))
		.replace(/\{voice_id\}/g, () => encodeURIComponent(vars.voiceId ?? ''));
}

export type ResolveUpstreamEndpointOptions = {
	model?: string;
	/** Gemini action；与 capability 一致时可省略 */
	action?: string;
	providerId?: string;
	/** DashScope 异步文件识别任务查询 ID。 */
	taskId?: string;
	/** ElevenLabs 文本转语音的音色 ID（路径参数）。 */
	voiceId?: string;
};

function resolveGeminiWireAction(
	capability: ProviderEndpointCapability,
	options: ResolveUpstreamEndpointOptions
): GeminiContentAction {
	const fromOptions = options.action?.trim();
	if (fromOptions === 'generateContent' || fromOptions === 'streamGenerateContent') {
		return fromOptions;
	}
	if (capability === 'generateContent' || capability === 'streamGenerateContent') {
		return capability;
	}
	throw new Error(
		'Gemini upstream endpoint requires action (generateContent or streamGenerateContent)'
	);
}

function resolveGeminiEmbedAction(options: ResolveUpstreamEndpointOptions): GeminiUpstreamAction {
	const fromOptions = options.action?.trim();
	if (fromOptions === 'embedContent' || fromOptions === 'batchEmbedContents') {
		return fromOptions;
	}
	throw new Error('Gemini embed endpoint requires action (embedContent or batchEmbedContents)');
}

/** DashScope WSS 与 HTTP 共用 host，但协议和固定 API 根不同。 */
function buildDashScopeWebSocketUrl(base: string, endpoint: 'inference' | 'realtime'): string {
	const url = new URL(base);
	url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
	url.pathname = `/api-ws/v1/${endpoint}`;
	url.search = '';
	url.hash = '';
	return url.toString();
}

/** ElevenLabs WSS 与 HTTP 共用 base（形如 `https://api.elevenlabs.io/v1`），只换 scheme。 */
function buildElevenLabsWebSocketUrl(base: string, path: string): string {
	const url = new URL(base);
	url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
	url.pathname = `${trimSlash(url.pathname)}${path}`;
	url.search = '';
	url.hash = '';
	return url.toString();
}

/**
 * 解析实际上游完整 URL：capability 模板优先，否则用 `base` 按协议派生。
 * Gemini：`models.generate` 模板 → 旧 per-action 模板 → base 派生。
 */
export function resolveUpstreamEndpoint(
	protocol: UpstreamProtocol,
	capability: ProviderEndpointCapability,
	providerEndpoints: ProviderEndpointsMap,
	options: ResolveUpstreamEndpointOptions = {}
): string {
	const canonicalCapability = canonicalizeRequestOperation(
		protocol,
		capability
	) as ProviderEndpointCapability;
	const writable = WRITABLE_CAPABILITIES_BY_PROTOCOL[protocol];
	if (!(writable as readonly string[]).includes(capability) &&
		!(CAPABILITIES_BY_PROTOCOL[protocol] as readonly string[]).includes(canonicalCapability)) {
		throw new Error(
			`Capability ${JSON.stringify(capability)} is not valid for protocol "${protocol}"`
		);
	}

	const cfg = providerEndpoints[protocol];

	if (protocol === 'gemini' && canonicalCapability === GEMINI_EMBED_OPERATION) {
		const action = resolveGeminiEmbedAction(options);
		const model = options.model;
		const template = cfg?.endpoints?.[GEMINI_EMBED_OPERATION];
		if (template) {
			if (!model) throw new Error('Gemini upstream endpoint requires model name');
			return fillEndpointTemplate(template, { model, action });
		}
		const base = cfg?.base;
		if (base) {
			if (!model) throw new Error('Gemini upstream endpoint requires model name');
			return buildGeminiUpstreamActionUrl(trimSlash(base), model, action);
		}
		const who =
			options.providerId != null && options.providerId !== ''
				? `provider_id=${JSON.stringify(options.providerId)}`
				: 'provider';
		throw new Error(
			`${who}: no upstream endpoint for protocol "gemini" capability "${GEMINI_EMBED_OPERATION}" (configure providers.endpoints.gemini)`
		);
	}

	if (protocol === 'gemini') {
		const action = resolveGeminiWireAction(capability, options);
		const model = options.model;
		const familyTemplate = cfg?.endpoints?.[GEMINI_GENERATE_OPERATION];
		if (familyTemplate) {
			if (!model) throw new Error('Gemini upstream endpoint requires model name');
			return fillEndpointTemplate(familyTemplate, { model, action });
		}
		const legacyTemplate = cfg?.endpoints?.[action];
		if (legacyTemplate) {
			if (!model) throw new Error('Gemini upstream endpoint requires model name');
			return fillEndpointTemplate(legacyTemplate, { model, action });
		}
		const base = cfg?.base;
		if (base) {
			if (!model) throw new Error('Gemini upstream endpoint requires model name');
			return buildGeminiUpstreamActionUrl(trimSlash(base), model, action);
		}
		const who =
			options.providerId != null && options.providerId !== ''
				? `provider_id=${JSON.stringify(options.providerId)}`
				: 'provider';
		throw new Error(
			`${who}: no upstream endpoint for protocol "gemini" capability "${GEMINI_GENERATE_OPERATION}" (configure providers.endpoints.gemini)`
		);
	}

	const resolvedCapability = canonicalCapability;
	const allowed = CAPABILITIES_BY_PROTOCOL[protocol];
	if (!(allowed as readonly string[]).includes(resolvedCapability)) {
		throw new Error(
			`Capability ${JSON.stringify(capability)} is not valid for protocol "${protocol}"`
		);
	}

	const template = cfg?.endpoints?.[resolvedCapability];
	if (template) {
		if (resolvedCapability === 'audio.transcriptions.tasks' && !options.taskId) {
			throw new Error('DashScope task endpoint requires taskId');
		}
		if (
			protocol === 'elevenlabs' &&
			(resolvedCapability === 'audio.speech' || resolvedCapability === 'audio.speech.realtime') &&
			!options.voiceId
		) {
			throw new Error('ElevenLabs speech endpoint requires voiceId');
		}
		return fillEndpointTemplate(template, {
			model: options.model,
			action: options.action,
			taskId: options.taskId,
			voiceId: options.voiceId,
		});
	}

	const base = cfg?.base;
	// TokenHub 语音端点必须显式配置：即使配了 `base` 也不派生 `{base}/audio/speech`
	// （实测猜错路径会拿到 400 `invalid segment` / 404 这类误导性错误）。
	if (protocol === 'tencent') {
		const who =
			options.providerId != null && options.providerId !== ''
				? `provider_id=${JSON.stringify(options.providerId)}`
				: 'provider';
		const key =
			resolvedCapability === 'audio.speech.tenlai' ? 'audio.speech.tenlai' : 'audio.speech';
		throw new Error(
			`${who}: no upstream endpoint for protocol "tencent" capability "${resolvedCapability}" (configure providers.endpoints.tencent.endpoints["${key}"]; TokenHub 语音端点必须显式配置，不做路径猜测)`
		);
	}
	if (base) {
		const root = trimSlash(base);
		switch (resolvedCapability) {
			case 'chat':
				return `${root}/chat/completions`;
			case 'responses':
				return `${root}/responses`;
			case 'images.generations':
				if (protocol === 'minimax') return `${root}/image_generation`;
				// volcengine 与 OpenAI 一样：`{base}/images/generations`（base 形如 `…/api/v3`）。
				return buildOpenAiCompatibleImagesUrl(root, 'generations');
			case 'images.generations.tasks':
				// 异步生图的任务查询。腾讯云这类厂商路径不规整（`/v1/wand/kling-image/tasks/{id}`），
				// 实际都靠 provider.endpoints 的模板覆盖，这里的默认值只作兜底。
				if (!options.taskId) {
					throw new Error('Image generation task endpoint requires taskId');
				}
				return `${root}/images/generations/tasks/${encodeURIComponent(options.taskId)}`;
			case 'images.edits':
				return buildOpenAiCompatibleImagesUrl(root, 'edits');
			case 'audio.transcriptions':
				if (protocol === 'dashscope') {
					return `${root}/services/audio/asr/transcription`;
				}
				if (protocol === 'minimax') {
					return `${root}/speech_to_text`;
				}
				if (protocol === 'elevenlabs') {
					return `${root}/speech-to-text`;
				}
				return `${root}/audio/transcriptions`;
			case 'audio.transcriptions.multimodal':
				return `${root}/services/aigc/multimodal-generation/generation`;
			case 'audio.transcriptions.tasks':
				if (!options.taskId) {
					throw new Error('DashScope task endpoint requires taskId');
				}
				return `${root}/tasks/${encodeURIComponent(options.taskId)}`;
			case 'audio.speech':
				if (protocol === 'dashscope') {
					return `${root}/services/audio/tts/SpeechSynthesizer`;
				}
				if (protocol === 'minimax') {
					return `${root}/t2a_v2`;
				}
				if (protocol === 'elevenlabs') {
					if (!options.voiceId) {
						throw new Error('ElevenLabs speech endpoint requires voiceId');
					}
					return `${root}/text-to-speech/${encodeURIComponent(options.voiceId)}`;
				}
				return `${root}/audio/speech`;
			case 'audio.speech.multimodal':
				return `${root}/services/aigc/multimodal-generation/generation`;
			case 'audio.speech.realtime':
				if (!options.voiceId) {
					throw new Error('ElevenLabs speech endpoint requires voiceId');
				}
				return buildElevenLabsWebSocketUrl(
					root,
					`/text-to-speech/${encodeURIComponent(options.voiceId)}/stream-input`
				);
			case 'audio.transcriptions.realtime':
				return buildElevenLabsWebSocketUrl(root, '/speech-to-text/realtime');
			case 'embeddings':
				return `${root}/embeddings`;
			case 'images.generations.multimodal':
				return `${root}/services/aigc/multimodal-generation/generation`;
			case 'audio.realtime.inference':
				return buildDashScopeWebSocketUrl(root, 'inference');
			case 'audio.realtime.session':
				return buildDashScopeWebSocketUrl(root, 'realtime');
			case 'audio.hotwords':
				return `${root}/services/audio/asr/customization`;
			case 'audio.voices':
				return `${root}/services/audio/tts/customization`;
			case 'messages':
				return `${root}/v1/messages`;
			default: {
				throw new Error(`Unhandled capability: ${JSON.stringify(resolvedCapability)}`);
			}
		}
	}

	const who =
		options.providerId != null && options.providerId !== ''
			? `provider_id=${JSON.stringify(options.providerId)}`
			: 'provider';
	throw new Error(
		`${who}: no upstream endpoint for protocol "${protocol}" capability "${resolvedCapability}" (configure providers.endpoints.${protocol})`
	);
}

/**
 * 解析某协议下的 `base`（去尾斜杠）；仅 capability 模板、无 base 时抛错。
 * 新代码应优先使用 {@link resolveUpstreamEndpoint}。
 */
export function resolveEffectiveBaseUrl(
	protocol: UpstreamProtocol,
	provider: ProviderEndpointsSource,
	providerId?: string
): string {
	const map = parseProviderEndpoints(provider);
	const base = map[protocol]?.base;
	if (base) return base;
	const who =
		providerId != null && providerId !== ''
			? `provider_id=${JSON.stringify(providerId)}`
			: 'provider';
	throw new Error(
		`${who}: no upstream base URL for protocol "${protocol}" (configure providers.endpoints.${protocol}.base)`
	);
}

/**
 * 是否已为该协议配置 `base` 或任一 capability endpoint（创建路由前校验）。
 */
export function providerSupportsUpstreamProtocol(
	protocol: UpstreamProtocol,
	provider: ProviderEndpointsSource
): boolean {
	return protocolHasEndpointsConfig(parseProviderEndpoints(provider), protocol);
}

/**
 * 列出某协议在配置下可用的 capability（与 {@link resolveUpstreamEndpoint} 语义一致）：
 * - 有 `base` → 该协议全部 canonical capability（`tencent` 除外：base 不派生任何能力）
 * - 无 `base`、仅有 overrides → 仅已配置的那些（gemini：任一 family/legacy 键 → models.generate）
 * - 未配置协议 → 空数组
 */
export function listConfiguredCapabilities(
	map: ProviderEndpointsMap,
	protocol: UpstreamProtocol
): ProviderEndpointCapability[] {
	const cfg = map[protocol];
	if (!cfg) return [];
	const all = CAPABILITIES_BY_PROTOCOL[protocol];
	const endpoints = cfg.endpoints;
	// TokenHub 语音端点必须显式配置：`base` 不足以让任何 capability 可用。
	if (cfg.base && protocol !== 'tencent') return [...all];
	if (!endpoints) return [];
	if (protocol === 'gemini') {
		const hasGenerate =
			Boolean(endpoints[GEMINI_GENERATE_OPERATION]) ||
			Boolean(endpoints.generateContent) ||
			Boolean(endpoints.streamGenerateContent);
		const out: ProviderEndpointCapability[] = [];
		if (hasGenerate) out.push(GEMINI_GENERATE_OPERATION);
		if (endpoints[GEMINI_EMBED_OPERATION]) out.push(GEMINI_EMBED_OPERATION);
		return out;
	}
	return all.filter((cap) => Boolean(endpoints[cap]));
}
