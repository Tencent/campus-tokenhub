/**
 * 初始化（开箱即用）用的类型。
 *
 * preset 是「推荐模型清单」的版本化快照：provider 只有地址、没有密钥；
 * 密钥由学校在 /setup 里录入，门户不经手持久化（写进网关 providers 表）。
 */

export type OnboardingRouteStatus = 'active' | 'disabled';

/** 网关支持的同层路由策略（详见网关 docs/developers/reference/route-strategies.md）。 */
export type OnboardingRouteStrategy =
  | 'hash_affinity'
  | 'weighted_random'
  | 'weight_priority'
  | 'weighted_round_robin';

/** 模型级路由策略；只在「同款模型跨厂商共用路由池」时需要显式指定。 */
export type OnboardingRoutePolicy = {
  strategy?: OnboardingRouteStrategy;
  rules?: Record<string, { strategy: OnboardingRouteStrategy }>;
} | null;

export type OnboardingPricingProfile = {
  tiers?: {
    upto?: number | null;
    label?: string | null;
    input_price?: number | null;
    output_price?: number | null;
    cache_read_price?: number | null;
    cache_write_price?: number | null;
  }[];
  schedule?: { start: string; end: string; factor: number; days?: number[]; label?: string | null }[] | null;
  image_billing_mode?: string | null;
  image?: { default?: number | null } | null;
  /** 语音按字符计费（网关 `pricing-profile.ts` 的 `per_character`，须显式声明计费模式） */
  audio_billing_mode?: string | null;
  audio?: { price_per_character?: number | null; minimum_characters?: number | null } | null;
};

export type OnboardingPriceOverride = {
  charged_factor?: number;
  metered_factor?: number;
  provider_factor?: number;
  provider_factor_starts_at?: string | null;
  provider_factor_expires_at?: string | null;
  schedule?: unknown;
} | null;

/**
 * 一个模型对外开放的协议。
 *
 * 网关的 `model_routes` 是按「一条路由 = 一种协议」存的，所以同一模型要同时支持
 * Chat Completions、Responses、Messages，就得挂多条路由。初始化按这里的列表展开。
 *
 * 协议与上游拓扑的对应关系（网关 `isRouteAdapterCompatible` 严格校验，不能乱填）：
 *   chat      → upstream_protocol=openai     upstream_operation=chat
 *   responses → upstream_protocol=openai     upstream_operation=responses
 *   messages  → upstream_protocol=anthropic  upstream_operation=messages
 */
export type OnboardingModelProtocol = 'chat' | 'responses' | 'messages';

export const PROTOCOL_WIRE: Record<
  OnboardingModelProtocol,
  { upstreamProtocol: string; upstreamOperation: string }
> = {
  chat: { upstreamProtocol: 'openai', upstreamOperation: 'chat' },
  responses: { upstreamProtocol: 'openai', upstreamOperation: 'responses' },
  messages: { upstreamProtocol: 'anthropic', upstreamOperation: 'messages' },
};

export type OnboardingPresetModel = {
  id: string;
  displayName: string | null;
  vendor: string;
  contextWindow: number | null;
  maxTokens: number | null;
  inputModalities: string[] | null;
  outputModalities: string[] | null;
  pricingProfile: OnboardingPricingProfile | null;
  /** 模型级路由策略；同款模型（跨厂商）用它把路由池切到按权重分流 */
  routePolicy?: OnboardingRoutePolicy;
  /** 默认勾选；对应「现在这套实例里启用的模型」 */
  recommended: boolean;
  /** 需要在上游开通后付费，否则一次 402 会熔断整个供应商 */
  needsPostpaid: boolean;
  route: {
    providerModelName: string;
    /** 专用供应商覆盖（缺省用 preset.provider.id）；如 Kling 生图走 tencent-tokenhub-kling */
    providerId?: string;
    status: OnboardingRouteStatus;
    priority: number;
    /** 同层权重（整数 ≥ 1）；同款模型跨厂商共用一个路由池时按它分流 */
    weight?: number;
    /** 缺省时按 route 声明的 upstreamProtocol / upstreamOperation 建一条路由 */
    protocols?: OnboardingModelProtocol[];
    /** 显式转换适配器（如 volcengine-image）；缺省为 passthrough */
    adapter?: string;
    /**
     * 对外请求面（网关 `request_protocol` / `request_operation`）。
     *
     * 转换适配器要求请求面与映射声明逐字一致；缺省时网关回落到 `upstreamProtocol`，
     * 对 `tencent-tts-*`（声明 `openai.audio.speech` → `tencent.audio.speech`）会被判不兼容。
     */
    requestProtocol?: string;
    requestOperation?: string;
    upstreamProtocol: string;
    upstreamOperation: string;
    priceOverride: OnboardingPriceOverride;
  };
};

/**
 * 对话模型默认对外开放的协议：Chat Completions、Responses、Messages 三条路由都建。
 *
 * 只在供应商同时配了 openai 与 anthropic 端点时展开（见 `resolveModelProtocols`）：
 * 网关建路由时会校验 `providerSupportsUpstreamProtocol`，缺端点直接 400
 * `Provider has no base URL for upstream protocol "anthropic"`，整个初始化会被判失败。
 */
export const DEFAULT_CHAT_PROTOCOLS: readonly OnboardingModelProtocol[] = [
  'chat',
  'responses',
  'messages',
];

/** 供应商是否配置了某个上游协议的入口（`base` 或任一 capability endpoint）。 */
function hasProtocolEndpoint(
  endpoints: Record<string, unknown> | null | undefined,
  protocol: string
): boolean {
  const entry = endpoints?.[protocol];
  if (!entry || typeof entry !== 'object') return false;
  const record = entry as { base?: unknown; endpoints?: unknown };
  if (typeof record.base === 'string' && record.base.trim() !== '') return true;
  if (record.endpoints && typeof record.endpoints === 'object') {
    return Object.values(record.endpoints as Record<string, unknown>).some(
      (value) => typeof value === 'string' && value.trim() !== ''
    );
  }
  return false;
}

/** 上游是 openai/chat 且没有显式转换适配器，才算「对话模型」路由。 */
function isChatRoute(
  route: Pick<OnboardingPresetModel['route'], 'upstreamProtocol' | 'upstreamOperation' | 'adapter'>
): boolean {
  return route.upstreamProtocol === 'openai' && route.upstreamOperation === 'chat' && !route.adapter;
}

/**
 * 模型要按协议展开成哪几条路由。
 *
 * - 显式声明了 `protocols`：按声明（去重）。
 * - 没声明的对话模型：供应商 openai + anthropic 端点齐备时默认展开成三种协议；
 *   端点不齐（只接 openai 的供应商）保持单条，避免建路由被网关拒绝。
 * - 图片 / 向量 / 语音等非对话路由：没有协议可展开，返回空数组，
 *   由 `resolveRouteWires` 回落到 preset 里声明的上游拓扑。
 *
 * `providerEndpoints` 缺省时按「端点不齐」处理，行为与改造前一致。
 */
export function resolveModelProtocols(
  model: Pick<OnboardingPresetModel, 'route'>,
  providerEndpoints?: Record<string, unknown> | null
): OnboardingModelProtocol[] {
  const list = model.route.protocols;
  // 去重并保持声明顺序，避免 preset 写重复导致重复创建
  if (list && list.length > 0) return [...new Set(list)];
  if (!isChatRoute(model.route)) return [];
  const ready =
    hasProtocolEndpoint(providerEndpoints, 'openai') &&
    hasProtocolEndpoint(providerEndpoints, 'anthropic');
  return ready ? [...DEFAULT_CHAT_PROTOCOLS] : [];
}

export type OnboardingRouteWire = {
  /** 展示与日志里用的名字：声明了协议就是协议名，否则是上游 operation */
  label: string;
  upstreamProtocol: string;
  upstreamOperation: string;
};

/**
 * 模型实际要建的路由线。
 *
 * 能按协议展开的（声明了 `protocols`，或端点齐备的对话模型）按协议展开；
 * 其余（图片 / 向量 / 语音，以及端点不齐的对话模型）沿用推荐清单里的
 * `upstreamProtocol` / `upstreamOperation`，不能一律按 chat 处理——
 * 否则图片模型会被建成 `openai/chat/passthrough`，调 `/v1/images/generations` 报 No available route。
 */
export function resolveRouteWires(
  model: Pick<OnboardingPresetModel, 'route'>,
  providerEndpoints?: Record<string, unknown> | null
): OnboardingRouteWire[] {
  const protocols = resolveModelProtocols(model, providerEndpoints);
  if (protocols.length === 0) {
    return [
      {
        label: model.route.upstreamOperation,
        upstreamProtocol: model.route.upstreamProtocol,
        upstreamOperation: model.route.upstreamOperation,
      },
    ];
  }
  return protocols.map((protocol) => ({
    label: protocol,
    ...(PROTOCOL_WIRE[protocol] ?? {
      upstreamProtocol: model.route.upstreamProtocol,
      upstreamOperation: model.route.upstreamOperation,
    }),
  }));
}

export type OnboardingPreset = {
  version: string;
  generatedAt: string;
  provider: {
    id: string;
    name: string;
    kind: string;
    endpoints: Record<string, unknown>;
  };
  systemConfig: Record<string, string>;
  models: OnboardingPresetModel[];
};

export type PlanAction = 'create' | 'update' | 'skip';

export type PlanItem = {
  action: PlanAction;
  reasons: string[];
};

export type OnboardingPlan = {
  provider: PlanItem & { id: string };
  models: (PlanItem & { id: string })[];
  routes: (PlanItem & { id: string })[];
  config: (PlanItem & { key: string; value: string })[];
  summary: { create: number; update: number; skip: number };
};

export type ApplyStep = {
  /** 分组：provider / model / route / config */
  group: 'provider' | 'model' | 'route' | 'config';
  target: string;
  action: PlanAction;
  ok: boolean;
  message?: string;
};

export type ApplyResult = {
  ok: boolean;
  completed: boolean;
  steps: ApplyStep[];
  failed: number;
  created: number;
  updated: number;
  skipped: number;
};

export type OnboardingState = {
  completed: boolean;
  completedAt: string | null;
  owner: string | null;
  providerExists: boolean;
  /** 网关里已保存的 Key 掩码指纹（如 `sk-…x7Kp`）；为空表示没有可复用的 Key */
  existingKeyHint: string | null;
  /** 本次 preset 里已在网关存在的模型数 */
  modelCount: number;
  /** 本次 preset 里已在网关存在的模型 id（重跑初始化时用于预勾选） */
  enabledModelIds: string[];
  routeCount: number;
  /** 网关里是否已经有任何 provider（判断是不是全新实例） */
  gatewaySeeded: boolean;
  /** 目标供应商是否已显式配置 `tencent.endpoints["audio.speech"]`（TTS 导入前置条件，R2-13） */
  ttsEndpointConfigured: boolean;
};

export type ProbeResult = {
  ok: boolean;
  /** 上游 `/v1/models` 返回的模型 id；接口不可用但对话可用时为 null */
  models: string[] | null;
  /** 掩码后的 Key 指纹，只用于让用户确认填的是哪一把 */
  keyHint: string;
  error?: string;
  latencyMs: number;
};

/**
 * 上游返回、但推荐清单没收录的模型：价格默认取 `model-catalog.ts` 的腾讯云官方目录价，
 * 请求里显式传价时以显式值为准（给脚本/高级用法留的口子，页面不再要求填写）。
 * token 单价单位与网关一致：元 / 百万 tokens；imagePrice 单位：元 / 张。
 */
export type ExtraModelInput = {
  id: string;
  /** 0 或不传表示用目录价 */
  inputPrice: number;
  outputPrice: number;
  /** 图片生成模型按张计价；有值时忽略 inputPrice/outputPrice */
  imagePrice?: number | null;
  /** 缓存命中价（元/百万 tokens），通常由目录价带出 */
  cacheRead?: number | null;
};
