'use client';

import { usePathname } from 'next/navigation';
import type { PortalMode, PortalModes } from '@/lib/portal/modes';
import { ModeSwitch } from './ModeSwitch';

/** 路由 → 顶栏标题。子路由（如 /models/xxx）回退到首个匹配的段。 */
const TITLES: { match: string; title: string }[] = [
  { match: '/overview', title: '我的算力' },
  { match: '/models/', title: '模型详情' },
  { match: '/models', title: '模型集市' },
  { match: '/dashboard', title: '数据看板' },
  { match: '/guide', title: '接入指南' },
  { match: '/playground', title: '在线调试台' },
  { match: '/members/review', title: '成员审核' },
  { match: '/members/guide', title: '使用指引' },
  { match: '/members', title: '成员账号' },
  { match: '/settings/admins', title: '管理员' },
  { match: '/settings', title: '系统设置' },
  { match: '/setup', title: '初始化' },
];

function resolveTitle(pathname: string): string {
  const hit = TITLES.find((item) => pathname === item.match || pathname.startsWith(item.match));
  return hit?.title ?? '门户';
}

/**
 * 账户状态：只在异常时提示。
 *
 * 网关 status 为 active 是进入门户的前提，顶栏再挂一个「已开通」恒亮标签只是噪音，
 * 所以正常态不渲染；停用（或其他异常状态）才给红色提示。
 */
function AccountBadge({ status }: { status: string | null }) {
  if (!status || status === 'active') return null;
  return (
    <span className="flex h-6 items-center gap-1.5 rounded-[4px] bg-[#FDECEA] px-2 text-xs font-medium text-[#D93B2B]">
      <span aria-hidden className="h-1.5 w-1.5 rounded-[3px] bg-[#D93B2B]" />
      已停用
    </span>
  );
}

export function TopBar({
  accountStatus,
  currentMode,
  modes,
  memberReady = false,
}: {
  accountStatus: string | null;
  /** 当前模式（服务端按路径 + 偏好算好）；缺席时只渲染标题与账户状态 */
  currentMode?: PortalMode;
  /** 模式开关配置；与 currentMode 一起提供时才可能渲染切换器 */
  modes?: PortalModes;
  /** 成员账号功能是否可用；组 6 接入真实判定，本组由布局传入占位值 */
  memberReady?: boolean;
}) {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-line bg-white px-6">
      <h1 className="ml-12 truncate text-[15px] font-semibold leading-6 text-ink-900 md:ml-0">{resolveTitle(pathname)}</h1>

      <div className="flex shrink-0 items-center gap-3">
        {currentMode && modes ? (
          <ModeSwitch currentMode={currentMode} modes={modes} memberReady={memberReady} />
        ) : null}
        <AccountBadge status={accountStatus} />
      </div>
    </header>
  );
}
