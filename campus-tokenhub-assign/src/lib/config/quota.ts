/**
 * 开户默认额度与默认限流的运行期配置。
 *
 * 与成员站（member）的差异：统一采买站没有门户模式概念，本文件不再承担模式开关；
 * 成员站对应文件里的模式部分已整体删除。
 */

import { getConfig, type AppConfig } from '@/lib/config';

export type DefaultBudget = { budgetMax: number; budgetPeriod: string };

/** 开户写入网关的默认额度（已合并运行期配置）。 */
export function readDefaultBudget(config: AppConfig = getConfig()): DefaultBudget {
  return {
    budgetMax: config.defaults.budgetMax,
    budgetPeriod: config.defaults.budgetPeriod,
  };
}

export type DefaultRateLimit = {
  rpm: number | null;
  tpm: number | null;
  /** 图片并发（网关 `rate_limit.imageConcurrency`）；null = 未配置，0 = 拒绝全部图片请求 */
  imageConcurrency: number | null;
  /** 语音并发（网关 `rate_limit.audioConcurrency`）；语义同上 */
  audioConcurrency: number | null;
};

/** 开户写入网关的默认限流（已合并运行期配置）。四维都可能为 null。 */
export function readDefaultRateLimit(config: AppConfig = getConfig()): DefaultRateLimit {
  return {
    rpm: config.defaults.rateLimitRpm,
    tpm: config.defaults.rateLimitTpm,
    // config 层已把 NULL 回落成默认 2，这里恒为数字；类型仍留 null 以便调用方构造「整维不写」
    imageConcurrency: config.defaults.rateLimitImageConcurrency,
    audioConcurrency: config.defaults.rateLimitAudioConcurrency,
  };
}

/** 网关 `users.rate_limit` 的 payload 形状：键名与网关五维限流一致（camelCase） */
export type GatewayRateLimitPayload = {
  rpm?: number;
  tpm?: number;
  imageConcurrency?: number;
  audioConcurrency?: number;
};

/**
 * 折成网关 `rate_limit` 的 payload：四维都未配置 → null（不发该字段）。
 * `0` 是有效值（拒绝全部），只有 null 才表示不限，所以这里不能用 `||`。
 *
 * 四维的组装只有这一处：开户（`users.ts`）与存量回填（`user-defaults.ts`）都走这里，
 * 避免两处各写一遍键名后漂移。
 */
export function toGatewayRateLimit(limit: DefaultRateLimit): GatewayRateLimitPayload | null {
  const out: GatewayRateLimitPayload = {};
  if (limit.rpm != null) out.rpm = limit.rpm;
  if (limit.tpm != null) out.tpm = limit.tpm;
  if (limit.imageConcurrency != null) out.imageConcurrency = limit.imageConcurrency;
  if (limit.audioConcurrency != null) out.audioConcurrency = limit.audioConcurrency;
  return Object.keys(out).length === 0 ? null : out;
}
