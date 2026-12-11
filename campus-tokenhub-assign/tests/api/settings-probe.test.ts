import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/portal/settings/probe/route';
import { resetProbeRateLimit } from '@/lib/config/probe-rate-limit';
import { resetConfigCache } from '@/lib/config';
import { resetOverlayForTests } from '@/lib/config/overlay';
import { resetConfigStoreCache, setConfigRepoOverride } from '@/lib/config/store';
import { resetProbeDeps, setProbeDeps } from '@/lib/config/probe';
import { resetOrganizationClientCache } from '@/lib/tencent/factory';
import { signSession } from '@/lib/auth/session';
import { membersBaseEnv, stubAdminRoster } from '../helpers/members';
import { memoryConfigRepo } from '../helpers/config';

const ADMIN_EMAIL = 'admin@school.edu.cn';
/** 管理员身份（写进名单桩的那个 sub）与用例里的非管理员身份 */
const ADMIN_SUB = '7:17915';
const TEACHER_SUB = '7:99001';
const original = { ...process.env };

async function request(
  body: unknown,
  options: { email?: string | null; sub?: string; origin?: string } = {}
): Promise<Request> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    origin: options.origin ?? 'http://portal.test',
    host: 'portal.test',
  };
  if (options.email !== null) {
    const token = await signSession({
      sub: options.sub ?? ADMIN_SUB,
      email: options.email ?? ADMIN_EMAIL,
      name: '管理员',
      octafuseUserId: null,
    });
    headers.cookie = `portal_session=${token}`;
  }
  return new Request('http://portal.test/api/portal/settings/probe', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  process.env = {
    ...original,
    ...membersBaseEnv,
    // 本文件验真实腾讯云探测路径：空凭据，走「请先填写」分支
    TENCENTCLOUD_SECRET_ID: '',
    TENCENTCLOUD_SECRET_KEY: '',
  };
  resetConfigCache();
  resetOverlayForTests();
  resetConfigStoreCache();
  // 管理员只认共享名单（ADMIN_EMAILS 已移除）：管理员身份靠名单桩授予
  stubAdminRoster([ADMIN_SUB]);
  // 探测会把结论写进分组验证状态：用内存仓库，避免测试碰真实数据库
  setConfigRepoOverride(memoryConfigRepo().repo);
  resetOrganizationClientCache();
  resetProbeRateLimit();
  resetProbeDeps();
});

afterEach(() => {
  process.env = { ...original };
  resetConfigCache();
  resetOverlayForTests();
  resetProbeDeps();
  resetProbeRateLimit();
});

describe('POST /api/portal/settings/probe（腾讯云）', () => {
  it('未配置凭据返回 400 与 not_configured', async () => {
    const response = await POST(await request({ group: 'tencent', draft: {} }));
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('not_configured');
  });

  it('上游失败映射为可读错误与稳定 code，不透出草稿密钥', async () => {
    setProbeDeps({
      tencentProbe: async () => {
        throw new Error('AuthFailure.SignatureFailure: The signature is expired');
      },
    });

    const response = await POST(
      await request({ group: 'tencent', draft: { secretId: 'AKIDx', secretKey: 'secret' } })
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.code).toBe('tencent_probe_failed');
    expect(body.error).toContain('腾讯云凭据校验失败');
    expect(JSON.stringify(body)).not.toContain('"secret"');
  });

  it('缺少 organization 权限同样归为 tencent_probe_failed', async () => {
    setProbeDeps({
      tencentProbe: async () => {
        throw new Error('UnauthorizedOperation: no permission');
      },
    });

    const response = await POST(
      await request({ group: 'tencent', draft: { secretId: 'AKIDx', secretKey: 'k' } })
    );
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body.code).toBe('tencent_probe_failed');
    expect(body.error).toContain('no permission');
  });

  it('成功时返回根节点、节点数与多根标记', async () => {
    let called = 0;
    setProbeDeps({
      tencentProbe: async () => {
        called += 1;
        return {
          root: { nodeId: 1000, name: '某某大学' },
          nodeCount: 2,
          multipleRoots: false,
        };
      },
    });

    const response = await POST(
      await request({ group: 'tencent', draft: { secretId: 'AKIDx', secretKey: 'k' } })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.detail.root).toEqual({ nodeId: 1000, name: '某某大学' });
    expect(body.detail.nodeCount).toBe(2);
    expect(body.detail.multipleRoots).toBe(false);
    // 探测只读：只调一次上游探活
    expect(called).toBe(1);
  });

  it('响应体不含草稿里的密钥明文', async () => {
    setProbeDeps({
      tencentProbe: async () => ({ root: null, nodeCount: 0, multipleRoots: false }),
    });

    const response = await POST(
      await request({
        group: 'tencent',
        draft: { secretId: 'AKIDplainSecretId', secretKey: 'plainSecretKey' },
      })
    );
    const raw = await response.text();
    expect(raw).not.toContain('AKIDplainSecretId');
    expect(raw).not.toContain('plainSecretKey');
  });

  it('测已保存的配置时把结论记进分组验证状态', async () => {
    process.env.TENCENTCLOUD_SECRET_ID = 'AKIDsaved';
    process.env.TENCENTCLOUD_SECRET_KEY = 'savedKey';
    resetConfigCache();
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);
    setProbeDeps({
      tencentProbe: async () => ({
        root: { nodeId: 1, name: 'root' },
        nodeCount: 1,
        multipleRoots: false,
      }),
    });

    const response = await POST(await request({ group: 'tencent', draft: {} }));

    expect(response.status).toBe(200);
    expect(state.verify.tencent.status).toBe('ok');
    expect(state.verify.tencent.verifiedAt).toBeTruthy();
  });

  it('带草稿探测不改写已保存配置的验证状态', async () => {
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);
    setProbeDeps({
      tencentProbe: async () => {
        throw new Error('AuthFailure.SignatureFailure: bad signature');
      },
    });

    const response = await POST(
      await request({ group: 'tencent', draft: { secretId: 'AKIDx', secretKey: 'k' } })
    );

    expect(response.status).toBe(400);
    expect(state.calls.verify).toBe(0);
    expect(state.verify.tencent.status).toBe('unverified');
  });

  it('不支持的探测分组返回 400', async () => {
    const response = await POST(await request({ group: 'unknown' }));
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('unsupported_group');
  });

  it('非管理员返回 403', async () => {
    const response = await POST(
      await request({ group: 'tencent' }, { email: 'teacher@school.edu.cn', sub: TEACHER_SUB })
    );
    expect(response.status).toBe(403);
  });
});
