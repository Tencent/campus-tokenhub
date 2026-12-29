/**
 * 初始化预设里的「思考级别」配置（与网关 `models.metadata.reasoning_levels` 同结构）。
 *
 * 门户是独立 Next 应用，不能直接 import `@octafuse/core`，这里单独维护一份最小结构；
 * 写入网关时序列化为 `{ "reasoning_levels": { enabled, levels } }`。
 *
 * 取值依据腾讯云 TokenHub 2026-12 官方文档（深度思考 / GLM / Kimi / MiniMax / 混元 / DeepSeek）：
 * 默认档统一取「开启思考时的最低档」（大部分是 low，Hy4 只有 high/no_think 故取 high）：
 * - 混元 Hy4 / Hy4-flash：high、no_think，默认 high
 * - 混元 Hy3：low、high、no_think，默认 low
 * - DeepSeek-V4-Pro：none、low、high、max，默认 low
 * - DeepSeek V4 / V4.1 Flash：low、high、max，默认 low
 * - GLM-5.3 / 5.3-flash / 5.3-flashx / 5.4：low、high、max，默认 low
 * - GLM-5.2：none、minimal、low、medium、high、xhigh、max，默认 low
 * - Kimi K3 / K3.1-Pro：low、high、max，默认 low
 * - Kimi K2.8-Preview：low、high、max，默认 low
 * - MiniMax M4 / M4-Highspeed / M3.1-Flash / M3：low、medium、high、xhigh、max，默认 low
 * - Step 5 / Step 5 Preview：low、medium、high、xhigh、max，默认 low
 *
 * 未匹配的模型（如只支持 thinking.type 的 Kimi K2.7 Code / K2.6 / MiMo、以及图片/向量模型）
 * 不写配置，初始化后行为保持原样。
 */

export const REASONING_LEVELS_METADATA_KEY = 'reasoning_levels';

export type ReasoningLevelEntry = {
  tier: string;
  api_value: string;
  default: boolean;
};

export type ReasoningLevelsConfig = {
  enabled: boolean;
  levels: ReasoningLevelEntry[];
};

function makeConfig(tiers: string[], defaultTier: string): ReasoningLevelsConfig {
  return {
    enabled: true,
    levels: tiers.map((tier) => ({
      tier,
      api_value: tier,
      default: tier === defaultTier,
    })),
  };
}

type ModelRule = {
  match: (id: string) => boolean;
  config: ReasoningLevelsConfig;
};

const MODEL_RULES: ModelRule[] = [
  {
    match: (id) => id === 'glm-5.2' || id.startsWith('glm-5.2-') || id.startsWith('glm-5.2.'),
    config: makeConfig(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], 'low'),
  },
  {
    match: (id) => /^glm-5\.[34](?=$|[-.])/.test(id),
    config: makeConfig(['low', 'high', 'max'], 'low'),
  },
  {
    match: (id) => id === 'hy4' || id === 'hy4-flash' || id === 'hy4-preview',
    config: makeConfig(['no_think', 'high'], 'high'),
  },
  {
    match: (id) => id === 'hy3' || id.startsWith('hy3-') || id.startsWith('hy3.'),
    config: makeConfig(['no_think', 'low', 'high'], 'low'),
  },
  {
    match: (id) => id.includes('deepseek-v4-pro'),
    config: makeConfig(['none', 'low', 'high', 'max'], 'low'),
  },
  {
    match: (id) => id.includes('deepseek-v4') || id.includes('deepseek-flash'),
    config: makeConfig(['low', 'high', 'max'], 'low'),
  },
  {
    match: (id) => id === 'kimi-k2.8-preview' || id.startsWith('kimi-k2.8'),
    config: makeConfig(['low', 'high', 'max'], 'low'),
  },
  {
    match: (id) => id === 'kimi-k3' || id.startsWith('kimi-k3.') || id.startsWith('kimi-k3-'),
    config: makeConfig(['low', 'high', 'max'], 'low'),
  },
  {
    match: (id) =>
      id === 'minimax-m3' ||
      id.startsWith('minimax-m3.') ||
      id === 'minimax-m4' ||
      id.startsWith('minimax-m4-'),
    config: makeConfig(['low', 'medium', 'high', 'xhigh', 'max'], 'low'),
  },
  {
    match: (id) => id === 'step-5' || id === 'step-5-preview',
    config: makeConfig(['low', 'medium', 'high', 'xhigh', 'max'], 'low'),
  },
];

/** 按网关模型 id 取初始化预设的思考级别配置；未匹配返回 null。 */
export function resolveReasoningLevels(modelId: string): ReasoningLevelsConfig | null {
  const id = (modelId ?? '').trim();
  if (!id) return null;
  return MODEL_RULES.find((rule) => rule.match(id))?.config ?? null;
}

function parseMetadataObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ...(raw as Record<string, unknown>) };
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // 既有 metadata 非法时不保留其内容
    }
  }
  return {};
}

/** 新建模型时写入的 metadata JSON；无配置返回 null（调用方不应写 metadata 字段）。 */
export function buildReasoningLevelsMetadataJson(modelId: string): string | null {
  const config = resolveReasoningLevels(modelId);
  if (!config) return null;
  return JSON.stringify({ [REASONING_LEVELS_METADATA_KEY]: config });
}

/**
 * 把配置合并进已有 metadata，保留其它键；无配置返回 undefined。
 * 管理员在后台改过的其它 metadata 键不会被初始化覆盖。
 */
export function mergeReasoningLevelsMetadata(existing: unknown, modelId: string): string | undefined {
  const config = resolveReasoningLevels(modelId);
  if (!config) return undefined;
  const root = parseMetadataObject(existing);
  root[REASONING_LEVELS_METADATA_KEY] = config;
  return JSON.stringify(root);
}

/** 既有模型 metadata 是否已经带有 reasoning_levels 键（有则视为管理员已配置，不自动覆盖）。 */
export function metadataHasReasoningLevels(existing: unknown): boolean {
  const root = parseMetadataObject(existing);
  return Object.prototype.hasOwnProperty.call(root, REASONING_LEVELS_METADATA_KEY) &&
    root[REASONING_LEVELS_METADATA_KEY] != null;
}
