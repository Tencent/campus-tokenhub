/**
 * 存量用户回填/刷新的行为：默认只补空缺，`overwrite: true` 才覆盖已有配置。
 *
 * 这里用假 client 直接断言「哪些用户被 PATCH、写了什么」，不碰网络；
 * 重点是四个不能退化的性质：不覆盖、幂等计数、单条失败不中断、刷新额度时不清零已消费金额。
 *
 * 图片 / 语音两维（组 11.3）新增的硬约束：
 * - 合并写入：保留管理员调过的 `rpm` / `tpm` / `maxConcurrency`，只补两个新维度；
 * - **未配置 `maxConcurrency` 的存量用户不被自动回填**（现状「不限」，写入默认值等于静默收紧），
 *   只有显式 `applyToUnlimited`（设置页二次确认）才写；
 * - 已有 `maxConcurrency` 且新维度未设 → 两维初值取 `maxConcurrency`（并发强度不下降）；
 * - 有限并发 + 同步等待全量完成后返回准确五项计数；
 * - 网关整单 `400`（未知维度）计入 `failed`、原值不被覆盖、原因可区分；
 * - key 侧不回填（门户无 key 限流读写通道）。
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
  countUnlimitedConcurrencyUsers,
  unlimitedApplyConfirmText,
} from '@/lib/gateway/user-defaults';
import { GatewayError, type GatewayClient } from '@/lib/gateway/client';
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
 * 空默认值的护栏仍要覆盖：额度和限流在正常配置下恒有值（20 / 50 / 1000000 / 2 / 2）。
 * 这里在该用例里把四维与额度都打桩成「未配置」，验证拒绝执行逻辑本身不退化。
 */
const missingDefaults = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/lib/config/quota', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config/quota')>();
  return {
    ...actual,
    readDefaultRateLimit: (config?: Parameters<typeof actual.readDefaultRateLimit>[0]) =>
      missingDefaults.enabled
        ? { rpm: null, tpm: null, imageConcurrency: null, audioConcurrency: null }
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
    storedConfig({
      defaultRateLimitRpm: 60,
      defaultRateLimitTpm: 200000,
      defaultRateLimitImageConcurrency: 2,
      defaultRateLimitAudioConcurrency: 2,
    })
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

type FakeClientOptions = {
  /** 普通失败（网络抖动等） */
  failOn?: string[];
  /** 网关整单 400（不支持的维度） */
  reject400On?: string[];
  /** 每次 PATCH 的耗时，用来观测并发在途数 */
  delayMs?: number;
};

function fakeClient(rows: GatewayUser[], options: FakeClientOptions | string[] = []) {
  const opts: FakeClientOptions = Array.isArray(options) ? { failOn: options } : options;
  const patches: { path: string; body: unknown }[] = [];
  const listQueries: unknown[] = [];
  const keyCalls: string[] = [];
  let inFlight = 0;
  let peakInFlight = 0;

  const client = {
    async admin(path: string, request?: { method?: string; body?: unknown; query?: unknown }) {
      if (path.includes('/keys')) keyCalls.push(path);
      if (request?.method === 'PATCH') {
        const id = decodeURIComponent(path.split('/').pop() ?? '');
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          if (opts.delayMs) await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
          // 400 发生在写入之前：网关侧原值不被覆盖，门户这一侧也不记成功
          if (opts.reject400On?.includes(id)) {
            throw new GatewayError('rate_limit.imageConcurrency is not supported', 400, 'invalid_rate_limit');
          }
          if (opts.failOn?.includes(id)) throw new Error(`patch failed: ${id}`);
          patches.push({ path, body: request.body });
          return { success: true };
        } finally {
          inFlight -= 1;
        }
      }
      listQueries.push(request?.query);
      const page = (request?.query as { page: number }).page;
      return { data: rows.slice((page - 1) * 100, page * 100), total: rows.length, page, page_size: 100 };
    },
    async publicGet() {
      throw new Error('not used');
    },
  } as unknown as GatewayClient;
  return { client, patches, listQueries, keyCalls, peakInFlight: () => peakInFlight };
}

function rateLimitOf(patch: { body: unknown }): Record<string, unknown> | undefined {
  return (patch.body as { rate_limit?: Record<string, unknown> }).rate_limit;
}

describe('applyUserDefaultsToUsers', () => {
  it('超过一万名用户时仍刷新第 101 页', async () => {
    const rows = Array.from({ length: 10001 }, (_, i) => user(String(i), { rpm: 5 }));
    const { client, patches, listQueries } = fakeClient(rows);
    const result = await applyUserDefaultsToUsers({ overwrite: true }, client);
    expect(result.updated).toBe(10001);
    expect(listQueries).toHaveLength(101);
    expect(patches).toHaveLength(10001);
    expect(patches.map((patch) => patch.path)).toContain('/api/admin/users/10000');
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

    expect(result).toMatchObject({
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

    expect(result).toMatchObject({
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

describe('存量回填：图片 / 语音两维的合并写入', () => {
  it('保留已有的 rpm / tpm / maxConcurrency，只补两个新维度', async () => {
    const { client, patches } = fakeClient([
      user('a', { rpm: 10, tpm: 5000, maxConcurrency: 6 }),
    ]);

    await applyUserDefaultsToUsers({}, client);

    expect(rateLimitOf(patches[0])).toEqual({
      rpm: 10,
      tpm: 5000,
      maxConcurrency: 6,
      imageConcurrency: 6,
      audioConcurrency: 6,
    });
  });

  it('rate_limit 为 null 时写默认 rpm / tpm（两维受 maxConcurrency 门控，不写）', async () => {
    const { client, patches } = fakeClient([user('a', null)]);

    await applyUserDefaultsToUsers({}, client);

    expect(rateLimitOf(patches[0])).toEqual({ rpm: 60, tpm: 200000 });
  });

  it('已显式配置过新维度的用户不被覆盖，0 照搬', async () => {
    const { client, patches } = fakeClient([
      user('a', { rpm: 10, maxConcurrency: 6, imageConcurrency: 0, audioConcurrency: 3 }),
    ]);

    await applyUserDefaultsToUsers({}, client);

    // 两维都已显式配置 → 整条 rate_limit 不需要写
    expect(patches).toHaveLength(0);
  });

  it('只缺一维时只补那一维，另一维保持管理员设过的值', async () => {
    const { client, patches } = fakeClient([
      user('a', { rpm: 10, maxConcurrency: 6, imageConcurrency: 1 }),
    ]);

    await applyUserDefaultsToUsers({}, client);

    expect(rateLimitOf(patches[0])).toEqual({
      rpm: 10,
      maxConcurrency: 6,
      imageConcurrency: 1,
      audioConcurrency: 6,
    });
  });

  it('overwrite=true 才整体刷新 rpm / tpm，且不丢掉 maxConcurrency 与已设的两维', async () => {
    const { client, patches } = fakeClient([
      user('a', { rpm: 10, tpm: 5000, maxConcurrency: 6, imageConcurrency: 1 }),
    ]);

    await applyUserDefaultsToUsers({ overwrite: true }, client);

    expect(rateLimitOf(patches[0])).toEqual({
      rpm: 60,
      tpm: 200000,
      maxConcurrency: 6,
      imageConcurrency: 1,
      audioConcurrency: 6,
    });
  });
});

describe('未配置 maxConcurrency 的存量用户：不被自动回填', () => {
  it('自动回填不写两个新维度，图片 / 语音保持「不限」，并计入 unlimited', async () => {
    const { client, patches } = fakeClient([
      user('a', { rpm: 50, tpm: 1000000 }),
      user('b', { rpm: 50, tpm: 1000000 }),
    ]);

    const result = await applyUserDefaultsToUsers({}, client);

    expect(result.unlimited).toBe(2);
    expect(patches).toHaveLength(0);
    expect(result.skipped).toBe(2);
  });

  it('显式 applyToUnlimited 才把默认并发写给这些用户（确认文案写明「将从不限变为 N」）', async () => {
    const { client, patches } = fakeClient([user('a', { rpm: 50, tpm: 1000000 })]);

    const result = await applyUserDefaultsToUsers({ applyToUnlimited: true }, client);

    expect(result.unlimited).toBe(1);
    expect(rateLimitOf(patches[0])).toEqual({
      rpm: 50,
      tpm: 1000000,
      imageConcurrency: 2,
      audioConcurrency: 2,
    });
  });

  it('applyToUnlimited 不会收紧已配 maxConcurrency 的用户（仍按 maxConcurrency 继承）', async () => {
    const { client, patches } = fakeClient([user('a', { rpm: 50, maxConcurrency: 8 })]);

    await applyUserDefaultsToUsers({ applyToUnlimited: true }, client);

    expect(rateLimitOf(patches[0])).toEqual({
      rpm: 50,
      maxConcurrency: 8,
      imageConcurrency: 8,
      audioConcurrency: 8,
    });
  });

  it('设置页能拿到「N 个用户当前为不限」的计数', async () => {
    const { client } = fakeClient([
      user('a', { rpm: 50, tpm: 1000000 }),
      user('b', { rpm: 50, maxConcurrency: 4 }),
      user('c', { rpm: 50, imageConcurrency: 2 }),
      user('d', null),
    ]);

    await expect(countUnlimitedConcurrencyUsers(client)).resolves.toEqual({
      scanned: 4,
      unlimited: 2,
    });
  });

  it('二次确认文案写明「将从不限变为 N」', () => {
    const text = unlimitedApplyConfirmText({
      unlimited: 107,
      imageConcurrency: 2,
      audioConcurrency: 3,
    });

    expect(text).toContain('107');
    expect(text).toContain('将从不限变为 2');
    expect(text).toContain('将从不限变为 3');
  });
});

describe('回填的并发与计数', () => {
  it('以有限并发（5–10 路）执行，并同步等待全量完成后返回准确计数', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => user(String(i), { rpm: 50, maxConcurrency: 4 }));
    const { client, patches, peakInFlight } = fakeClient(rows, { delayMs: 5 });

    const result = await applyUserDefaultsToUsers({}, client);

    // 同步等待：函数返回时全部 PATCH 已完成
    expect(patches).toHaveLength(40);
    expect(result).toMatchObject({ scanned: 40, updated: 40, failed: 0, skipped: 0 });
    expect(peakInFlight()).toBeGreaterThan(1);
    expect(peakInFlight()).toBeLessThanOrEqual(10);
  });

  it('网关整单 400 计入 failed、原值不被覆盖、原因可区分，其余用户继续', async () => {
    const { client, patches } = fakeClient(
      [user('a', { rpm: 50, maxConcurrency: 4 }), user('b', { rpm: 50, maxConcurrency: 4 })],
      { reject400On: ['a'] }
    );

    const result = await applyUserDefaultsToUsers({}, client);

    expect(result.failed).toBe(1);
    expect(result.updated).toBe(1);
    expect(result.gatewayRejected).toBe(1);
    expect(result.failureReasons.join(' ')).toContain('is not supported');
    // 被 400 拒绝的用户没有成功写入记录（网关侧校验在写入之前，原值保持）
    expect(patches.map((patch) => patch.path)).toEqual(['/api/admin/users/b']);
  });
});

describe('key 侧不回填（R2-7）', () => {
  it('回填只 PATCH 用户，不触碰 api_keys', async () => {
    const { client, keyCalls } = fakeClient([user('a', { rpm: 50, maxConcurrency: 4 })]);

    await applyUserDefaultsToUsers({}, client);

    expect(keyCalls).toEqual([]);
  });
});
