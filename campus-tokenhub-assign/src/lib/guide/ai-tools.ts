/**
 * 「AI 工具接入」层的工具元数据与配置片段。
 *
 * 五个工具都通过自定义 Base URL 接入，但各自的协议与配置格式不同：
 *
 * | 工具 | 协议 | 配置方式 |
 * |---|---|---|
 * | WorkBuddy | POST /v1/chat/completions | 由 `WorkBuddyCard` 承载（含配置提示词） |
 * | Claude Code | POST /v1/messages | `ANTHROPIC_*` 环境变量 |
 * | Codex | POST /v1/responses | `~/.codex/config.toml` |
 * | OpenClaw | POST /v1/chat/completions | `~/.openclaw/openclaw.json` |
 * | Hermes | POST /v1/chat/completions | `~/.hermes/config.yaml` |
 *
 * 为什么**不写 QoderWork**：它的 Base URL 与模型列表都由客户端内置，
 * 门户无法提供自定义 Base URL，写进去必然引导用户去找一个不存在的入口。
 *
 * 转义统一引 `./quote`，不在本文件里另写一份。
 */

import { quoteShellDouble, quoteShellSingle, quoteToml, quoteYaml } from './quote';
import type { GuideModel } from './workbuddy';

export type AiToolKey = 'workbuddy' | 'claude-code' | 'codex' | 'openclaw' | 'hermes';

export type AiToolMeta = {
  key: AiToolKey;
  label: string;
  /** 调用哪个网关接口 */
  protocol: string;
  /** 一句话说明，卡片副标题 */
  hint: string;
  /** 是否提供一键写入；全站只有 WorkBuddy 为 true */
  oneClick: boolean;
  /** 已知限制，没有则留空 */
  limitation: string;
};

/** 展示顺序即二级 tab 顺序。 */
export const AI_TOOL_LIST: readonly AiToolMeta[] = [
  {
    key: 'workbuddy',
    label: 'WorkBuddy',
    protocol: 'POST /v1/chat/completions',
    hint: 'OpenAI 兼容的对话协议，支持用提示词写入自定义模型。',
    oneClick: true,
    limitation: '只能使用输出文本的对话模型；向量嵌入、文生图、文生视频、语音类需改用「能力接口」。',
  },
  {
    key: 'claude-code',
    label: 'Claude Code',
    protocol: 'POST /v1/messages',
    hint: 'Anthropic Messages 兼容接口，通过环境变量配置。',
    oneClick: false,
    limitation:
      '模型需支持 Anthropic Messages 与 Tool Use。Claude Code 不认识平台的模型名时会打印 ' +
      'unrecognized_model 告警并假定 200K 上下文，属正常提示、不影响调用；模型上下文更长时' +
      '可设 CLAUDE_CODE_MAX_CONTEXT_TOKENS 为其真实窗口，或在该模型名后加 [1m] 后缀。',
  },
  {
    key: 'codex',
    label: 'Codex',
    protocol: 'POST /v1/responses',
    hint: 'OpenAI Responses 兼容接口，通过 config.toml 配置。',
    oneClick: false,
    limitation:
      '模型需支持 Responses；携带 previous_response_id 的请求在同一模型有多个上游 target 时返回 409，会话来回复用可能失败，单模型单路由可用。',
  },
  {
    key: 'openclaw',
    label: 'OpenClaw',
    protocol: 'POST /v1/chat/completions',
    hint: 'OpenAI Chat Completions 兼容接口，通过 openclaw.json 配置。',
    oneClick: false,
    limitation: '若 Gateway 作为后台服务运行，需确保其运行环境也能读到 API Key 环境变量。',
  },
  {
    key: 'hermes',
    label: 'Hermes',
    protocol: 'POST /v1/chat/completions',
    hint: 'OpenAI Chat Completions 兼容接口，通过 config.yaml 或交互式向导配置。',
    oneClick: false,
    limitation: '使用 config.yaml 作为配置来源；已废弃的 OPENAI_BASE_URL / LLM_MODEL 环境变量不再生效。',
  },
];

export type AiToolSnippetInput = {
  /** 门户对外地址（含部署前缀） */
  baseUrl: string;
  /** 真实 Key；传 null 时用占位符 */
  apiKey: string | null;
  modelId: string;
};

export type AiToolSnippet = {
  platform: 'unix' | 'windows';
  /** 片段上方的说明，如「macOS / Linux」 */
  label: string;
  code: string;
};

/**
 * 工具选择器里「自定义模型 ID」这一项的取值。
 *
 * 用哨兵值而不是空串：空串同时也是「还没选」的初始态，两者混在一起
 * 就没法区分「用户主动选了自定义」和「目录里一个模型都没有」。
 */
export const CUSTOM_MODEL_OPTION = '__custom__';

/**
 * 可以填进图形化客户端的模型。
 *
 * 嵌入 / 生图 / 生视频 / 语音类模型走的是各自的接口，任何对话客户端都调不动，
 * 所以**不进选择器**：列出来只会让用户选中后拿到一个必然失败的配置。
 * 这类模型由「能力接口」层承接。
 */
export function chatToolModels(models: readonly GuideModel[]): GuideModel[] {
  return models.filter((model) => !model.workbuddyBlockedReason);
}

/** 选择器的当前取值：目录里的某个 id，或自定义输入框里的手填值 */
export type ModelSelection = {
  /** 下拉选中值；等于 `CUSTOM_MODEL_OPTION` 时取 `custom` */
  selected: string;
  /** 手填的模型 ID，仅在 `selected === CUSTOM_MODEL_OPTION` 时生效 */
  custom: string;
};

/**
 * 把选择器的状态折算成片段里要填的模型 ID。
 *
 * 兜底顺序：自定义输入 → 下拉选中 → 目录里第一个可接入模型 → 空串
 * （调用方拿到空串自己换成占位符，这里不替它编一个假模型名）。
 */
export function resolveSelectedModelId(
  selection: ModelSelection,
  models: readonly GuideModel[]
): string {
  if (selection.selected === CUSTOM_MODEL_OPTION) return selection.custom.trim();
  return selection.selected.trim() || chatToolModels(models)[0]?.id || '';
}

const KEY_PLACEHOLDER = '$PORTAL_KEY';

/** 去掉 baseUrl 尾部斜杠，避免拼出 `tokenhub//v1`。 */
function trimBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

/**
 * Claude Code：三个 `ANTHROPIC_*` 环境变量。
 *
 * `ANTHROPIC_BASE_URL` 填 **origin + 部署前缀**，不带 `/v1`——
 * Anthropic SDK 会自己拼 `/v1/messages`。
 */
function buildClaudeCode(input: AiToolSnippetInput): AiToolSnippet[] {
  const key = input.apiKey ?? KEY_PLACEHOLDER;
  const base = trimBase(input.baseUrl);

  return [
    {
      platform: 'unix',
      label: 'macOS / Linux',
      code: [
        '# 写入 shell 配置（~/.zshrc 或 ~/.bashrc）后重开终端',
        `export ANTHROPIC_BASE_URL=${quoteShellDouble(base)}`,
        `export ANTHROPIC_AUTH_TOKEN=${quoteShellDouble(key)}`,
        `export ANTHROPIC_MODEL=${quoteShellDouble(input.modelId)}`,
      ].join('\n'),
    },
    {
      platform: 'windows',
      label: 'Windows PowerShell',
      code: [
        '# 写入 PowerShell 配置文件（$PROFILE）后重开终端',
        `$env:ANTHROPIC_BASE_URL=${quoteShellDouble(base)}`,
        `$env:ANTHROPIC_AUTH_TOKEN=${quoteShellDouble(key)}`,
        `$env:ANTHROPIC_MODEL=${quoteShellDouble(input.modelId)}`,
      ].join('\n'),
    },
  ];
}

/**
 * Codex：`~/.codex/config.toml`。
 *
 * `base_url` 带 `/v1`（Codex 用它拼 `/responses`）；
 * `env_key` 填**环境变量名**而不是 Key 本身。
 */
function buildCodex(input: AiToolSnippetInput): AiToolSnippet[] {
  const base = `${trimBase(input.baseUrl)}/v1`;

  return [
    {
      platform: 'unix',
      label: '~/.codex/config.toml',
      code: [
        `model = ${quoteToml(input.modelId)}`,
        `model_provider = "tokenplan"`,
        '',
        '[model_providers.tokenplan]',
        'name = "TokenPlan"',
        `base_url = ${quoteToml(base)}`,
        'env_key = "TOKENPLAN_API_KEY"',
        'wire_api = "responses"',
        '',
        '# 另需在启动 Codex 的 shell 里导出 Key：',
        `# export TOKENPLAN_API_KEY=${quoteShellSingle(input.apiKey ?? KEY_PLACEHOLDER)}`,
      ].join('\n'),
    },
  ];
}

/**
 * OpenClaw：`~/.openclaw/openclaw.json`。
 *
 * 供应商 ID 用 `tokenplan-intern` 而不是 `tokenplan`，
 * 避免与 OpenClaw 内置的同名供应商混用端点与 Key。
 */
function buildOpenClaw(input: AiToolSnippetInput): AiToolSnippet[] {
  const base = `${trimBase(input.baseUrl)}/v1`;
  const key = input.apiKey ?? KEY_PLACEHOLDER;

  const config = {
    agents: {
      defaults: {
        model: { primary: `tokenplan-intern/${input.modelId}` },
      },
    },
    models: {
      mode: 'merge',
      providers: {
        'tokenplan-intern': {
          baseUrl: base,
          apiKey: key,
          api: 'openai-completions',
          models: [{ id: input.modelId, name: input.modelId }],
        },
      },
    },
  };

  return [
    {
      platform: 'unix',
      label: '~/.openclaw/openclaw.json',
      // JSON.stringify 已产出合法 JSON 文本，直接作为文件内容；
      // 不要再套 quoteJson（那是给「JavaSc/JSON 字符串字面量」用的，会多一层转义）
      code: JSON.stringify(config, null, 2),
    },
  ];
}

/**
 * Hermes：`~/.hermes/config.yaml`。
 *
 * YAML 里 Key 直接写值（不走环境变量），所以转义要保证
 * 特殊字符不会破坏结构——交给 `quoteYaml`。
 */
function buildHermes(input: AiToolSnippetInput): AiToolSnippet[] {
  const base = `${trimBase(input.baseUrl)}/v1`;
  const key = input.apiKey ?? KEY_PLACEHOLDER;

  return [
    {
      platform: 'unix',
      label: '~/.hermes/config.yaml',
      code: [
        'model:',
        `  default: ${quoteYaml(input.modelId)}`,
        '  provider: custom',
        `  base_url: ${quoteYaml(base)}`,
        `  api_key: ${quoteYaml(key)}`,
        '',
        '# 也可运行 `hermes model` 走交互式配置，效果相同',
      ].join('\n'),
    },
  ];
}

const BUILDERS: Record<Exclude<AiToolKey, 'workbuddy'>, (input: AiToolSnippetInput) => AiToolSnippet[]> = {
  'claude-code': buildClaudeCode,
  codex: buildCodex,
  openclaw: buildOpenClaw,
  hermes: buildHermes,
};

/**
 * 生成某个工具的配置片段。
 *
 * WorkBuddy 返回空数组：它的完整流程（模型勾选、一键脚本、手动配置、截图）
 * 由 `WorkBuddyCard` 组件承载，不在这里生成片段。
 */
export function buildToolSnippets(tool: AiToolKey, input: AiToolSnippetInput): AiToolSnippet[] {
  if (tool === 'workbuddy') return [];
  return BUILDERS[tool](input);
}
