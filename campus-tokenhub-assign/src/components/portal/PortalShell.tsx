'use client';

/**
 * 门户壳层（侧边栏 + 顶栏）：全站唯一一份。
 *
 * 为什么放在客户端算模式：App Router 的 layout 在同一 layout 的子路由之间**不会重新渲染**，
 * 而壳层的内容取决于当前路径（`/members/**` 与采买页的模式不同）。把这种路径依赖留在
 * 服务端 layout 里，软导航后会沿用上一次渲染的布局：
 * - 从成员页跳到 `/settings/admins`：成员子树的 layout 只返回 children，切过去整页没有侧边栏；
 * - 从采买页跳到 `/members/**`：外层壳层没被替换，叠加成员壳层 → 两个侧边栏。
 * 所以布局只接收「与路径无关」的服务端数据，模式由 `usePathname()` 在客户端推导，
 * 任意一次跳转后壳层都能立即跟上。
 */

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { appPath } from '@/lib/paths';
import { resolveMode, stripBasePath, type PortalMode, type PortalModes } from '@/lib/portal/modes';
import { buildPortalChrome } from './chrome';
import { NavigationProgress } from './NavigationProgress';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { VisitTracker } from './VisitTracker';

export type PortalShellProps = {
  /** 两个模式的开关：切换器与导航子集都按它算 */
  modes: PortalModes;
  /** 上次所在模式（`portal_mode` Cookie）；只对共享页（`/settings`）生效 */
  preference: PortalMode | null;
  /** 成员账号功能是否可用 */
  memberReady: boolean;
  isAdmin: boolean;
  /** 初始化入口：只在采买模式的管理入口里出现 */
  showSetup: boolean;
  adminBase: string | null;
  schoolName: string;
  logoUrl: string;
  userName: string;
  userSub: string;
  /** 是否展示「修改密码」入口：账号密码登录的本地账号为 true */
  canChangePassword: boolean;
  /** 网关账户状态；成员模式不展示（成员页本来就不查网关） */
  accountStatus: string | null;
  /** 设置页「登录数据统计」开关 */
  activityEnabled: boolean;
  children: ReactNode;
};

export function PortalShell({
  modes,
  preference,
  memberReady,
  isAdmin,
  showSetup,
  adminBase,
  schoolName,
  logoUrl,
  userName,
  userSub,
  canChangePassword,
  accountStatus,
  activityEnabled,
  children,
}: PortalShellProps) {
  const pathname = stripBasePath(usePathname() ?? '');
  const mode = resolveMode({ pathname, preference, modes });

  const chrome = buildPortalChrome({
    mode,
    modes,
    memberReady,
    isAdmin,
    // 成员侧没有初始化入口，即使服务端判定为管理员也不显示
    showSetup: mode === 'assign' ? showSetup : false,
    adminBase,
    schoolName,
    logoUrl,
    userName,
    userSub,
    canChangePassword,
    // 成员页不查网关：徽标在成员模式下恒不渲染，避免展示上一次采买页留下的旧状态
    accountStatus: mode === 'assign' ? accountStatus : null,
  });

  return (
    <div className="min-h-screen bg-cream">
      <NavigationProgress />
      {activityEnabled ? <VisitTracker endpoint={appPath('/api/portal/activity/visit')} /> : null}
      <Sidebar {...chrome.sidebar} />

      <div className="md:pl-[232px]">
        <TopBar {...chrome.topBar} />
        <main className="mx-auto w-full max-w-[1208px] px-6 py-6">{children}</main>
      </div>
    </div>
  );
}
