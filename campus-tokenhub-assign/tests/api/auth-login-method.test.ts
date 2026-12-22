import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { resetConfigCache } from '@/lib/config';
import { AuthFlowError } from '@/lib/auth/providers/types';

/**
 * 多协议并存时「发起 / 回调」按协议分流。
 *
 * 两条必须锁死的口径：
 * - 发起：`?method=` 指明本次走哪一种协议，协议随事务签名写进 Cookie；
 * - 回调：只认**签名事务**里记下的协议，不认回调地址或 query
 *   （否则就能拿 A 协议的回调去喂 B 协议的适配器）。
 *
 * 注册表本身的行为（未启用的协议抛 `method_unavailable`）由
 * `tests/lib/config/auth-registry.test.ts` 覆盖，这里只锁路由接线。
 */

const mocks = vi.hoisted(() => ({
  getAuthAdapter: vi.fn(),
  provisionUser: vi.fn(),
  shouldForceSetup: vi.fn(),
  start: vi.fn(),
  complete: vi.fn(),
}));

vi.mock('@/lib/auth/providers/registry', () => ({
  getAuthAdapter: mocks.getAuthAdapter,
  authErrorCode: (error: unknown): string | null => {
    const code = (error as { code?: unknown } | null)?.code;
    return typeof code === 'string' && code ? code : null;
  },
}));

vi.mock('@/lib/gateway/users', () => ({
  provisionUser: mocks.provisionUser,
  getUser: vi.fn(),
  findByExternalId: vi.fn(),
}));

vi.mock('@/lib/onboarding/access', () => ({
  shouldForceSetup: mocks.shouldForceSetup,
}));

const SECRET = 'auth-login-method-test-secret-32-chars';

function setEnv(overrides: Record<string, string> = {}): void {
  Object.assign(process.env, {
    OCTAFUSE_ADMIN_BASE: 'http://gateway.test:8789',
    OCTAFUSE_PROXY_BASE: 'http://gateway.test:8790',
    OCTAFUSE_ADMIN_API_KEY: 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035',
    OCTAFUSE_EXTERNAL_SYSTEM: 'campus-tokenhub',
    SESSION_SECRET: SECRET,
    ...overrides,
  });
  resetConfigCache();
}

/** 按本次请求的协议返回一个可断言的假适配器 */
function adapterFor(kind: string) {
  return {
    kind,
    requiresRedirect: true,
    label: '使用学校账号登录',
    start: mocks.start,
    complete: mocks.complete,
  };
}

async function readTx(token: string | undefined) {
  const { verifyOidcTx } = await import('@/lib/auth/providers/oidc');
  return verifyOidcTx(token, SECRET);
}

beforeEach(() => {
  delete process.env.ADMIN_PUBLIC_BASE_URL;
  delete process.env.PUBLIC_BASE_URL;
  setEnv();
  vi.clearAllMocks();
  vi.resetModules();
  mocks.getAuthAdapter.mockImplementation((_cfg: unknown, method?: string | null) =>
    adapterFor(method ?? 'oauth2')
  );
  mocks.start.mockResolvedValue('https://idp.test/authorize?state=s');
  mocks.provisionUser.mockResolvedValue({ ok: true, octafuseUserId: 'gw-1' });
  mocks.shouldForceSetup.mockResolvedValue(false);
  mocks.complete.mockResolvedValue({ sub: 't-1', email: 'teacher@school.edu', name: '李老师' });
});

describe('GET /api/auth/login?method=', () => {
  it('按 query 指定的协议取适配器，并把协议写进签名事务', async () => {
    const { GET } = await import('@/app/api/auth/login/route');

    const response = await GET(new NextRequest('http://portal.test/api/auth/login?method=cas'));

    expect(mocks.getAuthAdapter).toHaveBeenCalledWith(expect.anything(), 'cas');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('https://idp.test/authorize?state=s');
    const tx = await readTx(response.cookies.get('oidc_tx')?.value);
    expect(tx?.method).toBe('cas');
  });

  it('不带 method 时按第一种已启用的 SSO 发起（不写死协议）', async () => {
    const { GET } = await import('@/app/api/auth/login/route');

    await GET(new NextRequest('http://portal.test/api/auth/login'));

    expect(mocks.getAuthAdapter).toHaveBeenCalledWith(expect.anything(), null);
  });

  it('指定了未启用的协议：回登录页给 method_unavailable，不写事务 Cookie', async () => {
    mocks.getAuthAdapter.mockImplementation(() => {
      throw new AuthFlowError('method_unavailable', '登录方式 wecom 当前未启用');
    });
    const { GET } = await import('@/app/api/auth/login/route');

    const response = await GET(new NextRequest('http://portal.test/api/auth/login?method=wecom'));

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      'http://portal.test/login?error=method_unavailable'
    );
    expect(response.cookies.get('oidc_tx')).toBeUndefined();
    expect(mocks.start).not.toHaveBeenCalled();
  });
});

describe('GET /api/auth/callback（协议以签名事务为准）', () => {
  async function callbackRequest(options: {
    txMethod?: string;
    query?: string;
  }): Promise<NextRequest> {
    const { OIDC_TX_COOKIE, createOidcTx, signOidcTx } = await import(
      '@/lib/auth/providers/oidc'
    );
    const base = await createOidcTx('/overview');
    const signed = await signOidcTx(
      { ...base, ...(options.txMethod ? { method: options.txMethod } : {}) },
      SECRET
    );
    return new NextRequest(
      `http://portal.test/api/auth/callback?code=c&state=${base.state}${options.query ?? ''}`,
      { headers: { cookie: `${OIDC_TX_COOKIE}=${signed}`, host: 'portal.test' } }
    );
  }

  it('按事务里签名的协议选适配器，忽略 query 里的 method', async () => {
    const { GET } = await import('@/app/api/auth/callback/route');

    const response = await GET(await callbackRequest({ txMethod: 'cas', query: '&method=oauth2' }));

    expect(mocks.getAuthAdapter).toHaveBeenCalledWith(expect.anything(), 'cas');
    expect(response.status).toBe(303);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
  });

  it('事务里没有协议时按第一种已启用的 SSO 收尾', async () => {
    const { GET } = await import('@/app/api/auth/callback/route');

    await GET(await callbackRequest({}));

    expect(mocks.getAuthAdapter).toHaveBeenCalledWith(expect.anything(), null);
  });

  it('事务里的协议已被管理员关掉：回登录页给 method_unavailable，不签发会话', async () => {
    mocks.getAuthAdapter.mockImplementation(() => {
      throw new AuthFlowError('method_unavailable', '登录方式 cas 当前未启用');
    });
    const { GET } = await import('@/app/api/auth/callback/route');

    const response = await GET(await callbackRequest({ txMethod: 'cas' }));

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      'http://portal.test/login?error=method_unavailable'
    );
    expect(response.cookies.get('portal_session')).toBeUndefined();
    expect(mocks.complete).not.toHaveBeenCalled();
  });
});
