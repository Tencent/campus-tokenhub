/**
 * 阿里云百炼（Model Studio）热门模型清单。
 *
 * 数据来源（官方文档，2026-12-15 核对）：
 * - 文本生成与视觉理解：https://help.aliyun.com/zh/model-studio/text-generation-model
 * - 模型调用价格：https://help.aliyun.com/zh/model-studio/model-pricing
 * - 向量模型：https://help.aliyun.com/zh/model-studio/embedding-rerank-model
 *
 * 取舍规则：同一厂商同类型只保留最新一代（旗舰保留「常规 + Flash」两档）。
 * 只收录当前主推的旗舰 / 均衡文本模型与文本向量模型。
 * **不含图像生成**：百炼文生图走 DashScope 原生
 * `/api/v1/services/aigc/multimodal-generation/generation`，与网关的 OpenAI
 * `images.generations` 协议不兼容，硬接会在运行时失败。
 */

import type { OnboardingPreset } from '../types';
import { applySharedRouting, SHARED_ROUTE_WEIGHTS } from '../shared-routing';
import { chatModel, embeddingModel } from './build';

export const ALIYUN_PRESET_VERSION = 'aliyun-2026-12-15';

/**
 * 百炼 DeepSeek 峰谷时段：忙时北京时间 08:00–22:00，闲时 22:00–次日 08:00（按响应结束时刻判定）。
 * 与其他两家「DeepSeek 原厂工作日高峰」口径不同，路由与模型两侧都用这组窗口。
 */
const ALIYUN_DEEPSEEK_SCHEDULE = [
  { start: '00:00', end: '08:00', factor: 0.5, days: [1, 2, 3, 4, 5, 6, 7] },
  { start: '22:00', end: '24:00', factor: 0.5, days: [1, 2, 3, 4, 5, 6, 7] },
];

const ALIYUN_PRESET_BASE: OnboardingPreset = {
  version: ALIYUN_PRESET_VERSION,
  generatedAt: '2026-12-15T00:00:00.000Z',
  provider: {
    id: 'aliyun-bailian',
    name: '阿里云百炼',
    kind: '__custom__',
    // 北京地域的 OpenAI 兼容入口；旧域名 dashscope.aliyuncs.com 仍然可用
    endpoints: { openai: { base: 'https://dashscope.aliyuncs.com/compatible-mode/v1' } },
  },
  systemConfig: {
    BILLING_CURRENCY: 'CNY',
    BUSINESS_TIMEZONE: 'Asia/Shanghai',
    ROUTE_STRATEGY: 'weighted_random',
  },
  models: [
    // 千问：旗舰保留常规 + Flash 两档；旧的 Max / Plus / Flash 代次去掉
    chatModel({
      id: 'qwen4-max',
      name: 'Qwen4-Max',
      vendor: 'aliyun',
      contextWindow: 1_000_000,
      // 官方：最大输出 131,072（非思考）/ 262,144（思考+输出）
      maxTokens: 131_072,
      inputModalities: ['text', 'image', 'video'],
      tiers: [{ upto: null, input: 10, output: 30 }],
    }),
    chatModel({
      id: 'qwen3.8-flash',
      name: 'Qwen3.8-Flash',
      vendor: 'aliyun',
      contextWindow: 1_000_000,
      maxTokens: 128_000,
      inputModalities: ['text', 'image', 'video'],
      tiers: [{ upto: null, input: 0.8, output: 2.7, cacheRead: 0.1 }],
    }),
    // 以下为与腾讯云 / 火山同款模型，共用同一个网关模型 id（见 shared-routing.ts）
    chatModel({
      id: 'deepseek/deepseek-flash',
      providerModelName: 'deepseek-v4.1-flash-1214',
      name: 'DeepSeek-V4.1-Flash-1214 原厂直供',
      vendor: 'deepseek',
      contextWindow: 1_024_000,
      maxTokens: 384_000,
      inputModalities: ['text', 'image'],
      tiers: [{ upto: null, label: '忙时', input: 2, output: 8, cacheRead: 0.04 }],
      schedule: ALIYUN_DEEPSEEK_SCHEDULE,
    }),
    chatModel({
      id: 'glm-5.4',
      name: 'GLM-5.4',
      vendor: 'zhipu',
      contextWindow: 1_024_000,
      maxTokens: 128_000,
      inputModalities: ['text', 'image', 'video'],
      tiers: [{ upto: null, input: 8, output: 28, cacheRead: 2 }],
    }),
    chatModel({
      id: 'kimi-k3.1-pro',
      name: 'Kimi K3.1 Pro',
      vendor: 'moonshot',
      contextWindow: 1_024_000,
      maxTokens: 1_024_000,
      inputModalities: ['text', 'image', 'video'],
      tiers: [{ upto: null, input: 13, output: 68, cacheRead: 1.3 }],
    }),
    // MiniMax：旗舰常规 + Flash 两档
    chatModel({
      id: 'minimax-m4',
      providerModelName: 'MiniMax/MiniMax-M4',
      name: 'MiniMax-M4',
      vendor: 'minimax',
      contextWindow: 1_024_000,
      maxTokens: 256_000,
      inputModalities: ['text', 'image'],
      tiers: [{ upto: null, input: 5, output: 20, cacheRead: 0.3 }],
    }),
    chatModel({
      id: 'minimax-m3.1-flash',
      providerModelName: 'MiniMax/MiniMax-M3.1-Flash',
      name: 'MiniMax-M3.1-Flash',
      vendor: 'minimax',
      contextWindow: 1_024_000,
      maxTokens: 512_000,
      inputModalities: ['text', 'image', 'video'],
      tiers: [{ upto: null, input: 1, output: 4, cacheRead: 0.1 }],
    }),
    // 阶跃：最新 Step 5（百炼侧实际模型 id 带 stepfun/ 前缀）
    chatModel({
      id: 'step-5',
      providerModelName: 'stepfun/step-5',
      name: 'Step 5',
      vendor: 'stepfun',
      contextWindow: 1_024_000,
      maxTokens: 64_000,
      inputModalities: ['text', 'image', 'video'],
      tiers: [{ upto: null, input: 7, output: 20, cacheRead: 0.7 }],
    }),
    // 小米：百炼只上架了 Pro UltraSpeed
    chatModel({
      id: 'mimo-v2.6-pro',
      providerModelName: 'xiaomi/mimo-v2.6-pro-ultraspeed',
      name: 'MiMo-V2.6-Pro',
      vendor: 'xiaomi',
      contextWindow: 1_024_000,
      maxTokens: 128_000,
      inputModalities: ['text', 'image', 'audio', 'video'],
      tiers: [{ upto: null, input: 30, output: 60 }],
    }),
    embeddingModel({
      id: 'qwen3.7-text-embedding',
      name: 'Qwen3.7-Text-Embedding',
      vendor: 'aliyun',
      contextWindow: 131_072,
      price: 0.5,
    }),
  ],
};

export const ALIYUN_PRESET = applySharedRouting(ALIYUN_PRESET_BASE, SHARED_ROUTE_WEIGHTS.aliyun);

/** 默认勾选：千问旗舰常规 + Flash、第三方各家主力旗舰与文本向量。 */
export const ALIYUN_FEATURED_IDS: string[] = [
  'qwen4-max',
  'qwen3.8-flash',
  'deepseek/deepseek-flash',
  'glm-5.4',
  'kimi-k3.1-pro',
  'minimax-m4',
  'qwen3.7-text-embedding',
];

/** 学校创建 / 复制百炼 API Key 的控制台地址。 */
export const ALIYUN_API_KEY_URL = 'https://bailian.console.aliyun.com/?apiKey=1&tab=app#/api-key';
