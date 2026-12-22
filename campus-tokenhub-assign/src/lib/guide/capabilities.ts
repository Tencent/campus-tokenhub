/**
 * 「能力接口」层的分组：把网关目录里的模型按「能用哪个接口调用」归到四组。
 *
 * **分类口径与模型广场完全一致**——都走 `lib/gateway/catalog-category.ts` 的
 * `resolveCatalogCategory()`，按 `output_modalities` / `input_modalities` 判定主分类。
 * 两个页面同源同口径，模型广场里能看到的生图 / 向量 / 语音模型，能力接口层必然也在。
 *
 * 曾经按 `inbound[].operation`（`images.generations` / `embeddings` / …）匹配，
 * 实测发现**网关公开目录从不给非对话模型下发这些 operation**——目录里 10 个模型
 * 的 `inbound[].operation` 全是 `chat`，连 `seedream-image-v5.0-flash`、
 * `kinfra-text-embedding-4b` 也不例外。按 operation 匹配等于永远命中不到，
 * 能力层会一直显示「暂无可用类模型」。
 */

import { getCatalog } from '@/lib/gateway/catalog';
import { resolveCatalogCategory, type CatalogCategoryKey } from '@/lib/gateway/catalog-category';
import { filterModelsByVisible, type VisibleModelFilter } from '@/lib/portal/visible-models';
import type { CatalogModel } from '@/lib/gateway/types';

export type CapabilityGroupKey = 'image' | 'embedding' | 'tts' | 'asr';

export type CapabilityGroupMeta = {
  key: CapabilityGroupKey;
  /** 卡片标题 */
  label: string;
  /** 一句话说明，卡片副标题 */
  hint: string;
  /** 该能力对应的网关路径 */
  path: string;
  /** 请求体形态：语音识别是 multipart，其余是 JSON */
  bodyKind: 'json' | 'multipart';
  /** 必填与关键可选参数，展示在卡片里 */
  params: string;
};

/** 展示顺序即卡片顺序；空组由调用方隐藏。 */
export const CAPABILITY_GROUPS: readonly CapabilityGroupMeta[] = [
  {
    key: 'image',
    label: '文生图',
    hint: '根据提示词生成图片，按张计价。',
    path: '/v1/images/generations',
    bodyKind: 'json',
    params:
      '必填 model、prompt；seedream 族用 size，kling 族用 aspect_ratio + resolution + negative_prompt',
  },
  {
    key: 'embedding',
    label: '向量嵌入',
    hint: '把文本转成向量，用于检索与知识库。',
    path: '/v1/embeddings',
    bodyKind: 'json',
    params: '必填 model、input；input 支持字符串或字符串数组',
  },
  {
    key: 'tts',
    label: '语音合成',
    hint: '文字转语音，返回音频二进制。',
    path: '/v1/audio/speech',
    bodyKind: 'json',
    params:
      '必填 model、input、voice；input ≤ 4096 字符，response_format 可选 mp3/opus/aac/flac/wav/pcm，speed 范围 0.25–4',
  },
  {
    key: 'asr',
    label: '语音识别',
    hint: '语音转文字，上传音频文件。',
    path: '/v1/audio/transcriptions',
    bodyKind: 'multipart',
    params: '必填 model、file；使用 multipart/form-data 表单，不是 JSON body',
  },
];

/**
 * 模型广场的主分类 → 能力组。
 *
 * - `image` / `embedding` / `tts` / `asr` 直接对应四组
 * - `chat` / `code` / `multimodal` 是对话类，归「代码接入」层覆盖，不进能力组
 * - `video` 不映射：网关当前没有 `/v1/videos` 路由（`app.ts` 只挂了
 *   chat / responses / embeddings / images / audio），写了也没法调用
 *
 * `resolveCatalogCategory` 对媒体类输出是互斥的（output 含 embedding 就直接返回
 * `['embedding']`），所以一个模型最多进一个能力组，不存在重复计数。
 */
const CATEGORY_TO_GROUP: Partial<Record<CatalogCategoryKey, CapabilityGroupKey>> = {
  image: 'image',
  embedding: 'embedding',
  tts: 'tts',
  asr: 'asr',
};

export type CapabilityModel = {
  id: string;
  name: string;
};

export type CapabilityGroup = CapabilityGroupMeta & {
  models: CapabilityModel[];
};

/** 取模型的主分类对应的能力组；对话类与视频类返回 null。 */
function groupOf(model: CatalogModel): CapabilityGroupKey | null {
  return CATEGORY_TO_GROUP[resolveCatalogCategory(model)] ?? null;
}

/**
 * 把目录模型归到能力组，**只返回非空组**。
 *
 * 空组不返回是有意的：页面上出现一张「文生图 · 暂无模型」的卡片，
 * 用户会以为是权限问题去找管理员。没有可用模型就整张卡不渲染。
 */
export function groupByCapability(models: readonly CatalogModel[]): CapabilityGroup[] {
  const buckets = new Map<CapabilityGroupKey, CapabilityModel[]>(
    CAPABILITY_GROUPS.map((meta) => [meta.key, []])
  );

  for (const model of models) {
    if (!model || typeof model.id !== 'string' || !model.id) continue;
    const key = groupOf(model);
    if (!key) continue;
    buckets.get(key)?.push({ id: model.id, name: model.display_name?.trim() || model.id });
  }

  return CAPABILITY_GROUPS.flatMap((meta) => {
    const list = buckets.get(meta.key) ?? [];
    if (list.length === 0) return [];
    // 同组内按 ID 排序，保证服务端渲染与客户端 hydration 顺序一致
    list.sort((a, b) => a.id.localeCompare(b.id));
    return [{ ...meta, models: list }];
  });
}

/**
 * 页面用：读网关目录并分组。
 *
 * 读不到时**返空数组**而不是抛错——`/guide` 的三层里只有能力层依赖目录，
 * 若让目录故障拖垮整页，代码接入与 AI 工具接入也跟着不可用。返空后
 * 能力层显示「暂无类模型」，另两层照常。与 `loadChatModels()` 的
 * `.catch(() => [])` 是同一模式。
 *
 * 降级必须打日志：静默吞错会让「目录里明明有生图模型但页面空白」这种问题
 * 只能靠翻源码定位（本次就这么踩过）。页面照常渲染，原因留在服务端日志里。
 */
export async function loadCapabilityGroups(
  visibleModels: VisibleModelFilter = null
): Promise<CapabilityGroup[]> {
  try {
    const snapshot = await getCatalog();
    const models = filterModelsByVisible(snapshot.models, visibleModels);
    const groups = groupByCapability(models);
    console.info(
      `[guide] 能力分组：目录 ${models.length} 个模型 → ${groups.length} 组` +
        (snapshot.stale ? '（目录来自缓存，可能不是最新）' : '')
    );
    return groups;
  } catch (error) {
    console.error('[guide] 读取模型目录失败，能力接口层降级为空', error);
    return [];
  }
}
