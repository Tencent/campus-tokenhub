import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { resetConfigCache } from '@/lib/config';
import { signSession } from '@/lib/auth/session';

const SESSION_SECRET = 'portal-mode-test-secret-32-chars-ok';

const baseEnv = {
  OCTAFUSE_ADMIN_BASE: 'http://gateway.test:8789',
  OCTAFUSE_PROXY_BASE: 'http://gateway.test:8790',
  OCTAFUSE_ADMIN_API_KEY: 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035',
  OCTAFUSE_EXTERNAL_SYSTEM: 'campus-tokenhub',
  SESSION_SECRET,
  PUBLIC_BASE_URL: '',
  PORTAL_COOKIE_PATH: '/tokenhub',
  COOKIE_SECURE: 'false',
};

beforeEach(() => {
  for (const [key, value] of Object.entries(baseEnv)) vi.stubEnv(key, value);
  vi.stubEnv('PORTAL_DATABASE_URL', '');
  resetConfigCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetConfigCache();
});

async function sessionCookie(): Promise<string> {
  const token = await signSession(
    {
      sub: 'student-1',
      email: 'a@school.edu',
      name: '张三',
      octafuseUserId: 'gw-1',
    },
    { secret: SESSION_SECRET }
  );
  return `portal_session=${token}`;
}

function makeRequest(init: {
  method?: string;
  cookie?: string;
  origin?: string | null;
  body?: string;
  contentType?: string;
}): NextRequest {
  const headers: Record<string, string> = {
    host: 'portal.test',
    'content-type': init.contentType ?? 'application/json',
  };
  if (init.origin !== null) headers.origin = init.origin ?? 'http://portal.test';
  if (init.cookie) headers.cookie = init.cookie;

  return new NextRequest('http://portal.test/api/portal/mode', {
    method: init.method ?? 'POST',
    headers,
    body: init.body,
  });
}

describe('POST /api/portal/mode', () => {
  it('合法模式：写 portal_mode Cookie 并 303 到目标模式首页', async () => {
    const response = await fetchMode({ mode: 'member', cookie: await sessionCookie() });

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('http://portal.test/members');

    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toContain('portal_mode=member');
    expect(cookie).toContain('Path=/tokenhub');
    expect(cookie).toContain('HttpOnly');
    expect(cookie.toLowerCase()).toContain('samesite=lax');
    expect(cookie).toContain('Max-Age=');
  });

  it('切回统一采买：303 到 /overview', async () => {
    const response = await fetchMode({ mode: 'assign', cookie: await sessionCookie() });

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('http://portal.test/overview');
    expect(response.headers.get('set-cookie') ?? '').toContain('portal_mode=assign');
  });

  it('非法模式返回 400，且不写 Cookie', async () => {
    const response = await fetchMode({ mode: 'unknown', cookie: await sessionCookie() });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: 'invalid_mode' });
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('缺少模式参数返回 400', async () => {
    const response = await fetchMode({ body: '{}', cookie: await sessionCookie() });

    expect(response.status).toBe(400);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('未登录返回 401，且不写 Cookie', async () => {
    const response = await fetchMode({ mode: 'member' });

    expect(response.status).toBe(401);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('跨源返回 403，且不写 Cookie', async () => {
    const response = await fetchMode({
      mode: 'member',
      cookie: await sessionCookie(),
      origin: 'http://evil.example',
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: 'origin_mismatch' });
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('兼容表单提交（application/x-www-form-urlencoded）', async () => {
    const response = await fetchMode({
      body: 'mode=member',
      contentType: 'application/x-www-form-urlencoded',
      cookie: await sessionCookie(),
    });

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('http://portal.test/members');
  });
});

async function fetchMode(init: {
  mode?: string;
  body?: string;
  contentType?: string;
  cookie?: string;
  origin?: string;
}): Promise<Response> {
  const body = init.body ?? (init.mode ? JSON.stringify({ mode: init.mode }) : undefined);
  const { POST } = await import('@/app/api/portal/mode/route');
  return POST(
    makeRequest({
      body,
      contentType: init.contentType,
      cookie: init.cookie,
      origin: init.origin,
    })
  );
}
