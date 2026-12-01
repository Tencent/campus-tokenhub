'use client';

import { CopyButton } from '@/components/ui/CopyButton';

/**
 * 代码块 + 语言切换 + 复制。
 *
 * 刻意保持无状态（选中 tab 由调用方持有）：同一个 section 里可能有多张卡片，
 * 每张卡各自记住自己的语言选择更符合直觉；把状态提到 section 会让
 * 「切到第二张卡时语言跳回首项」这种意外行为变得难以解释。
 */

export type SnippetTab<T extends string> = {
  key: T;
  label: string;
  code: string;
  /** 这份片段对应的文件名或环境，如 `~/.codex/config.toml`、`macOS / Linux` */
  caption?: string;
};

export function ToolSnippet<T extends string>({
  tabs,
  active,
  onChange,
  title,
  hint,
  /** 片段内容可复制但含真实 Key 时提示用户 */
  sensitive = false,
}: {
  tabs: readonly SnippetTab<T>[];
  active: T;
  onChange: (key: T) => void;
  title?: string;
  hint?: string;
  sensitive?: boolean;
}) {
  const current = tabs.find((tab) => tab.key === active) ?? tabs[0];
  if (!current) return null;

  return (
    <div className="rounded-control border border-line">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
        <div className="min-w-0">
          {title ? <div className="text-xs font-medium text-ink-900">{title}</div> : null}
          {current.caption ? (
            <div className="truncate font-mono text-[11px] text-ink-500">{current.caption}</div>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {tabs.length > 1 ? (
            <div className="flex gap-1 rounded-full bg-cream-100 p-1">
              {tabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => onChange(tab.key)}
                  aria-pressed={tab.key === active}
                  className={`rounded-full px-2.5 py-0.5 text-[11px] transition ${
                    tab.key === active
                      ? 'bg-ink-900 font-medium text-white shadow-card'
                      : 'text-ink-500 hover:text-ink-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          ) : null}
          <CopyButton value={current.code} label="复制" />
        </div>
      </div>

      <pre className="scroll-x rounded-b-control bg-ink-900 p-3 text-[11px] leading-relaxed text-slate-100">
        <code>{current.code}</code>
      </pre>

      {hint ? (
        <p className="border-t border-line px-3 py-1.5 text-[11px] leading-relaxed text-ink-500">{hint}</p>
      ) : null}
      {sensitive ? (
        <p className="border-t border-line px-3 py-1.5 text-[11px] leading-relaxed text-ink-500">
          片段已包含你的 API Key，请勿转交他人使用。
        </p>
      ) : null}
    </div>
  );
}