/**
 * 已关闭模式的页面 / 接口拦截。
 *
 * 页面守卫与接口守卫共用 `isModeEnabled()` 与 `resolveLandingMode()`：
 * - 页面：跳落地模式首页；两模式都关时不跳（无合法首页，跳了会死循环）。
 * - 接口：403 `mode_disabled`。
 */
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/guard';
import { assertModeEnabled, modeFallbackHome, redirectIfModeDisabled } from '@/lib/portal/mode-guard';

const mocks = vi.hoisted(() => ({
  redirect: vi.fn((url: string): never => {
    throw new Error(`redirect:${url}`);
  }),
}));

vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));

const BOTH = { assignEnabled: true, memberEnabled: true, defaultMode: 'assign' } as const;
const ASSIGN_ONLY = { assignEnabled: true, memberEnabled: false, defaultMode: 'assign' } as const;
const MEMBER_ONLY = { assignEnabled: false, memberEnabled: true, defaultMode: 'member' } as const;
const NONE = { assignEnabled: false, memberEnabled: false, defaultMode: 'assign' } as const;

describe('redirectIfModeDisabled：页面拦截', () => {
  it('成员模式关闭时访问成员页 → 跳统一采买首页', () => {
    mocks.redirect.mockClear();
    expect(() => redirectIfModeDisabled('member', ASSIGN_ONLY)).toThrow('redirect:/overview');
    expect(mocks.redirect).toHaveBeenCalledWith('/overview');
  });

  it('采买模式关闭时访问采买页 → 跳成员首页', () => {
    mocks.redirect.mockClear();
    expect(() => redirectIfModeDisabled('assign', MEMBER_ONLY)).toThrow('redirect:/members');
    expect(mocks.redirect).toHaveBeenCalledWith('/members');
  });

  it('目标模式已开启时不动', () => {
    mocks.redirect.mockClear();
    expect(() => redirectIfModeDisabled('member', BOTH)).not.toThrow();
    expect(() => redirectIfModeDisabled('assign', BOTH)).not.toThrow();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it('两模式都关闭时不跳转，避免指向同样关闭的首页形成死循环', () => {
    mocks.redirect.mockClear();
    expect(modeFallbackHome(NONE)).toBeNull();
    expect(() => redirectIfModeDisabled('member', NONE)).not.toThrow();
    expect(() => redirectIfModeDisabled('assign', NONE)).not.toThrow();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});

describe('assertModeEnabled：接口拦截', () => {
  it('模式关闭时返回 403 mode_disabled', () => {
    let error: unknown;
    try {
      assertModeEnabled('member', ASSIGN_ONLY);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(403);
    expect((error as ApiError).code).toBe('mode_disabled');
  });

  it('模式开启时放行', () => {
    expect(() => assertModeEnabled('member', BOTH)).not.toThrow();
    expect(() => assertModeEnabled('assign', ASSIGN_ONLY)).not.toThrow();
  });
});
