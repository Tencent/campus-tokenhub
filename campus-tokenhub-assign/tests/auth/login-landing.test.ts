import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { resetConfigCache } from '@/lib/config';
import { resetPasswordRateLimit } from '@/lib/auth/password-rate-limit';
import {
  emptyOverlayStored,
  ensureConfigOverlayLoaded,
  resetOverlayForTests,
  setOverlayLoader,
} from '@/lib/config/overlay';
import { SESSION_COOKIE } from '@/lib/auth/session';
import {
  readSignedErrorDetail,
  resolveLoginErrorMessage,
  signErrorDetail,
} from '@/lib/auth/login-errors';
import { loginLandingHome, resolveLoginModePreference } from '@/lib/auth/login';
import type { ModeConfig } from '@/lib/config/fields';

/**
 * 登录页并集与默认落地（组 7.1）。
 *
 * - `error_detail` 只有签名有效且未过期时才展示，否则回落固定错误文案；
 * - 默认落地由 `resolveLandingMode()` 决定，登录页不再写死 `/overview`；
 * - 从共享页（`/settings`）登录不覆盖既有 `portal_mode`。
 */

const BOTH: ModeConfig = { assignEnabled: true, memberEnabled: true, defaultMode: 'assign' };
const MEMBER_ONLY: ModeConfig = { assignEnabled: false, memberEnabled: true, defaultMode: 'member' };
const ASSIGN_ONLY: ModeConfig = { assignEnabled: true, memberEnabled: false, defaultMode: 'assign' };

describe('签名 error_detail', () => {
  const SECRET = 'login-landing-test-secret-32-chars-ok';
  const NOW = Date.parse('2026-12-07T10:00:00Z');

  it('签名有效且未过期时优先展示', () => {
    const token = signErrorDetail('学校账号已被停用，请联系管理员', {
      secret: SECRET,
      now: NOW,
      ttlMs: 60_000,
    });

    expect(readSignedErrorDetail(token, { secret: SECRET, now: NOW + 1000 })).toBe(
      '学校账号已被停用，请联系管理员'
    );
    expect(
      resolveLoginErrorMessage({
        error: 'token_exchange_failed',
        errorDetail: token,
        secret: SECRET,
        now: NOW + 1000,
      })
    ).toBe('学校账号已被停用，请联系管理员');
  });

  it('伪造或过期 detail 回落固定文案', () => {
    const forged = signErrorDetail('伪造的失败原因', { secret: 'another-secret', now: NOW });
    const expired = signErrorDetail('已过期的失败原因', {
      secret: SECRET,
      now: NOW,
      ttlMs: 1000,
    });

    expect(readSignedErrorDetail(forged, { secret: SECRET, now: NOW })).toBeNull();
    expect(readSignedErrorDetail(expired, { secret: SECRET, now: NOW + 5000 })).toBeNull();

    const fixed = '与学校认证服务通信失败，请稍后重试。';
    expect(
      resolveLoginErrorMessage({
        error: 'token_exchange_failed',
        errorDetail: forged,
        secret: SECRET,
        now: NOW,
      })
    ).toBe(fixed);
    expect(
      resolveLoginErrorMessage({
        error: 'token_exchange_failed',
        errorDetail: expired,
        secret: SECRET,
        now: NOW + 5000,
      })
    ).toBe(fixed);
  });

  it('没有错误码时，伪造 detail 不会渲染任何文案', () => {
    expect(
      resolveLoginErrorMessage({
        error: null,
        errorDetail: 'not-a-token',
        secret: SECRET,
        now: NOW,
      })
    ).toBeNull();
  });
});

describe('默认落地', () => {
  it('按 resolveLandingMode()：偏好优先，失效回落默认，再退唯一开启模式', () => {
    expect(loginLandingHome({ cookie: 'portal_mode=member', modes: BOTH })).toBe('/members');
    expect(loginLandingHome({ cookie: 'portal_mode=assign', modes: BOTH })).toBe('/overview');
    expect(loginLandingHome({ cookie: null, modes: BOTH })).toBe('/overview');

    // 偏好指向已关闭模式：回落 mode_default
    expect(loginLandingHome({ cookie: 'portal_mode=member', modes: ASSIGN_ONLY })).toBe(
      '/overview'
    );
    // 只有成员模式：不受 mode_default 影响
    expect(loginLandingHome({ cookie: null, modes: MEMBER_ONLY })).toBe('/members');
  });
});

describe('登录成功写偏好', () => {
  it('非共享页登录按目标路径写入对应模式', () => {
    expect(
      resolveLoginModePreference({ next: '/members', cookie: null, modes: BOTH })
    ).toEqual({ mode: 'member', persist: true });
    expect(
      resolveLoginModePreference({ next: '/overview', cookie: null, modes: BOTH })
    ).toEqual({ mode: 'assign', persist: true });
  });

  it('从共享页登录保留既有 portal_mode，不覆盖', () => {
    expect(
      resolveLoginModePreference({
        next: '/settings',
        cookie: 'portal_mode=member',
        modes: BOTH,
      })
    ).toEqual({ mode: 'member', persist: false });
  });

  it('共享页偏好已失效时按落地模式纠正', () => {
    expect(
      resolveLoginModePreference({
        next: '/settings',
        cookie: 'portal_mode=member',
        modes: ASSIGN_ONLY,
      })
    ).toEqual({ mode: 'assign', persist: true });
  });
});

const SECRET = 'login-landing-route-secret-32-chars';
const BASE_ENV: Record<string, string> = {
  OCTAFUSE_ADMIN_BASE: 'http://gateway.test:8789',
  OCTAFUSE_PROXY_BASE: 'http://gateway.test:8790',
  OCTAFUSE_ADMIN_API_KEY: 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035',
  OCTAFUSE_EXTERNAL_SYSTEM: 'campus-tokenhub',
  SESSION_SECRET: SECRET,
  PORTAL_ADMIN_USERNAME: 'ops-admin',
  PORTAL_ADMIN_PASSWORD: 'bootstrap-password-1234',
  PORTAL_COOKIE_PATH: '/tokenhub',
};
const original = { ...process.env };

async function applyEnv(): Promise<void> {
  process.env = { ...original, ...BASE_ENV };
  resetConfigCache();
  resetOverlayForTests();
  setOverlayLoader(async () => emptyOverlayStored());
  await ensureConfigOverlayLoaded(1000);
}

function passwordRequest(fields: Record<string, string>, cookie?: string): NextRequest {
  const headers: Record<string, string> = {
    host: 'portal.test',
    'content-type': 'application/x-www-form-urlencoded',
  };
  if (cookie) headers.cookie = cookie;
  return new NextRequest('http://portal.test/api/auth/password', {
    method: 'POST',
    headers,
    body: new URLSearchParams(fields).toString(),
  });
}

async function postPassword(
  fields: Record<string, string>,
  cookie?: string
): Promise<Response> {
  const { POST } = await import('@/app/api/auth/password/route');
  return POST(passwordRequest(fields, cookie));
}

const GOOD = { username: 'ops-admin', password: 'bootstrap-password-1234' };

beforeEach(async () => {
  await applyEnv();
  resetPasswordRateLimit();
});

afterEach(() => {
  process.env = { ...original };
  resetConfigCache();
  resetPasswordRateLimit();
});

describe('账密登录成功写 portal_mode', () => {
  it('落到成员页时写入 member', async () => {
    const response = await postPassword({ ...GOOD, next: '/members' });
    const cookie = response.headers.get('set-cookie') ?? '';

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('http://portal.test/members');
    expect(cookie).toContain('portal_mode=member');
    expect(cookie).toContain('Path=/tokenhub');
    expect(cookie).toContain(SESSION_COOKIE);
  });

  it('从共享页登录不覆盖既有偏好', async () => {
    const response = await postPassword({ ...GOOD, next: '/settings' }, 'portal_mode=member');
    const cookie = response.headers.get('set-cookie') ?? '';

    expect(response.status).toBe(303);
    expect(cookie).toContain(SESSION_COOKIE);
    expect(cookie).not.toContain('portal_mode=');
  });
});
