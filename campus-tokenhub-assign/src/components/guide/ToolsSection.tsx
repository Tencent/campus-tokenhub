'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { CopyButton } from '@/components/ui/CopyButton';
import {
  AI_TOOL_LIST,
  CUSTOM_MODEL_OPTION,
  buildToolSetupPrompt,
  buildToolSnippets,
  chatToolModels,
  resolveSelectedModelId,
  type AiToolKey,
  type ModelSelection,
} from '@/lib/guide/ai-tools';
import type { GuideModel } from '@/lib/guide/workbuddy';
import { ToolSnippet } from './ToolSnippet';
import { WorkBuddyCard } from './WorkBuddyCard';

/**
 * 「AI 工具接入」层：六个客户端并列为二级 tab。
 *
 * WorkBuddy 的完整流程（模型勾选、配置提示词、手动配置、截图）由
 * `WorkBuddyCard` 承载；其余五个共用「模型选择 + 配置片段 + 验证接入 +
 * 可选的上手步骤 + 已知限制」这一套模板，由 `AI_TOOL_LIST` 的元数据驱动。
 */

type Platform = 'unix' | 'windows';

/** 每个工具的验证步骤：先验文本，再验工具调用。 */
const VERIFY_STEPS: Record<Exclude<AiToolKey, 'workbuddy'>, string[]> = {
  'zotero-ai-butler': [
    '先在该供应商详情把「PDF 处理方式」设为「文本提取」——门户模型不支持 PDF Base64，用 Base64 会在测试连接时直接报 400。',
    '点「测试连接」，收到 OK 回复即鉴权与接口地址正确；若 404，检查 API 地址是否含完整 /v1/chat/completions。',
    '右键一篇论文选「召唤 AI 管家进行分析」，确认条目下生成了 Markdown 精读笔记。',
  ],
  'claude-code': [
    '在项目目录执行 `claude` 启动，先问一个简单问题，确认能收到文本回复。',
    '再让它读取一个项目文件（如「看一下 README」），确认工具调用正常。',
    '若报鉴权错误，检查 Base URL 是否带了 `/v1`（不应带）、Key 是否完整。',
  ],
  codex: [
    '在项目目录执行 `codex` 启动，先问一个简单问题，确认能收到响应。',
    '再执行一个需要读写项目文件的任务，确认工具调用正常。',
    '若返回 404，检查 `base_url` 是否含 `/v1`，并确认模型支持 Responses API。',
  ],
  openclaw: [
    '启动会话后先发简单问题，确认鉴权与文本回复正常。',
    '再执行一个需要读取本地文件的任务，确认工具调用正常。',
    '若 Gateway 作为后台服务运行，确认其运行环境也能读到 API Key 环境变量。',
  ],
  hermes: [
    '启动 Hermes 后先发简单问题，确认鉴权与文本回复正常。',
    '再执行一个需要调用本地工具的任务，确认工具调用正常。',
    '若返回 429，检查用户 RPM、TPM 与额度使用情况。',
  ],
};

export function ToolsSection({
  models,
  apiKey,
  portalBaseUrl,
  proxyBase,
  defaultTool = 'workbuddy',
}: {
  models: GuideModel[];
  apiKey: string | null;
  portalBaseUrl: string;
  proxyBase: string;
  defaultTool?: AiToolKey;
}) {
  const [tool, setTool] = useState<AiToolKey>(defaultTool);
  const [platform, setPlatform] = useState<Platform>('unix');
  /**
   * 每个工具的模型选择各自记一份：切走再切回来还是原来那个。
   * 共用一份状态的话，从 Codex（要 Responses 模型）切到 Hermes 会带过去一个不相干的模型。
   */
  const [selections, setSelections] = useState<Record<string, ModelSelection>>({});

  const meta = AI_TOOL_LIST.find((item) => item.key === tool) ?? AI_TOOL_LIST[0];
  // 非对话模型不进选择器：客户端调不动，选中只会拿到必失败的配置
  const pickableModels = useMemo(() => chatToolModels(models), [models]);
  // 一个可接入模型都没有时直接落到「自定义」，否则下拉里没有匹配项会显示空白
  const defaultModelId = pickableModels[0]?.id ?? CUSTOM_MODEL_OPTION;
  const selection: ModelSelection = selections[tool] ?? { selected: defaultModelId, custom: '' };
  const modelId = resolveSelectedModelId(selection, models);

  function updateSelection(patch: Partial<ModelSelection>): void {
    setSelections((prev) => ({
      ...prev,
      [tool]: { ...(prev[tool] ?? { selected: defaultModelId, custom: '' }), ...patch },
    }));
  }

  // WorkBuddy 走独立组件，不生成片段
  const snippetInput = useMemo(
    () => ({ baseUrl: proxyBase, apiKey, modelId: modelId || 'your-model-id' }),
    [apiKey, modelId, proxyBase]
  );
  const snippets = useMemo(() => {
    if (tool === 'workbuddy') return [];
    return buildToolSnippets(tool, snippetInput);
  }, [snippetInput, tool]);
  const setupPrompt = useMemo(
    () =>
      tool === 'workbuddy'
        ? ''
        : buildToolSetupPrompt(tool as Exclude<AiToolKey, 'workbuddy'>, snippetInput),
    [snippetInput, tool]
  );

  return (
    <>
      <section className="rounded-card border border-line bg-white p-4 shadow-card">
        <div className="flex flex-wrap gap-1 rounded-control bg-cream-100 p-1">
          {AI_TOOL_LIST.map((item) => {
            const active = item.key === tool;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setTool(item.key)}
                aria-pressed={active}
                className={`rounded-control px-3 py-1.5 text-xs transition ${
                  active
                    ? 'bg-white font-medium text-ink-900 shadow-card'
                    : 'text-ink-500 hover:text-ink-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <p className="mt-2 px-1 text-[11px] leading-relaxed text-ink-500">
          <span className="font-mono">{meta.protocol}</span>
          <span className="mx-1.5 text-ink-300">|</span>
          {meta.hint}
        </p>
      </section>

      {tool === 'workbuddy' ? (
        <WorkBuddyCard models={models} apiKey={apiKey} portalBaseUrl={portalBaseUrl} />
      ) : (
        <>
          <section className="rounded-card border border-line bg-white p-6 shadow-card">
            <h2 className="text-sm font-semibold text-ink-900">{meta.label} 配置</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-500">
              {meta.configHint ??
                '先选模型，下方的配置片段会按所选模型 ID 生成；写入对应文件后重启客户端。Base URL 与 API Key 取自「代码接入」层的「接入信息」。'}
            </p>

            <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-control border border-line bg-cream/60 px-3 py-2">
              <span className="text-[11px] font-medium text-ink-700">模型</span>
              <select
                value={selection.selected}
                onChange={(event) => updateSelection({ selected: event.target.value })}
                aria-label={`${meta.label} 使用的模型`}
                className="min-w-0 max-w-[16rem] rounded border border-line bg-white px-1.5 py-0.5 font-mono text-[11px] text-ink-900"
              >
                {pickableModels.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.id}
                    {model.name && model.name !== model.id ? `（${model.name}）` : ''}
                  </option>
                ))}
                <option value={CUSTOM_MODEL_OPTION}>自定义模型 ID…</option>
              </select>
              {selection.selected === CUSTOM_MODEL_OPTION ? (
                <input
                  value={selection.custom}
                  onChange={(event) => updateSelection({ custom: event.target.value })}
                  placeholder="填模型 ID，须与网关完全一致"
                  aria-label={`${meta.label} 自定义模型 ID`}
                  className="min-w-[12rem] flex-1 rounded border border-line bg-white px-1.5 py-0.5 font-mono text-[11px] text-ink-900 outline-none focus:border-brand-orange focus:ring-2 focus:ring-brand-orange/15"
                />
              ) : null}
              <span className="text-[11px] text-ink-500">
                {modelId ? `片段中填入 ${modelId}` : '目录暂未读到对话模型，可在上方选「自定义模型 ID」手填'}
              </span>
            </div>

            <div className="mt-3">
              <ToolSnippet
                tabs={snippets.map((item) => ({
                  key: item.platform,
                  label: item.label,
                  code: item.code,
                  caption: item.label,
                }))}
                active={platform}
                onChange={setPlatform}
                sensitive={Boolean(apiKey)}
              />
            </div>
          </section>

          <section className="rounded-card border border-line bg-white p-6 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold text-ink-900">复制提示词给 WorkBuddy 一键接入</h2>
                <p className="mt-0.5 text-[11px] leading-relaxed text-ink-500">
                  把整段发给 WorkBuddy，由它按原结构合并写入本机配置；无需手填或执行命令。
                </p>
              </div>
              <CopyButton value={setupPrompt} label="复制提示词" disabled={!apiKey} />
            </div>
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-control border border-line bg-cream/60 p-3 font-mono text-[11px] leading-relaxed text-ink-900">
              {setupPrompt}
            </pre>
          </section>

          <section className="rounded-card border border-line bg-white p-6 shadow-card">
            <h2 className="text-sm font-semibold text-ink-900">验证接入</h2>
            <ol className="mt-3 space-y-2 text-xs leading-relaxed text-ink-600">
              {VERIFY_STEPS[tool as Exclude<AiToolKey, 'workbuddy'>].map((step, index) => (
                <li key={step} className="flex gap-2">
                  <span className="shrink-0 font-medium text-ink-900">{index + 1}.</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          </section>

          {meta.usageSteps?.length ? (
            <section className="rounded-card border border-line bg-white p-6 shadow-card">
              <h2 className="text-sm font-semibold text-ink-900">老师怎么用</h2>
              <ol className="mt-3 space-y-2 text-xs leading-relaxed text-ink-600">
                {meta.usageSteps.map((step, index) => (
                  <li key={step} className="flex gap-2">
                    <span className="shrink-0 font-medium text-ink-900">{index + 1}.</span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          <section className="rounded-card border border-amber-200 bg-amber-50 p-4">
            <h3 className="text-xs font-semibold text-amber-900">已知限制</h3>
            <p className="mt-1 text-[11px] leading-relaxed text-amber-800">{meta.limitation}</p>
          </section>
        </>
      )}

      <section className="rounded-card border border-line bg-white p-4 shadow-card">
        <p className="text-[11px] leading-relaxed text-ink-500">
          需要生图、向量嵌入、语音合成 / 识别？
          <Link href="#capabilities" className="mx-1 font-medium text-brand-link hover:underline">
            前往「能力接口」
          </Link>
          查看对应接口与示例。
        </p>
      </section>
    </>
  );
}