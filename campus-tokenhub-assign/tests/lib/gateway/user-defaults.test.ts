/**
 * 存量用户回填/刷新的行为：默认只补空缺，`overwrite: true` 才覆盖已有配置。
 *
 * 这里用假 client 直接断言「哪些用户被 PATCH、写了什么」，不碰网络；
 * 重点是四个不能退化的性质：不覆盖、幂等计数、单条失败不中断、刷新额度时不清零已消费金额。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetConfigCache } from '@/lib/config';
import {
  ensureConfigOverlayLoaded,
  resetOverlayForTests,
  setOverlayLoader,
} from '@/lib/config/overlay';
import { storedConfig } from '../../helpers/config';
import {
  DefaultQuotaMissingError,
  applyUserDefaultsToUsers,
} from '@/lib/gateway/user-defaults';
import type { GatewayClient } from '@/lib/gateway/client';
import type { GatewayUser } from '@/lib/gateway/types';

const BASE_ENV = {
  OCTAFUSE_ADMIN_BASE: 'http://gateway.test:8789',
  OCTAFUSE_PROXY_BASE: 'http://gateway.test:8790',
  OCTAFUSE_ADMIN_API_KEY: 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035',
  OCTAFUSE_EXTERNAL_SYSTEM: 'campus-tokenhub',
  SESSION_SECRET: 'rate-limit-defaults-session-secret-32-chars',
};

const original = { ...process.env };

/**
 * 空默认值的护栏仍要覆盖：额度和限流在正常配置下恒有值（20 / 50 / 1000000）。
 * 这里在该用例里把两者都打桩成「未配置」，验证拒绝执行逻辑本身不退化。
 */
const missingDefaults = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/lib/config/quota', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config/quota')>();
  return {
    ...actual,
    readDefaultRateLimit: (config?: Parameters<typeof actual.readDefaultRateLimit>[0]) =>
      missingDefaults.enabled
        ? { rpm: null, tpm: null }
        : actual.readDefaultRateLimit(config),
    readDefaultBudget: (config?: Parameters<typeof actual.readDefaultBudget>[0]) =>
      missingDefaults.enabled
        ? { budgetMax: Number.NaN, budgetPeriod: 'monthly' }
        : actual.readDefaultBudget(config),
  };
});

beforeEach(async () => {
  process.env = { ...original, ...BASE_ENV };
  resetConfigCache();
  resetOverlayForTests();
  // 开户默认限流只存数据库：用 overlay 注入「设置页已配置」的效果
  setOverlayLoader(async () =>
    storedConfig({ defaultRateLimitRpm: 60, defaultRateLimitTpm: 200000 })
  );
  await ensureConfigOverlayLoaded();
});

afterEach(() => {
  missingDefaults.enabled = false;
  process.env = { ...original };
  resetConfigCache();
  resetOverlayForTests();
});

function user(id: string, rateLimit: unknown, budgetMax: number | null = 100): GatewayUser {
  return {
    id,
    email: `${id}@example.com`,
    budget_max: budgetMax,
    budget_base: budgetMax,
    budget_spent: 0,
    budget_period: 'monthly',
    budget_reset_at: null,
    wallet_granted: 0,
    wallet_spent: 0,
    rate_limit: rateLimit,
    status: 'active',
    external_system: 'campus-tokenhub',
    external_user_id: id,
    active_keys_count: 0,
    created_at: null,
  };
}

function fakeClient(rows: GatewayUser[], failOn: string[] = []) {
  const patches: { path: string; body: unknown }[] = [];
  const listQueries: unknown[] = [];
  const client = {
    async admin(path: string, request?: { method?: string; body?: unknown; query?: unknown }) {
      if (request?.method === 'PATCH') {
        const id = decodeURIComponent(path.split('/').pop() ?? '');
        if (failOn.includes(id)) throw new Error(`patch failed: ${id}`);
        patches.push({ path, body: request.body });
        return { success: true };
      }
      listQueries.push(request?.query);
      const page = (request?.query as { page: number }).page;
      return { data: rows.slice((page - 1) * 100, page * 100), total: rows.length, page, page_size: 100 };
    },
    async publicGet() {
      throw new Error('not used');
    },
  } as unknown as GatewayClient;
  return { client, patches, listQueries };
}

describe('applyUserDefaultsToUsers', () => {
  it('超过一万名用户时仍刷新第 101 页', async () => {
    const rows = Array.from({ length: 10001 }, (_, i) => user(String(i), { rpm: 5 }));
    const { client, patches, listQueries } = fakeClient(rows);
    const result = await applyUserDefaultsToUsers({ overwrite: true }, client);
    expect(result.updated).toBe(10001);
    expect(listQueries).toHaveLength(101);
    expect(patches.at(-1)?.path).toBe('/api/admin/users/10000');
  });

  it('扫描所有用户，不按 external_system 过滤', async () => {
    const { client, patches, listQueries } = fakeClient([
      // 导入 / 脚本建的用户没有 external_system，也必须在刷新范围内
      { ...user('seed', null), external_system: null },
    ]);

    const result = await applyUserDefaultsToUsers({ overwrite: true }, client);

    expect(result.updated).toBe(1);
    expect(patches).toHaveLength(1);
    expect(listQueries[0]).not.toHaveProperty('external_system');
  });

  it('只补没有限流的用户（默认不覆盖）', async () => {
    const { client, patches } = fakeClient([user('a', null), user('b', { rpm: 5 })]);
    const result = await applyUserDefaultsToUsers({}, client);

    expect(result).toEqual({
      scanned: 2,
      updated: 1,
      overwritten: 0,
      skipped: 1,
      failed: 0,
      overwrite: false,
    });
    expect(patches).toHaveLength(1);
    expect(patches[0].path).toContain('/a'); // 只补了没有限流的那个
    expect(patches[0].body).toMatchObject({ rate_limit: { rpm: 60, tpm: 200000 } });
    // 额度已经配置过，非覆盖模式下不碰
    expect(patches[0].body).not.toHaveProperty('budget_max');
  });

  it('overwrite=true 时额度与限流一起刷新，并单独计数', async () => {
    const { client, patches } = fakeClient([user('a', null), user('b', { rpm: 5 })]);
    const result = await applyUserDefaultsToUsers({ overwrite: true }, client);

    expect(result).toEqual({
      scanned: 2,
      updated: 2,
      overwritten: 2,
      skipped: 0,
      failed: 0,
      overwrite: true,
    });
    expect(patches).toHaveLength(2);
    for (const patch of patches) {
      expect(patch.body).toMatchObject({
        rate_limit: { rpm: 60, tpm: 200000 },
        // 默认额度 20 / 每月重置；base 同步成 20，重置后回到 20
        budget_max: 20,
        budget_base: 20,
        budget_period: 'monthly',
        // 刷新只改上限，不能把本周期已消费金额清零
        reset_budget: false,
        reason: 'portal:default_user_quota_refresh',
      });
      expect(patch.body).not.toHaveProperty('budget_spent');
    }
  });

  it('用户没有额度配置时即使不覆盖也补上默认额度', async () => {
    const { client, patches } = fakeClient([user('a', { rpm: 5 }, null)]);
    const result = await applyUserDefaultsToUsers({}, client);

    expect(result.updated).toBe(1);
    expect(patches[0].body).toMatchObject({ budget_max: 20, budget_period: 'monthly' });
    expect(patches[0].body).not.toHaveProperty('rate_limit');
  });

  it('单条失败只计数，不中断其余用户', async () => {
    const { client, patches } = fakeClient([user('a', null), user('b', null)], ['a']);
    const result = await applyUserDefaultsToUsers({}, client);

    expect(result.updated).toBe(1);
    expect(result.failed).toBe(1);
    expect(patches).toHaveLength(1);
  });

  it('额度与限流都未配置时拒绝执行', async () => {
    // base 默认恒有值，这里直接打桩成「未配置」来覆盖这条拒绝路径
    missingDefaults.enabled = true;
    try {
      const { client, patches } = fakeClient([user('a', { rpm: 5 })]);

      await expect(
        applyUserDefaultsToUsers({ overwrite: true }, client)
      ).rejects.toBeInstanceOf(DefaultQuotaMissingError);
      expect(patches).toHaveLength(0);
    } finally {
      missingDefaults.enabled = false;
    }
  });

  it('只写配置了的那一维（另一维不写成 0）', async () => {
    // 0 是有效值：只配置 RPM 时不能把 TPM 写成 0
    resetOverlayForTests();
    setOverlayLoader(async () => storedConfig({ defaultRateLimitRpm: 0 }));
    await ensureConfigOverlayLoaded();
    const { client, patches } = fakeClient([user('a', null)]);

    await applyUserDefaultsToUsers({}, client);
    expect(patches[0].body).toMatchObject({ rate_limit: { rpm: 0 } });
  });
});
