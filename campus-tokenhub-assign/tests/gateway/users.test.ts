import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetConfigCache } from '@/lib/config';
import {
  ensureConfigOverlayLoaded,
  resetOverlayForTests,
  setOverlayLoader,
  setOverlayStoredForTests,
} from '@/lib/config/overlay';
import { storedConfig } from '../helpers/config';
import { GatewayError } from '@/lib/gateway/client';
import { findByExternalId, getUser, provisionUser } from '@/lib/gateway/users';
import { identityFromClaims } from '@/lib/auth/providers/identity';
import { fakeClient, wrap } from '../helpers/fake-client';

const baseEnv = {
  OCTAFUSE_ADMIN_BASE: 'http://gateway.test:8789',
  OCTAFUSE_PROXY_BASE: 'http://gateway.test:8790',
  OCTAFUSE_ADMIN_API_KEY: 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035',
  OCTAFUSE_EXTERNAL_SYSTEM: 'school-sso',
  SESSION_SECRET: 'K7q2mZ9rT4wX8bN3vF6hJ1sL5pY0cA2d',
};

const identity = { sub: 'student-1', email: 'a@school.edu', name: '张三' };

beforeEach(async () => {
  Object.assign(process.env, baseEnv);
  resetConfigCache();
  resetOverlayForTests();
  // 开户默认额度只存数据库：用 overlay 注入「设置页已配置 30」
  setOverlayLoader(async () =>
    storedConfig({ defaultBudgetMax: 30, defaultBudgetPeriod: 'monthly' })
  );
  await ensureConfigOverlayLoaded(1000);
});

afterEach(() => {
  resetConfigCache();
  resetOverlayForTests();
});

const sampleUser = {
  id: 'gw-1',
  email: 'a@school.edu',
  budget_max: 30,
  budget_base: 30,
  budget_spent: 1.5,
  budget_period: 'monthly',
  budget_reset_at: '2026-12-01 00:00:00+00',
  status: 'active',
  external_system: 'school-sso',
  external_user_id: 'student-1',
  active_keys_count: 1,
  created_at: '2026-11-01 00:00:00+00',
};

describe('provisionUser', () => {
  it('按外部身份幂等开户，入参含额度与外部 ID', async () => {
    const client = fakeClient(() => wrap({ id: 'gw-1' }, { message: 'User created or returned' }));

    const result = await provisionUser(identity, client);

    expect(result).toEqual({ ok: true, octafuseUserId: 'gw-1', name: null });
    expect(client.calls[0].path).toBe('/api/admin/users');
    expect(client.calls[0].request).toMatchObject({
      method: 'POST',
      body: {
        email: 'a@school.edu',
        name: '张三',
        external_system: 'school-sso',
        external_user_id: 'student-1',
        budget_max: 30,
        budget_period: 'monthly',
      },
    });
  });

  it('邮箱缺失时用纯 ID 占位邮箱，姓名只走 name 字段', async () => {
    const client = fakeClient(() => wrap({ id: 'gw-1' }));

    await provisionUser({ ...identity, email: '' }, client);

    const body = client.calls[0].request?.body as { email: string; name: string };
    expect(body.email).toBe('student-1@school.local');
    expect(body.name).toBe('张三');
  });

  it('没有姓名时退回外部 ID，仍然保证唯一', async () => {
    const client = fakeClient(() => wrap({ id: 'gw-1' }));

    await provisionUser({ sub: '100094:17908', email: '', name: '' }, client);

    expect((client.calls[0].request?.body as { email: string }).email).toBe('100094.17908@school.local');
  });

  it('存量带姓名的旧邮箱不再被改写（邮箱不再承载姓名）', async () => {
    const client = fakeClient(() => wrap({ id: 'gw-1', email: '张三.100094-17908@school.local' }));

    await provisionUser({ sub: '100094:17908', email: '', name: '李四' }, client);

    expect(client.calls.some((call) => call.request?.method === 'PATCH')).toBe(false);
  });

  it('已经是带姓名的邮箱时不再 PATCH', async () => {
    const client = fakeClient(() => wrap({ id: 'gw-1', email: '张三.100094-17908@school.local' }));

    await provisionUser({ sub: '100094:17908', email: '', name: '张三' }, client);

    expect(client.calls.some((call) => call.request?.method === 'PATCH')).toBe(false);
  });

  it('网关失败时返回 ok:false 而不抛异常', async () => {
    const client = fakeClient(() => new GatewayError('upstream down', 503, 'http_error'));

    const result = await provisionUser(identity, client);

    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ error: 'upstream down' });
  });

  it('网关未返回 data.id 时也判为失败', async () => {
    const client = fakeClient(() => wrap({}));

    await expect(provisionUser(identity, client)).resolves.toMatchObject({ ok: false });
  });
});

/**
 * 开户邮箱的姓名前缀是「配置的字段映射 → 身份解析 → 开户」整条链路的产物。
 *
 * 上面这些用例都显式传 `email: ''`，正好绕开了 `identityFromClaims` 里对空邮箱的派生逻辑，
 * 2026-11-23 配置化改造把邮箱兜底从 provider 挪进 `toIdentity()` 后，姓名就是这么静默丢掉的。
 * 这里从 userinfo 原始 claims 开始跑，锁死这条接线。
 */
describe('开户邮箱的姓名（claims → 身份解析 → 开户）', () => {
  /** aie `/oauth2/user_info` 的真实形状：顶层 snake_case，没有 email */
  const aieClaims = {
    user_id: 10131002,
    user_name: '张亮',
    school_id: 100051,
    role_id: 3,
    role_name: '学生',
    school_name: '示例中学',
  };
  const aieFieldMap = {
    subject: '{school_id}:{user_id}',
    name: 'user_name',
    schoolCode: 'school_id',
    schoolName: 'school_name',
    roles: 'role_name',
  };

  it('认证方不返回邮箱时，邮箱保持纯 ID、姓名走 name 字段', async () => {
    const client = fakeClient(() => wrap({ id: 'gw-1' }));
    const resolved = identityFromClaims(aieClaims, aieFieldMap);

    // 身份层派生的是占位地址（「外部用户ID@域名」，不含姓名）
    expect(resolved.email).toBe('100051.10131002@school.local');
    expect(resolved.name).toBe('张亮');

    await provisionUser(resolved, client);

    const body = client.calls[0].request?.body as { email: string; name: string };
    expect(body.email).toBe('100051.10131002@school.local');
    expect(body.name).toBe('张亮');
  });

  it('姓名取不到时退回纯 ID，不拼出 {姓名}.{id}@ 这种地址', async () => {
    const client = fakeClient(() => wrap({ id: 'gw-1' }));
    const { user_name: _omitted, ...withoutName } = aieClaims;
    const resolved = identityFromClaims(withoutName, aieFieldMap);

    // toIdentity 把 name 兜底成 sub，这里要能识别出「这不是姓名」
    expect(resolved.name).toBe('100051:10131002');

    await provisionUser(resolved, client);

    expect((client.calls[0].request?.body as { email: string }).email).toBe(
      '100051.10131002@school.local'
    );
  });

  it('占位邮箱域名取部署配置（PORTAL_EMAIL_DOMAIN）', async () => {
    const client = fakeClient(() => wrap({ id: 'gw-1' }));
    const resolved = identityFromClaims({ sub: '990001:900001' }, undefined, 'e2e.local');

    await provisionUser(resolved, client);

    expect((client.calls[0].request?.body as { email: string }).email).toBe(
      '990001.900001@e2e.local'
    );
  });
});

describe('存量占位邮箱补姓名', () => {
  /** 网关里已有的短横版占位邮箱（改口径前开出来的账号都是这个形状，仍要能认成占位地址） */
  it('短横版占位邮箱：不再 PATCH 邮箱，姓名由网关按需补写', async () => {
    const client = fakeClient(() => wrap({ id: 'gw-1', email: '100051-10131002@school.local' }));

    await provisionUser(
      { sub: '100051:10131002', email: '100051-10131002@school.local', name: '张亮' },
      client
    );

    expect(client.calls.some((call) => call.request?.method === 'PATCH')).toBe(false);
    expect((client.calls[0].request?.body as { name: string }).name).toBe('张亮');
  });

  it('姓名里的空格原样上报，不再为邮箱合法性去空格', async () => {
    const client = fakeClient(() => wrap({ id: 'gw-1' }));

    await provisionUser(
      { sub: '100051:10131002', email: '100051-10131002@school.local', name: '张 亮' },
      client
    );

    const body = client.calls[0].request?.body as { email: string; name: string };
    // 旧口径占位邮箱按新规则重新派生（POST 幂等，存量用户邮箱不会被改写）
    expect(body.email).toBe('100051.10131002@school.local');
    expect(body.name).toBe('张 亮');
  });

  it('占位邮箱但没有姓名时不做无意义 PATCH', async () => {
    const client = fakeClient(() =>
      wrap({ id: 'gw-1', email: '100051-10131002@school.local' })
    );

    await provisionUser(
      { sub: '100051:10131002', email: '100051-10131002@school.local', name: '100051:10131002' },
      client
    );

    expect(client.calls.some((call) => call.request?.method === 'PATCH')).toBe(false);
  });
});

describe('开户写入的 rate_limit', () => {
  it('默认带上图片 / 语音两维并发（未配置时回落 2）', async () => {
    const client = fakeClient(() => wrap({ id: 'gw-1' }));

    await provisionUser(identity, client);

    expect((client.calls[0].request?.body as { rate_limit?: unknown }).rate_limit).toEqual({
      rpm: 50,
      tpm: 2_000_000,
      imageConcurrency: 2,
      audioConcurrency: 2,
    });
  });

  it('设置页配置的两维并发原样写入网关', async () => {
    setOverlayStoredForTests(
      storedConfig({
        defaultBudgetMax: 30,
        defaultBudgetPeriod: 'monthly',
        defaultRateLimitImageConcurrency: 5,
        defaultRateLimitAudioConcurrency: 1,
      })
    );
    const client = fakeClient(() => wrap({ id: 'gw-1' }));

    await provisionUser(identity, client);

    expect((client.calls[0].request?.body as { rate_limit?: unknown }).rate_limit).toEqual({
      rpm: 50,
      tpm: 2_000_000,
      imageConcurrency: 5,
      audioConcurrency: 1,
    });
  });

  it('两维并发配成 0 时如实写入（拒绝该类全部请求），不被吞成未配置', async () => {
    setOverlayStoredForTests(
      storedConfig({
        defaultRateLimitImageConcurrency: 0,
        defaultRateLimitAudioConcurrency: 0,
      })
    );
    const client = fakeClient(() => wrap({ id: 'gw-1' }));

    await provisionUser(identity, client);

    expect((client.calls[0].request?.body as { rate_limit?: unknown }).rate_limit).toEqual({
      rpm: 50,
      tpm: 2_000_000,
      imageConcurrency: 0,
      audioConcurrency: 0,
    });
  });
});

describe('findByExternalId', () => {
  it('命中时返回单条', async () => {
    const client = fakeClient(() => wrap([sampleUser], { total: 1 }));

    const user = await findByExternalId('student-1', client);

    expect(user?.id).toBe('gw-1');
    expect(client.calls[0].request?.query).toMatchObject({
      external_system: 'school-sso',
      external_user_id: 'student-1',
    });
  });

  it('未命中返回 null', async () => {
    const client = fakeClient(() => wrap([], { total: 0 }));

    await expect(findByExternalId('nobody', client)).resolves.toBeNull();
  });
});

describe('getUser', () => {
  it('解析额度字段', async () => {
    const client = fakeClient(() => wrap(sampleUser));

    const user = await getUser('gw-1', client);

    expect(user.budget_spent).toBe(1.5);
    expect(user.budget_max).toBe(30);
    expect(user.status).toBe('active');
    expect(client.calls[0].path).toBe('/api/admin/users/gw-1');
  });
});
