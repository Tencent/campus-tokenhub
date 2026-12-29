/** 初始化接口的入参校验：只校验形状，不判断 Key 真实有效性（交给上游探测）。 */

import { ApiError } from '@/lib/api/guard';
import type { GatewayClient } from '@/lib/gateway/client';
import { getGatewayClient } from '@/lib/gateway/client';
import { CURRENT_PRESET } from './preset';
import { providerByPresetId } from './providers';
import {
  hasTencentSpeechEndpoint,
  listProviders,
  tencentSpeechCapabilityForAdapter,
} from './gateway-state';
import { resolveExtraPrice, type ResolvedExtraPrice } from './pricing-catalog';
import {
  MODEL_CATALOG_VERSION,
  catalogUnsupportedReason,
  getCatalogEntry,
  ttsAdapterForModelId,
} from './model-catalog';
import type { ExtraModelInput, OnboardingPreset } from './types';

const MODEL_ID_PATTERN = /^[A-Za-z0-9._:/-]{1,160}$/;
/** 单个模型单价上限（元/百万 tokens、元/张或元/字符），挡掉误输入的天文数字 */
const MAX_PRICE = 1_000_000;

/** 价格上限校验覆盖 token 价、按张价与按字符价（字符价单位是元/字符，量级更小）。 */
export function assertExtraPriceWithinLimit(
  id: string,
  price: Pick<ResolvedExtraPrice, 'inputPrice' | 'outputPrice' | 'imagePrice' | 'characterPrice'>
): void {
  if (
    price.inputPrice > MAX_PRICE ||
    price.outputPrice > MAX_PRICE ||
    (price.imagePrice ?? 0) > MAX_PRICE ||
    (price.characterPrice ?? 0) > MAX_PRICE
  ) {
    throw new ApiError(400, `模型 ${id} 的价格超出合理范围`, 'invalid_extra_models');
  }
}

export function normalizeApiKey(raw: unknown): string {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (key.length < 8 || /\s/.test(key)) {
    throw new ApiError(400, '请填写完整的 API Key', 'invalid_api_key');
  }
  return key;
}

/**
 * 上游返回、清单未收录的模型。
 *
 * 价格优先取请求里的显式值，没填就直接用 `model-catalog.ts` 的腾讯云官方目录价；
 * 目录里没有、或计费方式网关表达不了（视频/3D/音乐/语音）时报 400 并说明原因，
 * 不再要求管理员手填价格。
 * 已收录的 id 与重复 id 直接忽略，不报错。
 *
 * 只接热门模型的供应商（阿里云 / 火山）没有静态目录：清单一律忽略，
 * 避免拿腾讯云目录价给同名模型错定价。
 */
export function normalizeExtraModels(
  raw: unknown,
  preset: OnboardingPreset = CURRENT_PRESET
): ExtraModelInput[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ApiError(400, 'extraModels 必须是数组', 'invalid_extra_models');
  if (providerByPresetId(preset.provider.id)?.catalogScope === 'none') return [];

  const presetIds = new Set(preset.models.map((model) => model.id));
  const seen = new Set<string>();
  const result: ExtraModelInput[] = [];

  for (const item of raw) {
    const record = (item ?? {}) as {
      id?: unknown;
      inputPrice?: unknown;
      outputPrice?: unknown;
      imagePrice?: unknown;
    };
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    if (!id || presetIds.has(id) || seen.has(id)) continue;
    if (!MODEL_ID_PATTERN.test(id)) {
      throw new ApiError(400, `模型 id 不合法：${id.slice(0, 40)}`, 'invalid_extra_models');
    }

    const typed = [record.inputPrice, record.outputPrice, record.imagePrice].map((value) => Number(value));
    if (typed.some((value) => Number.isFinite(value) && value < 0)) {
      throw new ApiError(400, `模型 ${id} 的价格不能为负数`, 'invalid_extra_models');
    }

    const price = resolveExtraPrice(id, record.inputPrice, record.outputPrice, record.imagePrice);
    if (!price) {
      const entry = getCatalogEntry(id);
      const reason = entry
        ? catalogUnsupportedReason(entry)
        : `不在腾讯云模型目录（${MODEL_CATALOG_VERSION}）中，暂不支持导入`;
      throw new ApiError(400, `模型 ${id}：${reason}`, 'invalid_extra_models');
    }
    assertExtraPriceWithinLimit(id, price);

    seen.add(id);
    result.push({
      id,
      inputPrice: price.inputPrice,
      outputPrice: price.outputPrice,
      ...(price.imagePrice === null ? {} : { imagePrice: price.imagePrice }),
      ...(price.cacheRead === null ? {} : { cacheRead: price.cacheRead }),
    });
  }
  return result;
}

export function normalizeModelIds(
  raw: unknown,
  extraIds: Set<string> = new Set(),
  preset: OnboardingPreset = CURRENT_PRESET
): string[] {
  if (!Array.isArray(raw)) {
    throw new ApiError(400, '请至少选择一个模型', 'invalid_models');
  }
  const known = new Set([...preset.models.map((model) => model.id), ...extraIds]);
  const ids = [...new Set(raw.map((item) => String(item ?? '').trim()).filter((id) => known.has(id)))];
  if (ids.length === 0) {
    throw new ApiError(400, '请至少选择一个模型', 'invalid_models');
  }
  return ids;
}

/**
 * 导入前的 TokenHub 语音端点校验（R2-13）。
 *
 * 网关只从 `providers.endpoints` 的 `tencent` 协议解析语音端点，不做路径猜测；
 * MiniMax 需要 `tencent.endpoints["audio.speech"]`，Tenlai 需要 `tencent.endpoints["audio.speech.tenlai"]`。
 * 缺对应模板时必须在这里阻断，不能让导入成功后再由每次调用抛运行期错误。
 * 只配了 `tencent.base` 同样阻断；网关里还没有该供应商时按 preset 即将创建的 endpoints 校验。
 * 没有 TTS 模型时不读网关。
 *
 * TTS 既可能来自预设清单的 modelIds，也可能来自清单外导入的 extraModels，
 * 调用方要把本次待导入的全部模型 id 一起传进来，避免预设 TTS 绕过端点校验。
 */
export async function assertTtsEndpointsConfigured(
  models: readonly (string | { id: string })[],
  providerId: string,
  client: GatewayClient = getGatewayClient(),
  preset: OnboardingPreset = CURRENT_PRESET
): Promise<void> {
  const ids = models.map((model) => (typeof model === 'string' ? model : model.id));
  const required = ids
    .map((id) => ({ id, capability: tencentSpeechCapabilityForAdapter(ttsAdapterForModelId(id)) }))
    .filter((item): item is { id: string; capability: string } => item.capability !== null);
  if (required.length === 0) return;

  const providers = await listProviders(client);
  const provider = providers.find((row) => row.id === providerId) ?? null;
  // 供应商尚不存在时按 preset 即将写入的端点校验，避免首次初始化被误阻断
  const endpoints = provider?.endpoints ?? preset.provider.endpoints;
  const missing = required.filter((item) => !hasTencentSpeechEndpoint(endpoints, item.capability));
  if (missing.length > 0) {
    const keys = [...new Set(missing.map((item) => item.capability))]
      .map((capability) => `tencent.endpoints["${capability}"]`)
      .join('、');
    throw new ApiError(
      400,
      `模型 ${missing.map((item) => item.id).join('、')} 需要 TokenHub 语音端点：请先在网关管理台为供应商 ${providerId} 配置 ${keys} 端点模板（不能只配 base），再回来导入`,
      'tts_endpoint_missing'
    );
  }
}
