import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { resetConfigCache } from '@/lib/config';
import { SESSION_COOKIE, verifySession } from '@/lib/auth/session';
import {
  emptyOverlayStored,
  ensureConfigOverlayLoaded,
  resetOverlayForTests,
  setOverlayLoader,
} from '@/lib/config/overlay';

/**
 * 引导管理员（`local:<username>`）SCRAM 登录：登录时同样向网关开户。
 *
 * 不接 SSO、也不建本地账号的部署里，这个账号就是门户唯一能创建密钥、调用模型的账号。
 * 不开户会让每次登录都落在「账号正在开通中」，必须手点一次「重试开通」才能用。
 * 开户失败仍然要签发会话（降级路径保留），不能把网关波动变成登录失败。
 */

const mocks = vi.hoisted(() => ({
  finishBootstrapScram: vi.fn(),
  provisionUser: vi.fn(),
  finishLocalAuth: vi.fn(),
}));

vi.mock('@/lib/auth/bootstrap-scram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/bootstrap-scram')>();
  return { ...actual, finishBootstrapScram: mocks.finishBootstrapScram };
});

vi.mock('@/lib/gateway/users', () => ({ provisionUser: mocks.provisionUser }));

vi.mock('@/lib/gateway/local-auth', () => ({ finishLocalAuth: mocks.finishLocalAuth }));

const SECRET = 'auth-password-finish-secret-32chars';
const original = { ...process.env };

const BASE_ENV: Record<string, string> = {
  OCTAFUSE_ADMIN_BASE: 'http://gateway.test:8789',
  OCTAFUSE_PROXY_BASE: 'http://gateway.test:8790',
  OCTAFUSE_ADMIN_API_KEY: 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035',
  OCTAFUSE_EXTERNAL_SYSTEM: 'campus-tokenhub',
  SESSION_SECRET: SECRET,
  PORTAL_ADMIN_USERNAME: 'admin',
  PORTAL_ADMIN_PASSWORD: 'bootstrap-password-1234',
};

async function applyEnv(): Promise<void> {
  process.env = { ...original, ...BASE_ENV };
  resetConfigCache();
  resetOverlayForTests();
  setOverlayLoader(async () => emptyOverlayStored());
  await ensureConfigOverlayLoaded(1000);
}

function bootstrapRequest(body: Record<string, unknown> = {}): NextRequest {
  return new NextRequest('http://portal.test/api/auth/password/finish', {
    method: 'POST',
    headers: {
      host: 'portal.test',
      origin: 'http://portal.test',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      state: 'b1.payload.signature',
      client_final: 'c=biws,r=nonce',
      proof: 'proof',
      next: '/overview',
      ...body,
    }),
  });
}

async function post(body: Record<string, unknown> = {}) {
  const { POST } = await import('@/app/api/auth/password/finish/route');
  return POST(bootstrapRequest(body));
}

beforeEach(async () => {
  await applyEnv();
  vi.clearAllMocks();
  mocks.finishBootstrapScram.mockResolvedValue({ username: 'admin', serverSignature: 'sig' });
  mocks.provisionUser.mockResolvedValue({ ok: true, octafuseUserId: 'gw-admin', name: 'admin' });
});

afterEach(() => {
  process.env = { ...original };
  resetConfigCache();
});

describe('POST /api/auth/password/finish（引导管理员）', () => {
  it('登录时开户，会话带上网关用户 id', async () => {
    const response = await post();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true, next: '/overview' });
    expect(mocks.provisionUser).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 'local:admin', email: 'admin@local', name: 'admin' })
    );

    const cookie = response.cookies.get(SESSION_COOKIE);
    expect(cookie).toBeDefined();
    const session = await verifySession(cookie!.value, { secret: SECRET });
    expect(session).toMatchObject({
      sub: 'local:admin',
      admin: true,
      octafuse_user_id: 'gw-admin',
    });
  });

  it('开户失败仍签发会话，octafuse_user_id 留空（走重试开通降级）', async () => {
    mocks.provisionUser.mockResolvedValue({ ok: false, error: '网关返回 HTTP 403' });

    const response = await post();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true });
    const cookie = response.cookies.get(SESSION_COOKIE);
    const session = await verifySession(cookie!.value, { secret: SECRET });
    expect(session).toMatchObject({ sub: 'local:admin', admin: true, octafuse_user_id: null });
  });
});
