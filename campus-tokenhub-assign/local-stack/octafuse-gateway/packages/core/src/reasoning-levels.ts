/**
 * campus-tokenhub: 模型「思考级别」配置。
 *
 * 配置存放在 models.metadata 的 `reasoning_levels` 键下，与元数据里其它键共存：
 * {
 *   "reasoning_levels": {
 *     "enabled": true,
 *     "levels": [
 *       { "tier": "off",    "api_value": "",      "default": false },
 *       { "tier": "low",    "api_value": "low",   "default": false },
 *       { "tier": "medium", "api_value": "medium","default": false },
 *       { "tier": "high",   "api_value": "high",  "default": true  },
 *       { "tier": "xhigh",  "api_value": "xhigh", "default": false }
 *     ]
 *   }
 * }
 *
 * tier           = 客户端请求体里 reasoning_effort 的标准值（档位）
 * api_value      = 实际写入上游请求体 reasoning_effort 的值；空字符串表示移除该字段
 * default        = 客户端未传或档位匹配不到时使用的兜底档位
 *
 * 映射规则（仅当 enabled=true 时生效）：
 *   1. 请求 reasoning_effort 命中某档位 -> 用该档位 api_value 替换
 *   2. 未命中（含未传）-> 用标记为 default 的档位 api_value
 *   3. 未命中且没有 default 档位 -> 不改请求体
 *   4. 命中档位的 api_value 为空 -> 从请求体删除 reasoning_effort 字段
 */

export const REASONING_LEVELS_METADATA_KEY = 'reasoning_levels';
export const REASONING_EFFORT_FIELD = 'reasoning_effort';

export const REASONING_LEVEL_TIERS = [
	'off',
	'none',
	'no_think',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
	'max',
] as const;
export type ReasoningLevelTier = (typeof REASONING_LEVEL_TIERS)[number];

export interface ReasoningLevelEntry {
	tier: string;
	api_value: string;
	default: boolean;
}

export interface ReasoningLevelsConfig {
	enabled: boolean;
	levels: ReasoningLevelEntry[];
}

export function defaultReasoningLevelsConfig(): ReasoningLevelsConfig {
	return {
		enabled: true,
		levels: [
			{ tier: 'off', api_value: '', default: false },
			{ tier: 'none', api_value: 'none', default: false },
			{ tier: 'no_think', api_value: 'no_think', default: false },
			{ tier: 'minimal', api_value: 'minimal', default: false },
			{ tier: 'low', api_value: 'low', default: true },
			{ tier: 'medium', api_value: 'medium', default: false },
			{ tier: 'high', api_value: 'high', default: false },
			{ tier: 'xhigh', api_value: 'xhigh', default: false },
			{ tier: 'max', api_value: 'max', default: false },
		],
	};
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从模型 metadata JSON 中解析思考级别配置；无效/未配置时返回 null。 */
export function parseReasoningLevels(
  metadata: string | null | undefined
): ReasoningLevelsConfig | null {
  if (!metadata || metadata.trim() === '') return null;
  let root: unknown;
  try {
    root = JSON.parse(metadata);
  } catch {
    return null;
  }
  if (!isPlainRecord(root)) return null;
  const raw = root[REASONING_LEVELS_METADATA_KEY];
  if (!isPlainRecord(raw)) return null;

  const levels: ReasoningLevelEntry[] = [];
  if (Array.isArray(raw.levels)) {
    for (const item of raw.levels) {
      if (!isPlainRecord(item)) continue;
      const tier = typeof item.tier === 'string' ? item.tier.trim() : '';
      if (!tier) continue;
      const apiValue = typeof item.api_value === 'string' ? item.api_value : '';
      levels.push({ tier, api_value: apiValue, default: item.default === true });
    }
  }
  if (levels.length === 0) return null;
  return { enabled: raw.enabled === true, levels };
}

/**
 * 把思考级别配置写回 metadata JSON，保留其它键。
 * config 为 null 时删除 reasoning_levels 键；返回 null 表示 metadata 最终为空。
 */
export function serializeReasoningLevels(
  metadata: string | null | undefined,
  config: ReasoningLevelsConfig | null
): string | null {
  let root: Record<string, unknown> = {};
  if (metadata && metadata.trim() !== '') {
    try {
      const parsed = JSON.parse(metadata);
      if (isPlainRecord(parsed)) root = { ...parsed };
    } catch {
      // 元数据本身非法时交由上层 parseMetadataForSave 报错，这里不保留其它键
    }
  }

  if (config === null) {
    delete root[REASONING_LEVELS_METADATA_KEY];
  } else {
    root[REASONING_LEVELS_METADATA_KEY] = {
      enabled: config.enabled === true,
      levels: config.levels
        .map((entry) => ({
          tier: String(entry.tier ?? '').trim(),
          api_value: String(entry.api_value ?? ''),
          default: entry.default === true,
        }))
        .filter((entry) => entry.tier.length > 0),
    };
  }

  if (Object.keys(root).length === 0) return null;
  return JSON.stringify(root, null, 2);
}

export type ReasoningEffortResolution =
  | { mode: 'set'; value: string }
  | { mode: 'delete' }
  | { mode: 'none' };

/** 计算某次请求的 reasoning_effort 应如何改写。 */
export function resolveReasoningEffort(
  config: ReasoningLevelsConfig | null | undefined,
  requested: unknown
): ReasoningEffortResolution {
  if (!config || config.enabled !== true) return { mode: 'none' };
  const levels = config.levels ?? [];
  if (levels.length === 0) return { mode: 'none' };

  const key = typeof requested === 'string' ? requested.trim() : '';
  let matched = key ? levels.find((entry) => entry.tier === key) : undefined;
  if (!matched) matched = levels.find((entry) => entry.default === true);
  if (!matched) return { mode: 'none' };

  const value = (matched.api_value ?? '').trim();
  return value === '' ? { mode: 'delete' } : { mode: 'set', value };
}

/** 就地改写请求体（仅 openai chat/responses 文本类请求调用）。 */
export function applyReasoningEffortToBody(
  body: Record<string, unknown>,
  config: ReasoningLevelsConfig | null | undefined
): void {
  const resolution = resolveReasoningEffort(config, body[REASONING_EFFORT_FIELD]);
  if (resolution.mode === 'delete') {
    delete body[REASONING_EFFORT_FIELD];
  } else if (resolution.mode === 'set') {
    body[REASONING_EFFORT_FIELD] = resolution.value;
  }
}
