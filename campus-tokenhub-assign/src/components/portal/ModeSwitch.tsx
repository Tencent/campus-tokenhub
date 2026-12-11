'use client';

import { useState } from 'react';
import { appPath } from '@/lib/paths';
import { PORTAL_MODE_META, modeHome, type PortalMode, type PortalModes } from '@/lib/portal/modes';

const MODE_ORDER: readonly PortalMode[] = ['assign', 'member'];

/** 请求根本没到服务端（断网、容器重启）时的哨兵值，用于和 HTTP 状态码区分。 */
const NETWORK_FAILURE = 0;

/** 失败提示按状态码分档：401 / 403 不是「再点一次」能解决的。 */
function failureText(status: number): string {
  if (status === 401) return '登录已过期，请重新登录';
  if (status === 403) return '来源校验失败，请检查访问域名';
  return '切换失败，请重试';
}

/**
 * 3xx 是否为「成功」。
 *
 * `redirect: 'manual'` 下浏览器把它折叠成不透明重定向响应
 * （`type === 'opaqueredirect'` / `status === 0` / `ok === false`），但仍有环境直接暴露
 * 原始 3xx；只按 `ok` 判断会把成功当失败。
 */
function isRedirected(response: Response): boolean {
  return response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400);
}

/**
 * 顶栏右上角的双段模式切换。
 *
 * 显隐由调用方传齐条件：两个模式都开启，且成员账号功能可用（`memberReady`）。
 * 本组件不自行判定成员可用性——那是组 6 的 `isMemberAccountConfigured()` 的职责。
 *
 * 用 `fetch` 提交而不是原生表单：同一页面里原生表单的导航型 POST 会被浏览器带上
 * `Origin: null`（Chrome 实测），门户写接口的同源校验会因此 403。
 */
export function ModeSwitch({
  currentMode,
  modes,
  memberReady,
}: {
  currentMode: PortalMode;
  modes: PortalModes;
  /** 成员账号功能是否可用；组 6 接入真实判定，本组由布局传入占位值 */
  memberReady: boolean;
}) {
  const [pendingMode, setPendingMode] = useState<PortalMode | null>(null);
  /** `null` = 没有失败；`NETWORK_FAILURE` = 请求没到服务端；其余是 HTTP 状态码。 */
  const [failureStatus, setFailureStatus] = useState<number | null>(null);

  async function switchTo(mode: PortalMode): Promise<void> {
    if (mode === currentMode || pendingMode) return;

    setPendingMode(mode);
    setFailureStatus(null);

    try {
      const response = await fetch(appPath('/api/portal/mode'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode }),
        // 不让浏览器跟随 303：跟随会白拉一份目标页 HTML，且新页面该由 router 接管
        redirect: 'manual',
      });

      if (!response.ok && !isRedirected(response)) {
        setFailureStatus(response.status);
        return;
      }

      // 必须整页跳转：客户端导航会复用外层 layout 的缓存结果
      //（成员子树那次返回的是「只有 children」，切回采买会整页没有侧边栏）。
      window.location.assign(appPath(modeHome(mode)));
    } catch {
      setFailureStatus(NETWORK_FAILURE);
    } finally {
      setPendingMode(null);
    }
  }

  // 提前返回必须放在所有 hooks 之后：条件调用 hook 会让 React 抛
  // "Rendered fewer hooks than expected" 并整块崩掉
  if (!(modes.assignEnabled && modes.memberEnabled && memberReady)) return null;

  return (
    <div className="flex items-center">
      <div
        role="group"
        aria-label="切换门户模式"
        className={`flex h-8 items-center gap-0.5 rounded-control border bg-cream-100 p-0.5 ${
          failureStatus !== null ? 'border-danger/60' : 'border-line'
        }`}
      >
        {MODE_ORDER.map((mode) => {
          const active = mode === currentMode;
          const busy = pendingMode === mode;
          return (
            <button
              key={mode}
              type="button"
              onClick={() => void switchTo(mode)}
              aria-current={active ? 'true' : undefined}
              aria-busy={busy || undefined}
              disabled={busy}
              title={PORTAL_MODE_META[mode].label}
              className={`h-7 min-w-[64px] rounded-[4px] px-2.5 text-xs font-medium transition disabled:cursor-wait ${
                active
                  ? 'bg-white text-ink-900 shadow-sm'
                  : 'text-ink-500 hover:bg-white/60 hover:text-ink-900'
              }`}
            >
              {PORTAL_MODE_META[mode].short}
            </button>
          );
        })}
      </div>
      {failureStatus !== null && (
        <span role="status" className="ml-2 whitespace-nowrap text-[11px] leading-4 text-danger">
          {failureText(failureStatus)}
        </span>
      )}
    </div>
  );
}
