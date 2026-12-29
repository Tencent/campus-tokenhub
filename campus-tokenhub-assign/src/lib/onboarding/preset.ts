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
 * 默认勾选的主流模型：每个厂商保留「最新常规款 + 最新 Flash / 轻量款」两档。
 *
 * 取舍原则：同一厂商同类型只留最新一代；有 Flash / 轻量档的厂商两档都默认勾选
 * （混元、智谱、MiniMax、MiMo、Seedream），没有 Flash 档的厂商只勾最新旗舰
 * （DeepSeek、Kimi、Step 5），另保留文本向量主力与语音合成（模型集市「语音合成」分类）。
 *
 * 语音合成默认 3 款：MiniMax Speech 2.8 系列（AA Speech Arena 2026-12 快照在腾讯云可用
 * 模型里效果最好：2.8 HD Elo 1174 > 2.8 Turbo Elo 1153），加腾讯天籁最新的
 * `tenlai-tts-v1.0`（无第三方盲听成绩，作为腾讯自有中文语音保留默认）。
 * 2.6 Turbo 与更早的 02 系列保留在清单里可选但不默认勾选。
 */
export const FEATURED_MODEL_IDS: string[] = [
  'hy4',
  'hy4-flash',
  'glm-5.4',
  'glm-5.3-flash',
  'deepseek-v4.1-flash-1214',
  'kimi-k3.1-pro',
  'minimax-m4',
  'minimax-m3.1-flash',
  'mimo-v2.6-pro',
  'mimo-v2.6-flash',
  'step-5',
  'seedream-image-v5.0-pro',
  'seedream-image-v5.0-flash',
  'kinfra-text-embedding-4b',
  'minimax-speech-2.8-hd',
  'minimax-speech-2.8-turbo',
  'tenlai-tts-v1.0',
];

/** 默认勾选：只保留清单里存在的 featured 模型。 */
export function defaultSelectedModelIds(): string[] {
  const available = new Set(CURRENT_PRESET.models.map((model) => model.id));
  return FEATURED_MODEL_IDS.filter((id) => available.has(id));
}
