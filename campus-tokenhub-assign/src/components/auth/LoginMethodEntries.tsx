'use client';

/**
 * 多登录方式并存时的入口选择。
 *
 * 启用了几种方式就露出几个入口（统一身份认证的每种协议各一个 + 账号密码）：
 * 每个入口是一张并排卡片（图标 + 标题 + 一句话说明），点哪张卡片就显示哪一侧的登录面板。
 *
 * - 未选中的一侧只隐藏、不卸载：已输入的账号口令、已加载的企微二维码在来回切换后仍在；
 * - 面板在第一次被选中时才挂载：默认走统一身份认证时，不会因为打开登录页就先去请求企微二维码接口；
 * - 各入口的面板由服务端渲染好传进来，这里只决定显示谁，不重复实现任何登录逻辑。
 */

import { useState, type KeyboardEvent, type ReactNode } from 'react';

export type LoginMethodEntry = {
  /** 入口唯一键（协议名或 `local`），同时用于 tab / panel 的 id */
  key: string;
  title: string;
  hint: string;
  icon: 'shield' | 'lock' | 'qr';
  /** 该入口的登录面板（服务端渲染好的节点） */
  panel: ReactNode;
};

export type LoginMethodEntriesProps = {
  entries: readonly LoginMethodEntry[];
  /** 默认选中的入口键；缺省取第一个 */
  defaultKey?: string;
};

function tabId(key: string): string {
  return `login-tab-${key}`;
}

function panelId(key: string): string {
  return `login-panel-${key}`;
}

/** 统一身份认证：盾牌 + 对勾，表示「学校已核验的身份」 */
function ShieldGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M9 2.2l5.6 2.1v4.3c0 3.2-2.2 5.6-5.6 6.9-3.4-1.3-5.6-3.7-5.6-6.9V4.3L9 2.2z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M6.6 8.9l1.7 1.7 3.1-3.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 账号密码：锁，表示「口令登录」 */
function LockGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
      <rect
        x="3.8"
        y="7.8"
        width="10.4"
        height="7.4"
        rx="1.8"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M6.2 7.8V5.9a2.8 2.8 0 015.6 0v1.9"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 企业微信扫码：四个定位角 + 中间一块 */
function QrGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M3 6.4V4.6c0-.9.7-1.6 1.6-1.6h1.8M11.6 3h1.8c.9 0 1.6.7 1.6 1.6v1.8M15 11.6v1.8c0 .9-.7 1.6-1.6 1.6h-1.8M6.4 15H4.6c-.9 0-1.6-.7-1.6-1.6v-1.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <rect
        x="6.6"
        y="6.6"
        width="4.8"
        height="4.8"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

function EntryIcon({ icon }: { icon: LoginMethodEntry['icon'] }) {
  if (icon === 'lock') return <LockGlyph />;
  if (icon === 'qr') return <QrGlyph />;
  return <ShieldGlyph />;
}

export function LoginMethodEntries({ entries, defaultKey }: LoginMethodEntriesProps) {
  const keys = entries.map((entry) => entry.key);
  const initial = defaultKey && keys.includes(defaultKey) ? defaultKey : (keys[0] ?? '');
  const [selected, setSelected] = useState(initial);
  /** 面板第一次被选中才挂载：避免默认走某个入口时顺带把其它入口的接口也打一遍 */
  const [visited, setVisited] = useState<Record<string, boolean>>({ [initial]: true });

  const choose = (key: string) => {
    setSelected(key);
    setVisited((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  // 左右方向键在入口之间切换，焦点跟着选中项走（roving tabindex）
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (keys.length < 2) return;
    event.preventDefault();
    const index = keys.indexOf(selected);
    const step = event.key === 'ArrowRight' ? 1 : keys.length - 1;
    const next = keys[(index + step) % keys.length];
    choose(next);
    document.getElementById(tabId(next))?.focus();
  };

  if (entries.length === 0) return null;

  return (
    <div>
      <div
        role="tablist"
        aria-label="选择登录方式"
        onKeyDown={onKeyDown}
        className="mt-6 grid gap-3 sm:grid-cols-2"
      >
        {entries.map((entry) => {
          const active = selected === entry.key;
          return (
            <button
              key={entry.key}
              type="button"
              role="tab"
              id={tabId(entry.key)}
              aria-selected={active}
              aria-controls={panelId(entry.key)}
              tabIndex={active ? 0 : -1}
              onClick={() => choose(entry.key)}
              className={`flex items-start gap-3 rounded-control border px-4 py-3.5 text-left transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-orange/20 ${
                active
                  ? 'border-brand-orange bg-brand-orange-soft ring-2 ring-brand-orange/25'
                  : 'border-line bg-white hover:border-ink-300'
              }`}
            >
              <span
                aria-hidden
                className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] ${
                  active ? 'bg-white text-brand-link' : 'bg-cream text-ink-500'
                }`}
              >
                <EntryIcon icon={entry.icon} />
              </span>
              <span className="min-w-0">
                <span className="block text-[15px] font-semibold text-ink-900">{entry.title}</span>
                <span className="mt-0.5 block text-[12.5px] leading-5 text-ink-600">
                  {entry.hint}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {/* 面板本身不带外边距：内部节点自带间距，单一入口时复用同一份节点不会多出一段空白 */}
      {entries.map((entry) => (
        <div
          key={entry.key}
          role="tabpanel"
          id={panelId(entry.key)}
          aria-labelledby={tabId(entry.key)}
          className={selected === entry.key ? '' : 'hidden'}
        >
          {visited[entry.key] ? entry.panel : null}
        </div>
      ))}
    </div>
  );
}
