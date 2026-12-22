/**
 * 门户唯一壳层（layout 侧）。
 *
 * 回归的 bug：`(portal)/layout.tsx` 曾按请求头 pathname 决定「成员子树直接交给成员布局」，
 * 于是从成员页软导航到 `/settings/admins` 时外层 layout 不重新渲染，页面整页没有侧边栏；
 * 反方向还会出现两个侧边栏。现在 layout 只准备与会话相关的数据，
 * 模式与导航子集交给客户端 `PortalShell`，任何页面都只渲染一份壳层。
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

const captured = vi.hoisted(() => ({
  shell: null as Record<string, unknown> | null,
  shellCount: 0,
  pathname: '/members/review',
  cookie: 'portal_mode=member',
  /** 本次会话的登录方式：账号密码登录为 'local'，部署管理员为 'password'，SSO 会话不带该字段 */
  loginMethod: 'local' as 'password' | 'local' | undefined,
  sub: '100051:10131002',
  getUser: vi.fn(async () => ({ status: 'active', user_type: 'teacher' })),
}));

vi.mock('@/components/portal/PortalShell', () => ({
  PortalShell: (props: Record<string, unknown>) => {
    captured.shell = props;
    captured.shellCount += 1;
    return null;
  },
}));

vi.mock('next/headers', () => ({
  headers: async () => new Map([
    ['x-portal-pathname', captured.pathname],
    ['cookie', captured.cookie],
  ]),
}));

vi.mock('@/lib/gateway/users', () => ({ getUser: captured.getUser }));

vi.mock('@/lib/auth/current', () => ({
  requireCurrentSession: async () => ({
    sub: captured.sub,
    email: 'teacher@school.edu',
    name: '张三',
    octafuse_user_id: 'gw-1',
    ...(captured.loginMethod ? { login_method: captured.loginMethod } : {}),
  }),
}));

vi.mock('@/lib/auth/admin', () => ({ resolvePortalAdmin: async () => true }));

vi.mock('@/lib/onboarding/access', () => ({ canAccessSetup: async () => true }));

vi.mock('@/lib/config', () => ({
  getConfig: () => ({
    modes: { assignEnabled: true, memberEnabled: true, defaultMode: 'assign' },
    auth: { provider: 'local', loginMethods: ['local'] },
    portal: { adminPublicBaseUrl: '' },
  }),
}));

vi.mock('@/lib/config/branding', () => ({
  resolveBranding: () => ({ schoolName: '测试大学', logoUrl: '' }),
}));

vi.mock('@/lib/members/access', () => ({
  resolveModeAvailability: async () => ({ memberReady: true, switcherVisible: true }),
}));

vi.mock('@/lib/portal/mode-guard', () => ({
  redirectIfModeDisabled: vi.fn(),
  assertModeEnabled: vi.fn(),
}));

vi.mock('@/lib/activity/enabled', () => ({ isActivityEnabled: async () => false }));

vi.mock('@/lib/portal/display-user', () => ({ displayUserName: () => '张三' }));

import PortalLayout from '@/app/(portal)/layout';

async function renderLayout(): Promise<void> {
  captured.shell = null;
  captured.shellCount = 0;
  renderToString(await PortalLayout({ children: createElement('div', null, '正文') }));
}

describe('门户壳层 layout', () => {
  it('成员页也走同一个壳层，不再返回裸 children', async () => {
    captured.pathname = '/members/review';
    captured.getUser.mockClear();

    await renderLayout();

    expect(captured.shellCount).toBe(1);
    expect(captured.shell?.accountStatus).toBeNull();
  });

  it('成员页读取网关身份但不展示账户状态', async () => {
    captured.pathname = '/members';
    captured.getUser.mockClear();

    await renderLayout();

    expect(captured.getUser).toHaveBeenCalledTimes(1);
  });

  it('共享页照常查网关，并透传偏好模式给壳层', async () => {
    captured.pathname = '/settings/admins';
    captured.cookie = 'portal_mode=member';
    captured.getUser.mockClear();

    await renderLayout();

    expect(captured.shellCount).toBe(1);
    expect(captured.shell?.preference).toBe('member');
    expect(captured.shell?.accountStatus).toBe('active');
    expect(captured.getUser).toHaveBeenCalledTimes(1);
  });

  it('注入的路径带部署前缀时仍能识别成员子树', async () => {
    const original = process.env.PORTAL_BASE_PATH;
    process.env.PORTAL_BASE_PATH = '/tokenhub/portal';
    captured.pathname = '/tokenhub/portal/members/guide';
    captured.getUser.mockClear();

    try {
      await renderLayout();

      expect(captured.shellCount).toBe(1);
      expect(captured.getUser).toHaveBeenCalledTimes(1);
    } finally {
      if (original === undefined) delete process.env.PORTAL_BASE_PATH;
      else process.env.PORTAL_BASE_PATH = original;
    }
  });

  it('账号密码登录的本地账号展示改密入口', async () => {
    captured.pathname = '/overview';
    captured.loginMethod = 'local';
    captured.sub = 'school:2024001';

    await renderLayout();

    expect(captured.shell?.canChangePassword).toBe(true);
  });

  it('SSO 会话与切换到 SSO 后的旧本地会话都不展示改密入口', async () => {
    captured.pathname = '/overview';
    // SSO 会话不带 login_method：即使学校也开了账号密码方式，门户里也没有本地口令可改
    captured.loginMethod = undefined;
    captured.sub = 'school:2024001';

    await renderLayout();
    expect(captured.shell?.canChangePassword).toBe(false);

    captured.loginMethod = 'local';
    captured.sub = '100051:10131002';

    await renderLayout();
    expect(captured.shell?.canChangePassword).toBe(false);
  });

  it('部署管理员引导会话不放改密入口（凭据来自 env）', async () => {
    captured.pathname = '/overview';
    captured.loginMethod = 'password';
    captured.sub = 'local:admin';

    await renderLayout();

    expect(captured.shell?.canChangePassword).toBe(false);
  });
});
