/**
 * 模型集市的分类，对齐设计稿的 9 个标签。
 *
 * **两个地方复用了这里的判定，改动必须三处一起回归**：
 * 1. 模型集市卡片分类（本模块 `resolveCatalogCategories`）
 * 2. 接入指南的「能力接口」层（`lib/guide/capabilities.ts` 用 `resolveCatalogCategory` 映射成四张接口卡片）
 * 3. 模型详情页（`resolveModelOperation` 决定展示哪个 operation 与调用示例）
 *
 * 共用同一个判定是为了避免「模型集市里看到的生图模型，在接入指南里找不到」
 * 或「详情页把生图模型显示成对话」这类口径漂移。
 *
 * 与早期「只按输出模态分 3 类」的区别：
 * - **大语言模型**是输出文字的模型全集；
 * - **代码** / **多模态理解** / **语音识别** 是它的子集，会与「大语言模型」重复计数，
 *   设计稿上的分类计数也确实是重叠的（各类相加大于总数）；
 * - 空分类由页面隐藏，所以模型池里没有的类别不会出现死标签。
 *
 * 判定口径：
 * - 输出含 `embedding` → 向量嵌入（互斥，直接返回）
 * - 输出含 `image` → 文生图；`video` → 文生视频；`audio` → 语音合成（互斥）
 * - 输出文字：一律算大语言模型；其中输入含 image/video/audio 的再加「多模态理解」；
 *   ID/名称命中 code/coder 的再加「代码」
 * - 输出文字且只吃 audio（没有图像/视频）的纯转写模型单独归「语音识别」
 */

export type CatalogCategoryKey =
  | 'chat'
  | 'code'
  | 'multimodal'
  | 'image'
  | 'video'
  | 'embedding'
  | 'asr'
  | 'tts';

export type CatalogCategoryMeta = {
  /** tab 上的短名 */
  label: string;
  /** 分类说明，用于 tab 的 title 与无障碍描述 */
  hint: string;
};

/** 展示顺序即 tab 顺序；空分类由页面自行隐藏。 */
export const CATALOG_CATEGORY_ORDER: CatalogCategoryKey[] = [
  'chat',
  'code',
  'multimodal',
  'image',
  'video',
  'embedding',
  'asr',
  'tts',
];

export const CATALOG_CATEGORY_META: Record<CatalogCategoryKey, CatalogCategoryMeta> = {
  chat: { label: '大语言模型', hint: '输出文字的模型全集，含多模态理解与代码模型。' },
  code: { label: '代码', hint: '面向代码生成与补全的模型。' },
  multimodal: { label: '多模态理解', hint: '输入可以带图片、视频或语音。' },
  image: { label: '文生图', hint: '输出图片，按张计价。' },
  video: { label: '文生视频', hint: '输出视频。' },
  embedding: { label: '向量嵌入', hint: '把文本转成向量，用于检索与知识库。' },
  asr: { label: '语音识别', hint: '语音转文字。' },
  tts: { label: '语音合成', hint: '文字转语音。' },
};

/**
 * 即使当前目录里没有对应模型也固定展示的分类。
 *
 * 语音合成是初始化预置能力，用户需要能在模型集市直接看到「语音合成」入口，
 * 而不是在网关尚未导入 TTS 模型时完全消失；其余空分类仍按原规则隐藏。
 */
export const PINNED_CATEGORY_KEYS: readonly CatalogCategoryKey[] = ['tts'];

/** 测试与调用方都可以只传模态；id/名称用于识别代码模型，缺省时不影响其它判定。 */
type CategoryInput =
  | {
      id?: string | null;
      display_name?: string | null;
      input_modalities?: string[] | null;
      output_modalities?: string[] | null;
    }
  | null
  | undefined;

/** `kimi-k2.7-code` / `codestral` 这类命名，用分隔符界定，避免 `decode` 误命中 */
const CODE_ID = /(?:^|[-_/.])(?:code|coder|coding|codex)(?:$|[-_/.])/i;
const CODE_NAME = /编程|代码|\bcode\b|\bcoder\b/i;

function isCodeModel(model: CategoryInput): boolean {
  const id = model?.id ?? '';
  const name = model?.display_name ?? '';
  return CODE_ID.test(id) || CODE_NAME.test(name);
}

const MEDIA_INPUTS = ['image', 'video', 'audio'];

/** 一个模型可以同时属于多个分类（大语言模型与其子集）。 */
export function resolveCatalogCategories(model: CategoryInput): CatalogCategoryKey[] {
  const output = model?.output_modalities ?? [];

  if (output.includes('embedding')) return ['embedding'];
  if (output.includes('image')) return ['image'];
  if (output.includes('video')) return ['video'];
  if (output.includes('audio')) return ['tts'];

  const input = model?.input_modalities ?? [];
  const understandsMedia = MEDIA_INPUTS.some((modality) => input.includes(modality));
  const voiceOnly = input.includes('audio') && !input.includes('image') && !input.includes('video');

  // 纯转写模型不是对话模型，不并入大语言模型
  if (voiceOnly) return ['asr'];

  const keys: CatalogCategoryKey[] = ['chat'];
  if (understandsMedia) keys.push('multimodal');
  if (isCodeModel(model)) keys.push('code');
  return keys;
}

/** 主分类：用于卡片角标、详情页这类只需要一个归属的场景。 */
export function resolveCatalogCategory(model: CategoryInput): CatalogCategoryKey {
  return resolveCatalogCategories(model)[0] ?? 'chat';
}

/**
 * 主分类 → 网关 operation 键，取值与 `lib/playground/payload.ts` 的 `OPERATION_PATHS` 对齐。
 *
 * 对话类没有唯一键（chat / responses / messages 都能走），视频类没有对应路由，
 * 所以只列媒体四类。
 */
export const CATEGORY_OPERATION: Partial<Record<CatalogCategoryKey, string>> = {
  image: 'images.generations',
  embedding: 'embeddings',
  tts: 'audio.speech',
  asr: 'audio.transcriptions',
};

type OperationInput =
  | (CategoryInput & {
      inbound?: Array<{ operation?: string | null } | null> | null;
    })
  | null
  | undefined;

/**
 * 模型该用哪个 operation 调。
 *
 * 判定顺序：
 * 1. `inbound` 里有**非 `chat`** 的 surface（`responses` / `messages`）→ 用它，
 *    那是运营在网关侧的真实配置，比模态推导更可信；
 * 2. 否则按模态主分类推导——**网关公开目录对生图 / 向量 / 语音模型也只下发 `chat`**
 *    （实测 `/catalog/models` 里 `seedream-image-v5.0-flash` 的 operation 就是 `chat`），
 *    直接取 `inbound[0]` 会把它们全显示成「对话」；
 * 3. 都不命中（纯对话、文生视频）→ `chat`。
 */
export function resolveModelOperation(model: OperationInput): string {
  const inbound = (model?.inbound ?? [])
    .map((surface) => (typeof surface?.operation === 'string' ? surface.operation.trim() : ''))
    .filter(Boolean);

  const explicit = inbound.find((operation) => operation !== 'chat');
  if (explicit) return explicit;

  return CATEGORY_OPERATION[resolveCatalogCategory(model)] ?? 'chat';
}

/** 音乐生成模型按名称识别：输出都是 audio，模态上分不出「语音合成」还是「音乐」 */
const MUSIC_ID = /music|音乐/i;

/**
 * 卡片上的能力标签，口径对齐腾讯云 TokenHub 模型广场（控制台「模型广场」卡片）：
 * - **文本生成**：输出文字即算，取代早期的「纯文本」；
 * - **深度思考**：官方标注支持推理的模型才加（来源 `resolveReasoningSupport`）；
 * - **视觉理解**：能吃图片**或**视频输入。腾讯云卡片把「图片、视频理解」合并成这一个标签，
 *   这里保持同一口径；早期拆成「图片理解 / 视频理解」两枚，与官方对不上；
 * - **语音理解**：能吃语音输入的模型额外标注（腾讯云卡片不标，但缺了会让人误以为不支持语音）。
 *
 * 其它类别同样按腾讯云的叫法：图片生成（能吃参考图再加「参考生成」）、视频生成（同上）、
 * 3D 生成、语音合成、语音同传、语音识别（早期叫「语音转写」）、音乐生成、文本向量化。
 *
 * 3D（输出 `model`）与音乐、同传在模态上和对话 / 语音合成无差别，只看模态会把它们标成
 * 「文本生成」「语音合成」，所以先按输出模态与命名单独判定。
 */
export function describeModelCapabilities(model: CategoryInput, supportsReasoning = false): string[] {
  const category = resolveCatalogCategory(model);
  const inputs = model?.input_modalities ?? [];
  const outputs = model?.output_modalities ?? [];

  if (outputs.includes('model')) return ['3D生成'];
  // 语音同传：语音进、语音出（同时回译文），与「文字进语音出」的合成模型区分
  if (inputs.includes('audio') && outputs.includes('audio')) return ['语音同传'];

  if (category === 'embedding') return ['文本向量化'];
  if (category === 'tts') return MUSIC_ID.test(model?.id ?? '') ? ['音乐生成'] : ['语音合成'];
  if (category === 'asr') return ['语音识别'];

  // 生成类模型的 image 输入是「参考图」，腾讯云叫「参考生成」
  const generated = category === 'image' ? '图片生成' : category === 'video' ? '视频生成' : null;
  if (generated) {
    return inputs.includes('image') ? [generated, '参考生成'] : [generated];
  }

  const labels = ['文本生成'];
  if (supportsReasoning) labels.push('深度思考');
  if (inputs.includes('image') || inputs.includes('video')) labels.push('视觉理解');
  if (inputs.includes('audio')) labels.push('语音理解');
  return labels;
}
