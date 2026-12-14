/**
 * 门户壳层（客户端）：模式按当前路径推导。
 *
 * 这是「侧边栏丢失 / 重复」的正面修复点：layout 在子路由间不重新渲染，
 * 所以壳层的模式必须来自 `usePathname()`，跳转后立即跟上，而不是沿用上一次渲染的结果。
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { PortalMode } from '@/lib/portal/modes';

const state = vi.hoisted(() => ({
  pathname: '/members',
  sidebar: null as Record<string, unknown> | null,
  topBar: null as Record<string, unknown> | null,
}));

vi.mock('next/navigation', () => ({ usePathname: () => state.pathname }));

vi.mock('@/components/portal/Sidebar', () => ({
  Sidebar: (props: Record<string, unknown>) => {
    state.sidebar = props;
    return null;
  },
}));

vi.mock('@/components/portal/TopBar', () => ({
  TopBar: (props: Record<string, unknown>) => {
    state.topBar = props;
    return null;
  },
}));

vi.mock('@/components/portal/NavigationProgress', () => ({ NavigationProgress: () => null }));
vi.mock('@/components/portal/VisitTracker', () => ({ VisitTracker: () => null }));

import { PortalShell, type PortalShellProps } from '@/components/portal/PortalShell';

const BASE: Omit<PortalShellProps, 'children' | 'preference'> = {
  modes: { assignEnabled: true, memberEnabled: true, defaultMode: 'assign' },
  memberReady: true,
  isAdmin: true,
  showSetup: true,
  adminBase: null,
  schoolName: '测试大学',
  logoUrl: '',
  userName: '张三',
  userSub: '100051:10131002',
  canChangePassword: false,
  accountStatus: 'active',
  activityEnabled: false,
};

function render(
  pathname: string,
  preference: PortalMode | null = null,
  overrides: Partial<PortalShellProps> = {},
): void {
  state.pathname = pathname;
  state.sidebar = null;
  state.topBar = null;
  renderToString(
    createElement(PortalShell, {
      ...BASE,
      ...overrides,
      preference,
      children: createElement('div', null, '正文'),
    }),
  );
}

describe('PortalShell', () => {
  it('成员页用成员导航，且不展示账户状态与初始化入口', () => {
    render('/members/review');

    expect(state.sidebar?.mode).toBe('member');
    expect(state.sidebar?.showSetup).toBe(false);
    expect(state.topBar?.currentMode).toBe('member');
    expect(state.topBar?.accountStatus).toBeNull();
  });

  it('采买页用采买导航，保留初始化入口与账户状态', () => {
    render('/overview');

    expect(state.sidebar?.mode).toBe('assign');
    expect(state.sidebar?.showSetup).toBe(true);
    expect(state.topBar?.currentMode).toBe('assign');
    expect(state.topBar?.accountStatus).toBe('active');
  });

  it('共享页跟随偏好模式', () => {
    render('/settings/admins', 'member');
    expect(state.sidebar?.mode).toBe('member');

    render('/settings/admins', null);
    expect(state.sidebar?.mode).toBe('assign');
  });

  it('路径带部署前缀时先剥前缀再判模式', () => {
    const original = process.env.NEXT_PUBLIC_PORTAL_BASE_PATH;
    process.env.NEXT_PUBLIC_PORTAL_BASE_PATH = '/tokenhub/portal';

    try {
      render('/tokenhub/portal/members/guide');
      expect(state.sidebar?.mode).toBe('member');

      render('/tokenhub/portal/settings/admins');
      // 共享页：没有偏好时回落到默认模式
      expect(state.sidebar?.mode).toBe('assign');
    } finally {
      if (original === undefined) delete process.env.NEXT_PUBLIC_PORTAL_BASE_PATH;
      else process.env.NEXT_PUBLIC_PORTAL_BASE_PATH = original;
    }
  });

  it('把改密入口开关原样透传给侧边栏', () => {
    render('/overview', null, { canChangePassword: true });
    expect(state.sidebar?.canChangePassword).toBe(true);

    render('/overview');
    expect(state.sidebar?.canChangePassword).toBe(false);
  });
});
