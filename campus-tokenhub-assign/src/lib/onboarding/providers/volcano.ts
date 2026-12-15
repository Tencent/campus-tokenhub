/**
 * 火山方舟（Volcengine Ark）热门模型清单。
 *
 * 数据来源（官方文档，2026-12-15 核对）：
 * - 模型列表：https://www.volcengine.com/docs/82379/1330310
 * - 模型价格：https://docs.volcengine.com/docs/82379/1544106
 * - 图片生成：https://www.volcengine.com/docs/ark/seedream-5-0-pro
 * - 向量模型：https://www.volcengine.com/docs/ark/embedding
 *
 * 取舍规则：同一厂商同类型只保留最新一代（旗舰保留「常规 + Flash」两档）。
 * 只收录主推的豆包 Seed 系列 + 方舟托管的第三方热门模型 + Seedream 图像。
 * 视频（Seedance）按秒计费，网关没有对应 operation，暂不收录。
 * 向量（doubao-embedding-vision）只提供 `/embeddings/multimodal`，请求/响应都不是 OpenAI
 * `/embeddings` 形状，网关无法直连，也暂不收录。
 */

import type { OnboardingPreset } from '../types';
import { DEEPSEEK_PEAK_SCHEDULE } from '../model-catalog';
import { applySharedRouting, SHARED_ROUTE_WEIGHTS } from '../shared-routing';
import { chatModel, imageModel } from './build';

export const VOLCANO_PRESET_VERSION = 'volcano-2026-12-15';

const VOLCANO_PRESET_BASE: OnboardingPreset = {
  version: VOLCANO_PRESET_VERSION,
  generatedAt: '2026-12-15T00:00:00.000Z',
  provider: {
    id: 'volcano-ark',
    name: '火山方舟',
    kind: '__custom__',
    // 方舟的 OpenAI 兼容入口（北京地域）；其它地域把 cn-beijing 换掉即可
    endpoints: { openai: { base: 'https://ark.cn-beijing.volces.com/api/v3' } },
  },
  systemConfig: {
    BILLING_CURRENCY: 'CNY',
    BUSINESS_TIMEZONE: 'Asia/Shanghai',
    ROUTE_STRATEGY: 'weighted_random',
  },
  models: [
    // 豆包：旗舰保留常规 Pro + Lite（轻量档），旧的 2.0 / Turbo 代次去掉
    chatModel({
      id: 'doubao-seed-2-1-pro-260915',
      name: 'Doubao-Seed-2.1-Pro',
      vendor: 'bytedance',
      contextWindow: 1_024_000,
      maxTokens: 256_000,
      inputModalities: ['text', 'image', 'video'],
      tiers: [{ upto: null, input: 6, output: 30, cacheRead: 1.2 }],
    }),
    chatModel({
      id: 'doubao-seed-2-1-lite-260915',
      name: 'Doubao-Seed-2.1-Lite',
      vendor: 'bytedance',
      contextWindow: 1_024_000,
      maxTokens: 256_000,
      inputModalities: ['text', 'image', 'video', 'audio'],
      tiers: [{ upto: null, input: 0.8, output: 2.7, cacheRead: 0.16 }],
    }),
    chatModel({
      id: 'doubao-seed-evolving',
      name: 'Doubao-Seed-Evolving',
      vendor: 'bytedance',
      contextWindow: 1_024_000,
      maxTokens: 256_000,
      inputModalities: ['text', 'image', 'video'],
      tiers: [{ upto: null, input: 6, output: 30, cacheRead: 1.2 }],
    }),
    // 以下模型与腾讯云 / 阿里云同款，共用同一个网关模型 id（见 shared-routing.ts）
    chatModel({
      id: 'deepseek/deepseek-flash',
      providerModelName: 'deepseek-v4-1-flash-261017',
      name: 'DeepSeek-V4.1-Flash-1017',
      vendor: 'deepseek',
      contextWindow: 1_024_000,
      maxTokens: 384_000,
      inputModalities: ['text', 'image', 'video'],
      // 方舟分高峰 / 空闲计价；这里保守按高峰价落单档，避免低谷价把成本算少
      tiers: [{ upto: null, label: '高峰时段', input: 2, output: 8, cacheRead: 0.04 }],
      schedule: DEEPSEEK_PEAK_SCHEDULE,
    }),
    chatModel({
      id: 'glm-5.4',
      providerModelName: 'glm-5-4-261123',
      name: 'GLM-5.4',
      vendor: 'zhipu',
      contextWindow: 1_024_000,
      maxTokens: 128_000,
      inputModalities: ['text', 'image', 'video'],
      tiers: [{ upto: null, input: 8, output: 28, cacheRead: 2 }],
    }),
    chatModel({
      id: 'glm-5.3-flash',
      providerModelName: 'glm-5-3-flash-260828',
      name: 'GLM-5.3 Flash',
      vendor: 'zhipu',
      contextWindow: 1_024_000,
      maxTokens: 128_000,
      inputModalities: ['text', 'image'],
      tiers: [{ upto: null, input: 0.8, output: 2.8, cacheRead: 0.23 }],
    }),
    chatModel({
      id: 'kimi-k3.1-pro',
      providerModelName: 'kimi-k3-1-pro-261024',
      name: 'Kimi K3.1 Pro',
      vendor: 'moonshot',
      contextWindow: 1_024_000,
      maxTokens: 1_024_000,
      inputModalities: ['text', 'image'],
      tiers: [{ upto: null, input: 13, output: 68, cacheRead: 1.3 }],
    }),
    // Seedream 最新 5.5（旧的 5.0 / 4.0 代次去掉）；输出图 0.13 元/张起
    imageModel({
      id: 'doubao-seedream-5-5-261028',
      name: 'Doubao-Seedream-5.5',
      vendor: 'bytedance',
      price: 0.13,
    }),
  ],
};

export const VOLCANO_PRESET = applySharedRouting(VOLCANO_PRESET_BASE, SHARED_ROUTE_WEIGHTS.volcano);

/** 默认勾选：豆包旗舰常规 + Lite、Evolving、各第三方主力旗舰与 Seedream 5.5。 */
export const VOLCANO_FEATURED_IDS: string[] = [
  'doubao-seed-evolving',
  'doubao-seed-2-1-pro-260915',
  'doubao-seed-2-1-lite-260915',
  'deepseek/deepseek-flash',
  'glm-5.4',
  'kimi-k3.1-pro',
  'doubao-seedream-5-5-261028',
];

/** 学校创建 / 复制方舟 API Key 的控制台地址。 */
export const VOLCANO_API_KEY_URL = 'https://console.volcengine.com/ark/region:cn-beijing/apiKey';
