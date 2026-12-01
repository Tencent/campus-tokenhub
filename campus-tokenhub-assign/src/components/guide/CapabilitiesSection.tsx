'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { buildAudioSnippets } from '@/lib/guide/audio-snippets';
import type { CapabilityGroup } from '@/lib/guide/capabilities';
import { renderCurl, renderNode, renderPython } from '@/lib/playground/snippets';
import { ToolSnippet } from './ToolSnippet';

/**
 * 「能力接口」层：把 WorkBuddy 接不了的模型（生图 / 向量 / 语音）落到实处。
 *
 * 每张卡给出接口地址、当前可用模型、该能力的三语言示例。
 * 空组由 `loadCapabilityGroups` 过滤掉，这里只管渲染。
 */

type LangTab = 'curl' | 'python' | 'node';

/** 示例请求体：与调试台/模型详情页保持同一形态，复制即可跑。 */
function sampleBodyFor(group: CapabilityGroup, modelId: string): Record<string, unknown> {
  switch (group.key) {
    case 'image':
      return { model: modelId, prompt: '一只在图书馆看书的橘猫，暖色插画风格', n: 1 };
    case 'embedding':
      return { model: modelId, input: ['学校的 AI 平台怎么用？', '如何申请 API Key？'] };
    case 'tts':
      return { model: modelId, input: '你好，这里是学校 AI 平台。', voice: 'alloy' };
    case 'asr':
      return { model: modelId };
  }
}

function CapabilityCard({
  group,
  apiKey,
  proxyBase,
}: {
  group: CapabilityGroup;
  apiKey: string | null;
  proxyBase: string;
}) {
  const [modelId, setModelId] = useState(group.models[0]?.id ?? '');
  const [lang, setLang] = useState<LangTab>('curl');

  const effectiveModelId = modelId || group.models[0]?.id || 'your-model-id';

  const tabs = useMemo(() => {
    // 音频两条接口有专属片段：snippets.ts 对它们会生成必错的代码
    // （ASR 硬写 application/json、TTS 按 dict 解析二进制响应）
    if (group.key === 'tts' || group.key === 'asr') {
      const snippets =
        group.key === 'tts'
          ? buildAudioSnippets('tts', {
              baseUrl: proxyBase,
              apiKey,
              modelId: effectiveModelId,
              text: '你好，这里是学校 AI 平台。',
              voice: 'alloy',
            })
          : buildAudioSnippets('asr', {
              baseUrl: proxyBase,
              apiKey,
              modelId: effectiveModelId,
              filePath: './audio.mp3',
            });
      return snippets.map((item) => ({ key: item.tab, label: item.label, code: item.code }));
    }

    const input = {
      baseUrl: proxyBase,
      path: group.path,
      body: sampleBodyFor(group, effectiveModelId),
      apiKey,
    };
    return [
      { key: 'curl' as const, label: 'cURL', code: renderCurl(input) },
      { key: 'python' as const, label: 'Python', code: renderPython(input) },
      { key: 'node' as const, label: 'Node.js', code: renderNode(input) },
    ];
  }, [apiKey, effectiveModelId, group, proxyBase]);

  return (
    <section className="rounded-card border border-line bg-white p-6 shadow-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-ink-900">{group.label}</h2>
          <p className="mt-0.5 text-[11px] text-ink-500">{group.hint}</p>
        </div>
        <span className="text-[11px] text-ink-500">{group.models.length} 个可用模型</span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <code className="rounded-control border border-line bg-cream-100 px-2.5 py-1.5 font-mono text-xs text-ink-900">
          POST {group.path}
        </code>
        {group.bodyKind === 'multipart' ? (
          <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
            multipart/form-data，不是 JSON
          </span>
        ) : null}
      </div>

      <p className="mt-2 text-[11px] leading-relaxed text-ink-500">{group.params}</p>

      <div className="mt-3 flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
        <span className="text-xs font-medium text-ink-700">模型</span>
        {group.models.length > 1 ? (
          <select
            value={modelId}
            onChange={(event) => setModelId(event.target.value)}
            aria-label={`${group.label}的模型`}
            className="min-w-0 flex-1 rounded-control border border-line bg-white px-3 py-1.5 font-mono text-xs text-ink-900 outline-none focus:border-brand-orange focus:ring-4 focus:ring-brand-orange/15"
          >
            {group.models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.id}
                {model.name !== model.id ? `（${model.name}）` : ''}
              </option>
            ))}
          </select>
        ) : (
          <code className="min-w-0 flex-1 rounded-control border border-line bg-cream-100 px-3 py-1.5 font-mono text-xs text-ink-900">
            {group.models[0]?.id}
          </code>
        )}
        <Link
          href={`/models/${encodeURIComponent(effectiveModelId)}`}
          className="shrink-0 text-[11px] font-medium text-brand-link hover:underline"
        >
          查看模型详情
        </Link>
      </div>

      <div className="mt-3">
        <ToolSnippet
          tabs={tabs}
          active={lang}
          onChange={setLang}
          hint={
            group.key === 'asr'
              ? '语音识别用 multipart 表单上传文件，不要设 Content-Type，让客户端自动生成 boundary。'
              : group.key === 'tts'
                ? '语音合成返回二进制音频流，示例已写入文件；直接打印会得到乱码。'
                : undefined
          }
        />
      </div>
    </section>
  );
}

export function CapabilitiesSection({
  groups,
  apiKey,
  proxyBase,
}: {
  groups: CapabilityGroup[];
  apiKey: string | null;
  proxyBase: string;
}) {
  if (groups.length === 0) {
    return (
      <section className="rounded-card border border-line bg-white p-6 shadow-card">
        <h2 className="text-sm font-semibold text-ink-900">暂无可用能力模型</h2>
        <p className="mt-2 text-xs leading-relaxed text-ink-600">
          当前目录里没有生图、向量嵌入或语音类模型。请联系管理员导入，或在
          <Link href="/models" className="mx-1 font-medium text-brand-link hover:underline">
            模型集市
          </Link>
          确认上架情况。
        </p>
        <p className="mt-2 text-[11px] leading-relaxed text-ink-500">
          若刚导入模型，目录有约 1 分钟缓存，稍后刷新即可看到。
        </p>
      </section>
    );
  }

  return (
    <>
      {groups.map((group) => (
        <CapabilityCard key={group.key} group={group} apiKey={apiKey} proxyBase={proxyBase} />
      ))}
    </>
  );
}