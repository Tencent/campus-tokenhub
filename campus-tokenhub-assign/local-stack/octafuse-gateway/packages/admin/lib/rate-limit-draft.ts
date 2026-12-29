/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-24.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 限流表单草稿 → `rate_limit` payload（Key 编辑与用户概览共用）。
 *
 * 五维都是字符串输入：空串 = 该维不限。五维都空 → `null`（整层不限）；
 * 只填一维 → 只带该键，避免把没填的维度写成 0（`0` 是「全部拒绝」，语义完全不同）。
 *
 * `imageConcurrency` / `audioConcurrency` 与 `maxConcurrency` 互不叠加：显式填写（含 `0`）后
 * 图片 / 语音只受该维约束；未填但 `maxConcurrency` 已填时，网关按 `maxConcurrency` 回落
 * （表单因此需要把「回落」与「不限」区分展示，见 `concurrencyFallbackHintKey`）。
 */
export type RateLimitDraft = {
  rateLimitRpm: string;
  rateLimitTpm?: string;
  rateLimitMaxConcurrency?: string;
  rateLimitImageConcurrency?: string;
  rateLimitAudioConcurrency?: string;
};

export type RateLimitPayload = {
  rpm?: number;
  tpm?: number;
  maxConcurrency?: number;
  imageConcurrency?: number;
  audioConcurrency?: number;
};

type RateLimitDimension = keyof RateLimitPayload;

function parseField(raw: string | undefined, key: RateLimitDimension): number | null {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) throw new Error(key);
  return n;
}

export function parseRateLimitDraft(draft: RateLimitDraft): RateLimitPayload | null {
  const rpm = parseField(draft.rateLimitRpm, 'rpm');
  const tpm = parseField(draft.rateLimitTpm, 'tpm');
  const maxConcurrency = parseField(draft.rateLimitMaxConcurrency, 'maxConcurrency');
  const imageConcurrency = parseField(draft.rateLimitImageConcurrency, 'imageConcurrency');
  const audioConcurrency = parseField(draft.rateLimitAudioConcurrency, 'audioConcurrency');
  if (
    rpm == null &&
    tpm == null &&
    maxConcurrency == null &&
    imageConcurrency == null &&
    audioConcurrency == null
  )
    return null;
  // 键序与网关序列化保持一致：rpm → tpm → maxConcurrency → imageConcurrency → audioConcurrency。
  const out: RateLimitPayload = {};
  if (rpm != null) out.rpm = rpm;
  if (tpm != null) out.tpm = tpm;
  if (maxConcurrency != null) out.maxConcurrency = maxConcurrency;
  if (imageConcurrency != null) out.imageConcurrency = imageConcurrency;
  if (audioConcurrency != null) out.audioConcurrency = audioConcurrency;
  return out;
}

/**
 * 新维度未填但 `maxConcurrency` 已填 → 该维按 `maxConcurrency` 回落（网关侧行为）。
 * 返回需要展示回落提示的维度，供表单区分「回落」与「不限」。
 */
export function concurrencyFallbackDimensions(draft: RateLimitDraft): RateLimitDimension[] {
  if ((draft.rateLimitMaxConcurrency ?? '').trim() === '') return [];
  const dimensions: RateLimitDimension[] = [];
  if ((draft.rateLimitImageConcurrency ?? '').trim() === '') dimensions.push('imageConcurrency');
  if ((draft.rateLimitAudioConcurrency ?? '').trim() === '') dimensions.push('audioConcurrency');
  return dimensions;
}
