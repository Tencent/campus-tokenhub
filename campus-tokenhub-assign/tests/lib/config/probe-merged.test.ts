/**
 * 合并后的探测分组：腾讯云凭据（tencent）与探测时效。
 *
 * 成员入口的显隐依赖「最近一次探测不是 failed」；一次瞬时超时不能永久隐藏入口，
 * 因此 >24h 的失败按「未知」处理（只影响设置页提示，不隐藏入口）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/portal/settings/probe/route';
import { resetProbeRateLimit } from '@/lib/config/probe-rate-limit';
import { resetConfigCache } from '@/lib/config';
import { resetOverlayForTests } from '@/lib/config/overlay';
import { resetConfigStoreCache, setConfigRepoOverride } from '@/lib/config/store';
import { probeTencent, resetProbeDeps, setProbeDeps } from '@/lib/config/probe';
import { isMemberAccountConfigured } from '@/lib/members/access';
import { signSession } from '@/lib/auth/session';
import { clearAdminRoster, stubAdminRoster } from '../../helpers/admin-roster';
import { memoryConfigRepo } from '../../helpers/config';
import { membersBaseEnv } from '../../helpers/members';

const ADMIN_SUB = '7:17915';
const original = { ...process.env };

const baseEnv: Record<string, string> = {
  ...membersBaseEnv,
  TENCENTCLOUD_SECRET_ID: 'AKIDEXAMPLE',
  TENCENTCLOUD_SECRET_KEY: 'secret-example',
};

async function request(body: unknown): Promise<Request> {
  const token = await signSession({
    sub: ADMIN_SUB,
    email: 'admin@school.edu.cn',
    name: '管理员',
    octafuseUserId: 'gw-1',
  });
  return new Request('http://portal.test/api/portal/settings/probe', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://portal.test',
      host: 'portal.test',
      cookie: `portal_session=${token}`,
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  process.env = { ...original, ...baseEnv };
  resetConfigCache();
  resetOverlayForTests();
  resetConfigStoreCache();
  resetProbeDeps();
  resetProbeRateLimit();
  stubAdminRoster([ADMIN_SUB]);
});

afterEach(() => {
  process.env = { ...original };
  resetConfigCache();
  resetOverlayForTests();
  resetConfigStoreCache();
  resetProbeDeps();
  resetProbeRateLimit();
  clearAdminRoster();
});

describe('probeTencent', () => {
  it('凭据有效时返回根节点信息', async () => {
    setProbeDeps({
      tencentProbe: async () => ({
        root: { nodeId: 1, name: '总部' },
        nodeCount: 3,
        multipleRoots: false,
      }),
    });

    const outcome = await probeTencent({ secretId: 'AKID', secretKey: 'secret' });

    expect(outcome.ok).toBe(true);
    expect(outcome.detail?.root).toEqual({ nodeId: 1, name: '总部' });
    expect(outcome.detail?.nodeCount).toBe(3);
    expect(outcome.message).toContain('凭据有效');
  });

  it('上游失败时返回可读错误与稳定 code', async () => {
    setProbeDeps({
      tencentProbe: async () => {
        throw new Error('AuthFailure.SecretIdNotFound: 密钥不存在');
      },
    });

    const outcome = await probeTencent({ secretId: 'AKID', secretKey: 'bad' });

    expect(outcome.ok).toBe(false);
    expect(outcome.code).toBe('tencent_probe_failed');
    expect(outcome.message).toContain('密钥不存在');
  });

  it('草稿与已存值都没有凭据时不打上游，直接提示未配置', async () => {
    process.env = { ...process.env, TENCENTCLOUD_SECRET_ID: '', TENCENTCLOUD_SECRET_KEY: '' };
    resetConfigCache();

    const outcome = await probeTencent({});

    expect(outcome.ok).toBe(false);
    expect(outcome.code).toBe('not_configured');
  });
});

describe('探测接口：tencent 分组', () => {
  it('成功时写回 ok 状态与时间戳', async () => {
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);
    setProbeDeps({
      tencentProbe: async () => ({
        root: { nodeId: 1, name: '总部' },
        nodeCount: 2,
        multipleRoots: false,
      }),
    });

    const response = await POST(await request({ group: 'tencent' }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.detail.root.name).toBe('总部');
    expect(state.verify.tencent.status).toBe('ok');
    expect(state.verify.tencent.verifiedAt).toBeTruthy();
  });

  it('失败时写回 failed 状态并返回可读错误', async () => {
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);
    setProbeDeps({
      tencentProbe: async () => {
        throw new Error('AuthFailure.SignatureFailure: 签名错误');
      },
    });

    const response = await POST(await request({ group: 'tencent' }));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.code).toBe('tencent_probe_failed');
    expect(body.error).toContain('签名错误');
    expect(state.verify.tencent.status).toBe('failed');
    expect(state.verify.tencent.verifiedAt).toBeTruthy();
  });
});

describe('isMemberAccountConfigured：探测时效', () => {
  function withVerify(status: 'ok' | 'failed', verifiedAt: string | null) {
    const { repo, state } = memoryConfigRepo();
    state.verify.tencent = { group: 'tencent', status, message: null, verifiedAt };
    setConfigRepoOverride(repo);
  }

  it('24 小时内的失败会隐藏成员入口', async () => {
    withVerify('failed', new Date(Date.now() - 60 * 60 * 1000).toISOString());
    await expect(isMemberAccountConfigured()).resolves.toBe(false);
  });

  it('超过 24 小时的失败按未知处理，不隐藏入口', async () => {
    withVerify('failed', new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString());
    await expect(isMemberAccountConfigured()).resolves.toBe(true);
  });

  it('未配置 CAM 凭据时一律不可用', async () => {
    delete process.env.TENCENTCLOUD_SECRET_ID;
    delete process.env.TENCENTCLOUD_SECRET_KEY;
    resetConfigCache();
    withVerify('ok', new Date().toISOString());

    await expect(isMemberAccountConfigured()).resolves.toBe(false);
  });
});
