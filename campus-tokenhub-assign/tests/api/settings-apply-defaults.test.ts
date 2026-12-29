/**
 * 「保存时一并刷新存量用户」：勾选开关 → 保存即写网关，不再有独立的「覆盖全部用户」按钮。
 *
 * 三个不能退化的性质：
 * - 没勾选时保存绝不碰网关（保存只是改本地配置）；
 * - 勾选时批量写发生在配置落库之后，且是覆盖模式；
 * - 批量写失败不回滚配置，只把原因回给页面（管理员可再点一次保存重试）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PUT } from '@/app/api/portal/settings/route';
import { resetConfigCache } from '@/lib/config';
import { resetOverlayForTests } from '@/lib/config/overlay';
import { resetConfigStoreCache, setConfigRepoOverride } from '@/lib/config/store';
import { signSession } from '@/lib/auth/session';
import { membersBaseEnv, stubAdminRoster } from '../helpers/members';
import { memoryConfigRepo } from '../helpers/config';

const applyState = vi.hoisted(() => {
  class DefaultQuotaMissingError extends Error {}
  return {
    calls: [] as { overwrite?: boolean }[],
    error: null as Error | null,
    result: {
      scanned: 6,
      updated: 6,
      overwritten: 6,
      skipped: 0,
      failed: 0,
      overwrite: true,
    },
    DefaultQuotaMissingError,
  };
});

vi.mock('@/lib/gateway/user-defaults', () => ({
  DefaultQuotaMissingError: applyState.DefaultQuotaMissingError,
  applyUserDefaultsToUsers: async (options: { overwrite?: boolean } = {}) => {
    applyState.calls.push(options);
    if (applyState.error) throw applyState.error;
    return applyState.result;
  },
}));

const ADMIN_EMAIL = 'admin@school.edu.cn';
const ADMIN_SUB = '7:17915';
const original = { ...process.env };

async function request(body: unknown): Promise<Request> {
  const token = await signSession({
    sub: ADMIN_SUB,
    email: ADMIN_EMAIL,
    name: '管理员',
    octafuseUserId: null,
  });
  return new Request('http://portal.test/api/portal/settings', {
    method: 'PUT',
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
  process.env = { ...original, ...membersBaseEnv };
  resetConfigCache();
  resetOverlayForTests();
  resetConfigStoreCache();
  stubAdminRoster([ADMIN_SUB]);
  applyState.calls = [];
  applyState.error = null;
  delete process.env.NEXT_RUNTIME;
});

afterEach(() => {
  process.env = { ...original };
  resetConfigCache();
  resetOverlayForTests();
  resetConfigStoreCache();
});

describe('保存时刷新存量用户', () => {
  it('没勾选时不写网关，响应只有 ok', async () => {
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);

    const response = await PUT(
      await request({ values: { defaultRateLimitRpm: 60 }, overwriteExistingUsers: false })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ ok: true });
    expect(applyState.calls).toHaveLength(0);
    expect(state.values.defaultRateLimitRpm).toBe(60);
  });

  it('勾选后保存：先落库再按覆盖模式刷新，响应带回写入统计', async () => {
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);

    const response = await PUT(
      await request({ values: { defaultRateLimitRpm: 60 }, overwriteExistingUsers: true })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(applyState.calls).toEqual([{ overwrite: true }]);
    expect(state.values.defaultRateLimitRpm).toBe(60);
    expect(body.defaults).toMatchObject({ updated: 6, overwritten: 6 });
    expect(body.defaults_error).toBeUndefined();
  });

  it('只勾选不改字段也能保存（空 values）', async () => {
    const { repo } = memoryConfigRepo();
    setConfigRepoOverride(repo);

    const response = await PUT(await request({ values: {}, overwriteExistingUsers: true }));

    expect(response.status).toBe(200);
    expect(applyState.calls).toHaveLength(1);
  });

  it('批量写失败只回错误字段：配置已保存，不算保存失败', async () => {
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);
    applyState.error = new applyState.DefaultQuotaMissingError('未配置开户默认额度与默认限流');

    const response = await PUT(
      await request({ values: { defaultRateLimitRpm: 60 }, overwriteExistingUsers: true })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.defaults).toBeUndefined();
    expect(body.defaults_error).toContain('未配置开户默认额度与默认限流');
    expect(state.values.defaultRateLimitRpm).toBe(60);
  });

  it('overwriteExistingUsers 不是布尔值时拒绝，且不落库', async () => {
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);

    const response = await PUT(
      await request({ values: { defaultRateLimitRpm: 60 }, overwriteExistingUsers: 'yes' })
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.code).toBe('invalid_overwrite_existing_users');
    expect(state.calls.write).toBe(0);
    expect(applyState.calls).toHaveLength(0);
  });

  it('显式动作 applyToUnlimited 才把默认并发写给「当前为不限」的用户', async () => {
    const { repo } = memoryConfigRepo();
    setConfigRepoOverride(repo);

    const response = await PUT(
      await request({ values: {}, overwriteExistingUsers: false, applyToUnlimited: true })
    );

    expect(response.status).toBe(200);
    expect(applyState.calls).toEqual([{ overwrite: false, applyToUnlimited: true }]);
  });

  it('不传 applyToUnlimited 时不带上该选项（默认保持「不限」）', async () => {
    const { repo } = memoryConfigRepo();
    setConfigRepoOverride(repo);

    const response = await PUT(
      await request({ values: {}, overwriteExistingUsers: true })
    );

    expect(response.status).toBe(200);
    expect(applyState.calls).toEqual([{ overwrite: true }]);
  });

  it('applyToUnlimited 不是布尔值时拒绝，且不落库', async () => {
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);

    const response = await PUT(await request({ values: {}, applyToUnlimited: 'yes' }));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.code).toBe('invalid_apply_to_unlimited');
    expect(state.calls.write).toBe(0);
    expect(applyState.calls).toHaveLength(0);
  });
});
