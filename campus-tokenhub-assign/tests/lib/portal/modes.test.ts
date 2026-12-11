import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MODE_ROUTES,
  SHARED_ROUTES,
  isModeEnabled,
  isSharedPath,
  modeForPath,
  modeHome,
  parseMode,
  resolveLandingMode,
  resolveMode,
  type PortalMode,
} from '@/lib/portal/modes';
import { MODE_COOKIE, buildModeCookie, readModePreference } from '@/lib/portal/mode-cookie';
import type { ModeConfig } from '@/lib/config/fields';

const BOTH: ModeConfig = { assignEnabled: true, memberEnabled: true, defaultMode: 'assign' };
const MEMBER_ONLY: ModeConfig = { assignEnabled: false, memberEnabled: true, defaultMode: 'member' };
const ASSIGN_ONLY: ModeConfig = { assignEnabled: true, memberEnabled: false, defaultMode: 'assign' };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('模式归属：由路径决定', () => {
  it('成员页面归 member（含子路径）', () => {
    expect(modeForPath('/members')).toBe('member');
    expect(modeForPath('/members/')).toBe('member');
    expect(modeForPath('/members/review')).toBe('member');
    expect(modeForPath('/members/applications/123')).toBe('member');
  });

  it('采买页面归 assign（含子路径）', () => {
    for (const path of [
      '/overview',
      '/models',
      '/models/gpt-4',
      '/playground',
      '/dashboard',
      '/guide',
      '/activities',
      '/setup',
    ]) {
      expect(modeForPath(path)).toBe('assign');
    }
  });

  it('按路径段匹配，同前缀的其它路径不被误判', () => {
    expect(modeForPath('/membership')).toBeNull();
    expect(modeForPath('/models-archive')).toBeNull();
    // 未登记路径由 resolveMode 回退 assign，而不是归入 member
    expect(resolveMode({ pathname: '/membership', preference: 'member', modes: BOTH })).toBe('assign');
  });

  it('共享页面不归任何模式，必须跟随偏好', () => {
    expect(isSharedPath('/settings')).toBe(true);
    expect(isSharedPath('/settings/admins')).toBe(true);
    expect(isSharedPath('/settings/branding')).toBe(true);
    expect(modeForPath('/settings')).toBeNull();
    expect(modeForPath('/settings/admins')).toBeNull();
  });

  it('MODE_ROUTES / SHARED_ROUTES 是只读常量，覆盖规格列出的全部路径', () => {
    expect(MODE_ROUTES.assign).toEqual([
      '/overview',
      '/models',
      '/playground',
      '/dashboard',
      '/guide',
      '/activities',
      '/setup',
    ]);
    expect(MODE_ROUTES.member).toEqual(['/members']);
    expect(SHARED_ROUTES).toEqual(['/settings', '/settings/admins']);
  });

  it('未登记路径回退 assign（不受偏好影响）', () => {
    expect(resolveMode({ pathname: '/unknown-page', preference: 'member', modes: BOTH })).toBe(
      'assign'
    );
    expect(resolveMode({ pathname: '/', preference: 'member', modes: BOTH })).toBe('assign');
    expect(resolveMode({ pathname: '', preference: 'member', modes: BOTH })).toBe('assign');
  });
});

describe('resolveMode：路径归属优先，共享页跟随偏好', () => {
  it('路径能确定模式时忽略偏好', () => {
    expect(resolveMode({ pathname: '/members/review', preference: 'assign', modes: BOTH })).toBe(
      'member'
    );
    expect(resolveMode({ pathname: '/overview', preference: 'member', modes: BOTH })).toBe('assign');
  });

  it('共享页按偏好模式渲染', () => {
    expect(resolveMode({ pathname: '/settings', preference: 'member', modes: BOTH })).toBe('member');
    expect(resolveMode({ pathname: '/settings/admins', preference: 'assign', modes: BOTH })).toBe(
      'assign'
    );
  });

  it('共享页没有偏好时落到 modeDefault', () => {
    expect(resolveMode({ pathname: '/settings', preference: null, modes: BOTH })).toBe('assign');
    expect(
      resolveMode({
        pathname: '/settings/admins',
        preference: null,
        modes: { ...BOTH, defaultMode: 'member' },
      })
    ).toBe('member');
  });

  it('共享页的偏好指向已关闭模式时回落到 modeDefault', () => {
    expect(resolveMode({ pathname: '/settings', preference: 'member', modes: ASSIGN_ONLY })).toBe(
      'assign'
    );
    expect(
      resolveMode({ pathname: '/settings', preference: 'assign', modes: MEMBER_ONLY })
    ).toBe('member');
  });

  it('偏好值非法时视为没有偏好', () => {
    expect(
      resolveMode({ pathname: '/settings', preference: 'invalid' as PortalMode, modes: BOTH })
    ).toBe('assign');
  });
});

describe('resolveLandingMode：Cookie → modeDefault → 唯一开启模式', () => {
  it('Cookie 指向已开启模式时优先', () => {
    expect(resolveLandingMode({ preference: 'member', modes: BOTH })).toBe('member');
    expect(resolveLandingMode({ preference: 'assign', modes: BOTH })).toBe('assign');
  });

  it('没有 Cookie 时用 modeDefault', () => {
    expect(resolveLandingMode({ preference: null, modes: BOTH })).toBe('assign');
    expect(resolveLandingMode({ preference: null, modes: { ...BOTH, defaultMode: 'member' } })).toBe(
      'member'
    );
  });

  it('Cookie 指向已关闭模式时回落到 modeDefault', () => {
    expect(resolveLandingMode({ preference: 'member', modes: ASSIGN_ONLY })).toBe('assign');
    expect(resolveLandingMode({ preference: 'assign', modes: MEMBER_ONLY })).toBe('member');
  });

  it('只有一种模式开启时直接落到该模式，不受 modeDefault 影响', () => {
    expect(
      resolveLandingMode({
        preference: null,
        modes: { assignEnabled: false, memberEnabled: true, defaultMode: 'assign' },
      })
    ).toBe('member');
    expect(
      resolveLandingMode({
        preference: null,
        modes: { assignEnabled: true, memberEnabled: false, defaultMode: 'member' },
      })
    ).toBe('assign');
  });

  it('非法偏好视为没有偏好', () => {
    expect(resolveLandingMode({ preference: 'nope', modes: BOTH })).toBe('assign');
  });
});

describe('模式工具函数', () => {
  it('modeHome 返回两种模式的首页', () => {
    expect(modeHome('assign')).toBe('/overview');
    expect(modeHome('member')).toBe('/members');
  });

  it('parseMode 只接受两个合法值', () => {
    expect(parseMode('assign')).toBe('assign');
    expect(parseMode(' member ')).toBe('member');
    expect(parseMode('MEMBER')).toBeNull();
    expect(parseMode('')).toBeNull();
    expect(parseMode(null)).toBeNull();
  });

  it('isModeEnabled 按配置开关判定', () => {
    expect(isModeEnabled('assign', BOTH)).toBe(true);
    expect(isModeEnabled('member', ASSIGN_ONLY)).toBe(false);
    expect(isModeEnabled('member', MEMBER_ONLY)).toBe(true);
  });
});

describe('portal_mode Cookie', () => {
  it('读取 Cookie 头里的偏好，忽略其它 Cookie', () => {
    expect(readModePreference(`a=1; ${MODE_COOKIE}=member; portal_session=x`)).toBe('member');
    expect(readModePreference(`a=1; ${MODE_COOKIE}=assign`)).toBe('assign');
    expect(readModePreference('a=1')).toBeNull();
    expect(readModePreference(`${MODE_COOKIE}=unknown`)).toBeNull();
    expect(readModePreference(null)).toBeNull();
  });

  it('构建的 Cookie 与会话 Cookie 同口径（HttpOnly / Lax / 配置的路径）', () => {
    vi.stubEnv('PORTAL_COOKIE_PATH', '/tokenhub');
    vi.stubEnv('COOKIE_SECURE', 'false');
    vi.stubEnv('SESSION_SECRET', 'mode-cookie-test-secret-32-chars-ok');
    vi.stubEnv('OCTAFUSE_ADMIN_BASE', 'http://gateway.test:8789');
    vi.stubEnv('OCTAFUSE_PROXY_BASE', 'http://gateway.test:8790');
    vi.stubEnv('OCTAFUSE_ADMIN_API_KEY', 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035');
    vi.stubEnv('OCTAFUSE_EXTERNAL_SYSTEM', 'campus-tokenhub');
    const cookie = buildModeCookie('member');

    expect(cookie.name).toBe(MODE_COOKIE);
    expect(cookie.value).toBe('member');
    expect(cookie.options.httpOnly).toBe(true);
    expect(cookie.options.sameSite).toBe('lax');
    expect(cookie.options.path).toBe('/tokenhub');
    expect(cookie.options.secure).toBe(false);
    expect(cookie.options.maxAge).toBeGreaterThan(0);
  });
});

describe('部署前缀（basePath）', () => {
  it('带前缀的服务端路径仍能识别模式', async () => {
    const prev = process.env.NEXT_PUBLIC_PORTAL_BASE_PATH;
    process.env.NEXT_PUBLIC_PORTAL_BASE_PATH = '/tokenhub/portal';
    try {
      const { modeForPath, stripBasePath } = await import('@/lib/portal/modes');
      expect(stripBasePath('/tokenhub/portal/members')).toBe('/members');
      expect(modeForPath('/tokenhub/portal/members')).toBe('member');
      expect(modeForPath('/tokenhub/portal/overview')).toBe('assign');
      expect(modeForPath('/tokenhub/portal/settings')).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.NEXT_PUBLIC_PORTAL_BASE_PATH;
      else process.env.NEXT_PUBLIC_PORTAL_BASE_PATH = prev;
    }
  });
});
