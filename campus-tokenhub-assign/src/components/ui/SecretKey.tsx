'use client';

import { useState } from 'react';
import { CopyButton } from './CopyButton';

/**
 * 密钥展示的统一组件。
 *
 * 默认只显示脱敏值，点「显示」才把明文放进页面（仅内存，不落 localStorage），
 * 复制也走同一个获取入口。这样四个展示位（概览 / 接入指南 / 模型详情 / 调试台）
 * 的口径一致，不会出现「页面写着脱敏、一按复制就是明文」的假脱敏。
 */

/** 与 `lib/gateway/keys.ts` 的 `maskGatewayKey` 同口径：前 12 + 8 个点 + 末 4 位 */
export function maskSecret(value: string | null | undefined): string {
  const text = (value ?? '').trim();
  if (!text) return '';
  if (text.length <= 16) return `${text.slice(0, 4)}••••`;
  return `${text.slice(0, 12)}••••••••${text.slice(-4)}`;
}

export function SecretKey({
  masked,
  value = null,
  resolveValue,
  className = '',
}: {
  /** 默认展示的脱敏串（服务端已算好时直接传） */
  masked: string;
  /** 明文已在本页内存里时直接传（如接入指南从 /api/portal/key 取过） */
  value?: string | null;
  /** 明文不在页面里时按需取（如概览页只在点显示/复制时请求一次） */
  resolveValue?: () => Promise<string>;
  className?: string;
}) {
  const [revealed, setRevealed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** 取明文（不改变「是否显示」）——复制不该顺带把密钥摊在屏幕上 */
  async function getPlain(): Promise<string> {
    if (revealed) return revealed;
    if (value) return value;
    if (!resolveValue) throw new Error('无法获取密钥');
    return resolveValue();
  }

  async function toggle(): Promise<void> {
    setError(null);
    if (revealed) {
      setRevealed(null);
      return;
    }
    setBusy(true);
    try {
      setRevealed(await getPlain());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '读取密钥失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`flex min-w-0 flex-col gap-1 ${className}`}>
      <div className="flex min-w-0 items-center gap-2">
        <code className="scroll-x min-w-0 flex-1 truncate rounded-control border border-line bg-cream-100 px-3 py-2 font-mono text-xs text-ink-900">
          {revealed ?? masked}
        </code>
        <button
          type="button"
          onClick={() => void toggle()}
          disabled={busy}
          aria-pressed={revealed !== null}
          className="shrink-0 rounded-full border border-line bg-white px-2.5 py-1 text-xs text-ink-700 transition hover:border-ink-300 hover:text-ink-900 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? '读取中…' : revealed ? '隐藏' : '显示'}
        </button>
        <CopyButton
          resolveValue={async () => {
            try {
              return await getPlain();
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : '读取密钥失败');
              throw cause;
            }
          }}
          label="复制"
        />
      </div>
      {error && (
        <p role="alert" className="text-[11px] leading-4 text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
