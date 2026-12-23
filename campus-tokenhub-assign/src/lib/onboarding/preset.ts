/**
 * 当前生效的推荐模型清单。
 *
 * 数据来自 `scripts/export-tokenhub-preset.mjs`（从已对齐的网关导出），
 * 放在 `presets/` 下按日期版本化。升级清单时：导出新文件 → 在这里改一行 import。
 * **不要把密钥写进 preset**，这里只有地址、模型元数据和价格。
 */

import raw from './presets/tokenhub-2026-12-23.json';
import { applySharedRouting, SHARED_ROUTE_WEIGHTS } from './shared-routing';
import type { OnboardingPreset, OnboardingPresetModel } from './types';

export const CURRENT_PRESET = applySharedRouting(
  raw as unknown as OnboardingPreset,
  SHARED_ROUTE_WEIGHTS.tencent
);

export const PRESET_VERSION = CURRENT_PRESET.version;

/** 学校创建/复制 TokenHub Key 的控制台地址（需用学校自己的腾讯云账号登录）。 */
export const TOKENHUB_API_KEY_URL = 'https://console.cloud.tencent.com/tokenhub/apikey';

export function getPresetModel(id: string): OnboardingPresetModel | null {
  return CURRENT_PRESET.models.find((model) => model.id === id) ?? null;
}

/** 只保留 preset 里存在的 id，并保持 preset 的顺序。 */
export function selectPresetModels(ids: string[]): OnboardingPresetModel[] {
  const wanted = new Set(ids);
  return CURRENT_PRESET.models.filter((model) => wanted.has(model.id));
}

/**
 * 默认勾选的主流模型：每个家族只留最新的一代，避免一上来把 15 个模型全选。
 *
 * 取舍原则：同一厂商同类型只留最新一代（各家旗舰保留「常规 + Flash」两档），
 * 默认只勾常规旗舰与图像/向量主力，Flash 档仍可手动勾选。
 */
export const FEATURED_MODEL_IDS: string[] = [
  'hy4',
  'deepseek-v4.1-flash-1214',
  'glm-5.4',
  'kimi-k3.1-pro',
  'minimax-m4',
  'seedream-image-v5.0-flash',
  'kinfra-text-embedding-4b',
];

/** 默认勾选：只保留清单里存在的 featured 模型。 */
export function defaultSelectedModelIds(): string[] {
  const available = new Set(CURRENT_PRESET.models.map((model) => model.id));
  return FEATURED_MODEL_IDS.filter((id) => available.has(id));
}
