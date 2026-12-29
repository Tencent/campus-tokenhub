/**
 * 「接入指南」里 WorkBuddy 接入用的模型配置与提示词生成。
 *
 * WorkBuddy 的自定义模型存在本地：
 * - macOS / Linux：`~/.workbuddy/models.json`
 * - Windows：`%USERPROFILE%\.workbuddy\models.json`
 *
 * 门户不再提供需要执行命令 / 下载脚本的写入方式，而是生成一段可直接粘贴给
 * WorkBuddy 对话窗口的提示词：由 WorkBuddy 自己读取、合并并写回配置文件。
 * 提示词里包含完整模型记录（接口地址、Key、上下文/输出上限、思考模式与默认思考级别），
 * 合并规则与之前的脚本一致：
 * 同 id 覆盖；**门户自己写过（接口地址一致）但这次没勾选的模型会被移除**，
 * 其它来源的模型保留；写前备份；一次可以带任意多个模型。
 *
 * **写回时必须在原文件基础上合并，并保持原有的顶层结构，不能整体替换文件。**
 * 历史版本的提示词要求把文件改写成 `{ "models": [...], "availableModels": [...] }` 对象格式，
 * 其中的 `availableModels` 与 WorkBuddy 企业账号「可用模型白名单」字段同名，会把这些企业模型
 * 全部过滤掉（重启无效、设置里也看不出来）。因此这里明确：绝不写入/修改 `availableModels`，
 * 现有文件是数组就继续写数组，并在已有的模型数组里按 id 合并。
 *
 * 思考模式字段与本地 WorkBuddy `models.json` 对齐：
 * - `supportsReasoning: true` 时写 `reasoning: { defaultEffort, supportedEfforts, canDisableThinking }`
 * - 不允许关闭思考时同时写 `onlyReasoning: true`（如 `glm-5.4` 的本地配置）
 */

import type { ModelReasoningSpec, ReasoningEffort } from '@/lib/onboarding/model-catalog';

/** 与 WorkBuddy `models.json` 对齐的思考配置类型 */
export type WorkBuddyReasoningConfig = ModelReasoningSpec;
export type WorkBuddyThinkingEffort = ReasoningEffort;

/** WorkBuddy 思考级别在界面上的中文名 */
export const WORKBUDDY_EFFORT_LABELS: Record<WorkBuddyThinkingEffort, string> = {
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '极致',
};

/** 指南页模型下拉的一项；能力字段来自网关目录，用于填配置里的模型属性 */
export type GuideModel = {
  id: string;
  name: string;
  supportsImages: boolean;
  /**
   * 官方标注支持「深度思考」的模型才为 true（见 model-catalog 的 `catalogSupportsReasoning`）。
   * 勾上之后 WorkBuddy 会展示思考过程；不支持却勾上只会得到一段空的思考区。
   */
  supportsReasoning: boolean;
  /**
   * 该模型支持的思考级别与默认思考级别（`catalogReasoningSpec`）；
   * 不支持思考或目录里没有的模型为 null。
   */
  reasoning: WorkBuddyReasoningConfig | null;
  maxInputTokens: number | null;
  maxOutputTokens: number | null;
  /**
   * 不能接入对话客户端的原因（如「向量嵌入模型（输出向量）」）。
   * 客户端只按 OpenAI 兼容的对话协议调用模型，只有输出文本的模型能接；
   * 非空表示**不列进可选清单**、不写进配置（不置灰、不做半可选状态），
   * 这类模型只能直接调接口或走「能力接口」层。
   */
  workbuddyBlockedReason: string | null;
};

/** 生成模型记录所需的页面数据 */
export type WorkBuddyEntryInput = {
  modelId: string;
  /** 展示名，通常是网关里的 display_name；空则用模型 ID */
  modelName?: string | null;
  /** 完整请求地址，如 https://api.example.com/tokenhub/v1/chat/completions */
  endpoint: string;
  apiKey: string;
  supportsImages?: boolean;
  /** 是否勾选「思考模式」：只有官方标注深度思考的模型才传 true */
  supportsReasoning?: boolean;
  /** 思考模式配置（默认级别、可选级别、是否可关闭思考） */
  reasoning?: WorkBuddyReasoningConfig | null;
  maxInputTokens?: number | null;
  maxOutputTokens?: number | null;
};

/**
 * `models.json` 里的一条自定义模型。字段与 WorkBuddy「添加模型」写出来的记录保持一致，
 * 少一个字段就可能让它按默认值处理（例如不勾工具调用，对话里就用不了工具）。
 */
export type WorkBuddyModelEntry = {
  id: string;
  name: string;
  vendor: string;
  url: string;
  apiKey: string;
  supportsToolCall: boolean;
  supportsImages: boolean;
  supportsReasoning: boolean;
  useCustomProtocol: boolean;
  /** 只能以思考模式运行（不允许关闭思考） */
  onlyReasoning?: boolean;
  /** 思考级别配置；与本地 WorkBuddy 配置的 `reasoning` 字段一致 */
  reasoning?: WorkBuddyReasoningConfig;
  maxInputTokens?: number;
  maxOutputTokens?: number;
};

/** 只接受正整数，避免把 0 / null 写成「0 tokens」这种坏值 */
function positiveInt(value: number | null | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const rounded = Math.floor(value);
  return rounded > 0 ? rounded : undefined;
}

export function buildWorkBuddyEntry(input: WorkBuddyEntryInput): WorkBuddyModelEntry {
  const name = input.modelName?.trim() || input.modelId;
  const reasoning = input.reasoning ?? null;
  const supportsReasoning = Boolean(input.supportsReasoning) || reasoning !== null;
  const entry: WorkBuddyModelEntry = {
    id: input.modelId,
    name,
    // 与 WorkBuddy 自己写入的自定义模型一致：vendor 固定 Custom，按 OpenAI 兼容协议调用
    vendor: 'Custom',
    url: input.endpoint,
    apiKey: input.apiKey,
    supportsToolCall: true,
    supportsImages: Boolean(input.supportsImages),
    supportsReasoning,
    useCustomProtocol: false,
  };

  if (reasoning && supportsReasoning) {
    const canDisableThinking = reasoning.canDisableThinking !== false;
    // 与本地 WorkBuddy 配置文件对齐：不能关闭思考时写 onlyReasoning: true
    if (!canDisableThinking) entry.onlyReasoning = true;
    entry.reasoning = {
      defaultEffort: reasoning.defaultEffort,
      supportedEfforts: [...reasoning.supportedEfforts],
      canDisableThinking,
    };
  }

  const maxInputTokens = positiveInt(input.maxInputTokens);
  const maxOutputTokens = positiveInt(input.maxOutputTokens);
  // 目录里读不到就别写：留空等同于客户端「使用提供商默认值」
  if (maxInputTokens) entry.maxInputTokens = maxInputTokens;
  if (maxOutputTokens) entry.maxOutputTokens = maxOutputTokens;

  return entry;
}

/**
 * 生成给 WorkBuddy 的配置提示词。
 *
 * 用户把整段提示词发给 WorkBuddy，由它读取本机 `~/.workbuddy/models.json`，
 * 按规则合并这些模型（含思考模式与默认思考级别）并写回，避免执行终端命令与系统安全拦截。
 */
export function buildWorkBuddyPrompt(entries: WorkBuddyModelEntry[]): string {
  const endpoint = entries[0]?.url ?? '';
  const modelsJson = JSON.stringify(entries, null, 2);
  const endpointRule = endpoint
    ? `已有模型中 url 为 ${endpoint} 但不在下面配置里的，是之前从学校门户导入、这次没有勾选的，请移除；`
    : '';

  return `请帮我更新本机 WorkBuddy 的自定义模型配置。

目标文件：
- macOS / Linux：~/.workbuddy/models.json
- Windows：%USERPROFILE%\\.workbuddy\\models.json

请按以下要求操作：
1. 先读取目标文件。文件不存在就新建；如果文件存在但不是合法 JSON，立刻停止并告诉我原因，不要覆盖或删除原有内容。
2. 如果文件已存在且有内容，先在同一目录备份为 models.json.bak-<当前时间戳>。
3. 不要整体替换目标文件，必须在现有内容上合并，并保持文件原有的顶层结构：
   - 现有文件是 JSON 数组时：保持数组格式，只把下面的模型合并进这个数组，写回时仍然是数组；
   - 现有文件是 JSON 对象时：保留所有已有顶层字段原样不动，只把下面的模型合并进它已有的 models 数组；如果对象里没有 models 数组，请停止并告诉我，不要自行改结构或新增字段；
   - 文件不存在时：新建为 JSON 数组，只包含下面的模型；
   - 除合并模型本身外，不要新增、删除或改写任何顶层字段，也不要写入任何可用模型白名单 / 模型列表类字段。
4. 合并规则：
   - 下面配置里的模型按 id 覆盖已有同 id 项（同 id 只保留一条，位置可在原处，内容替换为下面的完整记录）；
   - 下面没有的新 id 追加到数组末尾；
   - ${endpointRule}
   - 其它来源的模型（包括企业模型和其它客户端写入的模型）保持原样，不要删除或改写。
5. 下面的 JSON 数组是本次要合并进去的模型完整配置（只合并、不覆盖整个文件）。请原样保留每个字段，包括 supportsReasoning、onlyReasoning、reasoning（defaultEffort / supportedEfforts / canDisableThinking）、maxInputTokens、maxOutputTokens，不要改动字段名或取值：

\`\`\`json
${modelsJson}
\`\`\`

完成后请简要告诉我写入了哪些模型（id 与名称），并提醒我等待约 1 分钟让 WorkBuddy 自动加载；如果「设置 → 模型」里没出现，再完全退出 WorkBuddy 后重新打开。

注意：配置中包含我的 API Key，请只在本地修改这个配置文件，不要发送到其它地方，也不要写进其它文件。`;
}
