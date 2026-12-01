'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { CopyButton } from '@/components/ui/CopyButton';
import { renderCurl, renderNode, renderPython } from '@/lib/playground/snippets';
import type { GuideModel } from '@/lib/guide/workbuddy';
import { ToolSnippet } from './ToolSnippet';

type LangTab = 'curl' | 'python' | 'node';

const LANG_TABS: { key: LangTab; label: string }[] = [
  { key: 'curl', label: 'cURL' },
  { key: 'python', label: 'Python' },
  { key: 'node', label: 'Node.js' },
];

/** 目录还没读到 / 一个对话模型都没有时，示例里用占位符，避免示例跑不起来还看不出来 */
const MODEL_PLACEHOLDER = 'your-model-id';

/** 示例请求体：与调试台默认值保持一致，复制即可运行 */
const SAMPLE_MESSAGES = [{ role: 'user' as const, content: '你好，请用一句话介绍你自己。' }];

function InfoRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-4">
      <div className="sm:w-28 sm:shrink-0">
        <div className="text-xs font-medium text-ink-700">{label}</div>
        {hint ? <div className="text-[11px] text-ink-500">{hint}</div> : null}
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

/**
 * 「代码接入」层：只讲 `POST /v1/chat/completions`。
 *
 * 生图 / 向量 / 语音一律不在这里出现——它们属于「能力接口」层。
 * 本层的模型下拉也会把非对话模型置灰，并引导用户去能力接口。
 */
export function CodeSection({
  proxyBase,
  models,
  apiKey,
  keyState,
  keyMessage,
}: {
  proxyBase: string;
  models: GuideModel[];
  apiKey: string | null;
  keyState: 'loading' | 'ready' | 'missing';
  keyMessage: string | null;
}) {
  const selectableModels = models.filter((model) => !model.workbuddyBlockedReason);
  const [modelId, setModelId] = useState(selectableModels[0]?.id ?? models[0]?.id ?? '');

  const baseUrl = `${proxyBase}/v1`;
  const chatEndpoint = `${baseUrl}/chat/completions`;
  const effectiveModelId = modelId || MODEL_PLACEHOLDER;
  const hasKey = keyState === 'ready' && Boolean(apiKey);
  const manualModel = models.find((model) => model.id === modelId) ?? null;

  const body = useMemo(
    () => ({
      model: effectiveModelId,
      messages: SAMPLE_MESSAGES,
      max_tokens: 1024,
      stream: false,
    }),
    [effectiveModelId]
  );

  const snippetTabs = useMemo(() => {
    const input = { baseUrl: proxyBase, path: '/v1/chat/completions', body, apiKey };
    return [
      { key: 'curl' as const, label: 'cURL', code: renderCurl(input) },
      { key: 'python' as const, label: 'Python', code: renderPython(input) },
      { key: 'node' as const, label: 'Node.js', code: renderNode(input) },
    ];
  }, [apiKey, body, proxyBase]);

  const [lang, setLang] = useState<LangTab>('curl');

  return (
    <>
      <section className="rounded-card border border-line bg-white p-6 shadow-card">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-ink-900">快速验证</h2>
            <p className="mt-0.5 text-[11px] text-ink-500">
              {hasKey
                ? '下方示例已包含当前 Key，可直接复制运行。'
                : keyState === 'loading'
                  ? '正在读取你的 API Key…'
                  : '尚未创建 API Key，请先在「我的算力」创建后再复制。'}
            </p>
          </div>
        </div>

        <div className="mt-3">
          <ToolSnippet
            tabs={snippetTabs}
            active={lang}
            onChange={setLang}
            hint="示例里的 $PORTAL_KEY 请替换成你自己的密钥。"
          />
        </div>
      </section>

      <section className="rounded-card border border-line bg-white p-6 shadow-card">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink-900">接入信息</h2>
          <span className="text-[11px] text-ink-500">
            以下参数用于客户端的「自定义模型 / OpenAI 兼容」配置；接口地址可填写 Base URL 或完整请求地址，以客户端要求为准
          </span>
        </div>

        <div className="mt-4 space-y-4">
          <InfoRow label="模型 Base URL" hint="OpenAI 兼容">
            <code className="scroll-x min-w-0 flex-1 rounded-control border border-line bg-cream-100 px-3 py-2.5 font-mono text-xs text-ink-900">
              {baseUrl}
            </code>
            <CopyButton value={baseUrl} label="复制" />
          </InfoRow>

          <InfoRow label="请求地址" hint="完整路径">
            <code className="scroll-x min-w-0 flex-1 rounded-control border border-line bg-cream-100 px-3 py-2.5 font-mono text-xs text-ink-900">
              {chatEndpoint}
            </code>
            <CopyButton value={chatEndpoint} label="复制" />
          </InfoRow>

          <InfoRow label="模型 ID" hint="不可自定义名称">
            {models.length > 1 ? (
              <select
                value={modelId}
                onChange={(event) => setModelId(event.target.value)}
                aria-label="选择模型 ID"
                className="min-w-0 flex-1 rounded-control border border-line bg-white px-3 py-2.5 font-mono text-xs text-ink-900 outline-none focus:border-brand-orange focus:ring-4 focus:ring-brand-orange/15"
              >
                {models.map((model) => (
                  <option
                    key={model.id}
                    value={model.id}
                    disabled={Boolean(model.workbuddyBlockedReason)}
                    title={model.workbuddyBlockedReason ?? undefined}
                  >
                    {model.id}
                    {model.name && model.name !== model.id ? `（${model.name}）` : ''}
                    {model.workbuddyBlockedReason ? ' · 非对话模型' : ''}
                  </option>
                ))}
              </select>
            ) : (
              <code className="scroll-x min-w-0 flex-1 rounded-control border border-line bg-cream-100 px-3 py-2.5 font-mono text-xs text-ink-900">
                {models[0]?.id ?? MODEL_PLACEHOLDER}
              </code>
            )}
            <CopyButton value={effectiveModelId} label="复制" />
          </InfoRow>

          <InfoRow label="API Key" hint="仅本人可用">
            {keyState === 'ready' && apiKey ? (
              <>
                <code className="scroll-x min-w-0 flex-1 rounded-control border border-line bg-cream-100 px-3 py-2.5 font-mono text-xs text-ink-900">
                  {apiKey}
                </code>
                <CopyButton value={apiKey} label="复制" />
              </>
            ) : (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <span className="text-xs text-ink-500">
                  {keyState === 'loading' ? '读取中…' : (keyMessage ?? '暂无可用密钥')}
                </span>
                {keyState === 'missing' && (
                  <Link
                    href="/overview"
                    className="rounded-full border border-line bg-white px-3 py-1 text-xs font-medium text-brand-link transition hover:border-ink-300"
                  >
                    去我的算力创建
                  </Link>
                )}
              </div>
            )}
          </InfoRow>
        </div>

        {manualModel?.workbuddyBlockedReason ? (
          <p className="mt-4 rounded-control border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800">
            当前选中的是{manualModel.workbuddyBlockedReason}，无法通过对话接口调用。
            请改用
            <Link href="#capabilities" className="mx-1 font-medium underline">
              能力接口
            </Link>
            层。
          </p>
        ) : (
          <p className="mt-4 rounded-control bg-cream/70 px-3 py-2 text-[11px] leading-relaxed text-ink-500">
            门户仅提供 API Key 与接入说明；推理请求由客户端直接发出，不经过门户。模型名称须与模型 ID 完全一致，添加前缀或后缀将返回「模型不存在」。
          </p>
        )}
      </section>

      <section className="rounded-card border border-line bg-white p-6 shadow-card">
        <h2 className="text-sm font-semibold text-ink-900">OpenAI SDK 兼容说明</h2>
        <dl className="mt-3 space-y-3 text-xs leading-relaxed text-ink-600">
          <div>
            <dt className="font-medium text-ink-900">非流式</dt>
            <dd className="mt-0.5">
              请求体带 <code className="rounded bg-cream-100 px-1 font-mono text-[11px]">stream: false</code>
              （默认），一次性返回完整响应。
            </dd>
          </div>
          <div>
            <dt className="font-medium text-ink-900">流式</dt>
            <dd className="mt-0.5">
              带 <code className="rounded bg-cream-100 px-1 font-mono text-[11px]">stream: true</code>
              ，响应为 SSE，每行以 <code className="rounded bg-cream-100 px-1 font-mono text-[11px]">data: </code>
              开头，以 <code className="rounded bg-cream-100 px-1 font-mono text-[11px]">data: [DONE]</code> 结束。
              用官方 SDK 时会自动解析，手写 HTTP 客户端需自行处理。
            </dd>
          </div>
          <div>
            <dt className="font-medium text-ink-900">工具调用</dt>
            <dd className="mt-0.5">
              请求体传 <code className="rounded bg-cream-100 px-1 font-mono text-[11px]">tools</code>
              ，模型返回 <code className="rounded bg-cream-100 px-1 font-mono text-[11px]">tool_calls</code>；
              该模型不支持工具调用时返回空数组，不报错。
            </dd>
          </div>
          <div>
            <dt className="font-medium text-ink-900">多模态输入</dt>
            <dd className="mt-0.5">
              <code className="rounded bg-cream-100 px-1 font-mono text-[11px]">content</code>
              可传数组，元素形如{' '}
              <code className="rounded bg-cream-100 px-1 font-mono text-[11px]">
                {`{"type":"image_url","image_url":{"url":"..."}}`}
              </code>
              。仅目录标注支持图片输入的模型可用。
            </dd>
          </div>
        </dl>
      </section>
    </>
  );
}