/**
 * 成员可用性与模式联动：切换器显隐、接口的 403 / 503 语义、探测时效。
 *
 * 这些判定分散在布局、页面与接口三处，测试按「同一份可用性结论」锁定：
 * - 模式关闭 → 403 `mode_disabled`（入口关了）
 * - 模式开着但 provider / 凭据缺失 → 503 `not_configured`（服务不可用）
 * - 24 小时外的失败探测视为「未知」，不隐藏入口
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/gateway/users', () => ({
  getUser: async (id: string) => ({ user_type: id === 'student' ? 'student' : 'teacher' }),
}));
import { resetConfigCache } from '@/lib/config';
import { refreshConfigOverlay, resetOverlayForTests } from '@/lib/config/overlay';
import { resetConfigStoreCache, setConfigRepoOverride } from '@/lib/config/store';
import { isMemberAccountConfigured, isProbeStale, resolveModeAvailability } from '@/lib/members/access';
import { ModeSwitch } from '@/components/portal/ModeSwitch';
import { GET, POST } from '@/app/api/portal/members/route';
import { memoryConfigRepo } from '../helpers/config';
import { memberRequest, membersBaseEnv, resetMembersEnv } from '../helpers/members';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const BOTH = { assignEnabled: true, memberEnabled: true, defaultMode: 'assign' } as const;
const ASSIGN_ONLY = { assignEnabled: true, memberEnabled: false, defaultMode: 'assign' } as const;
const MEMBER_ONLY = { assignEnabled: false, memberEnabled: true, defaultMode: 'member' } as const;

const original = { ...process.env };

beforeEach(() => {
  process.env = { ...original, ...membersBaseEnv };
  resetMembersEnv();
});

afterEach(() => {
  process.env = { ...original };
  resetConfigCache();
  resetOverlayForTests();
  resetConfigStoreCache();
});

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

describe('isMemberAccountConfigured：只看 CAM 凭据', () => {
  it('凭据缺失 → 不可用（不读库、不影响采买侧）', async () => {
    resetMembersEnv({ TENCENTCLOUD_SECRET_ID: '', TENCENTCLOUD_SECRET_KEY: '' });
    await expect(isMemberAccountConfigured()).resolves.toBe(false);
  });

  it('只配了 SecretId 不够：仍不可用', async () => {
    resetMembersEnv({ TENCENTCLOUD_SECRET_KEY: '' });
    await expect(isMemberAccountConfigured()).resolves.toBe(false);
  });

  it('凭据齐全 → 可用', async () => {
    await expect(isMemberAccountConfigured()).resolves.toBe(true);
  });
});

describe('探测结论的 24 小时时效', () => {
  function repoWithProbeFailure(verifiedAt: string | null) {
    const { repo, state } = memoryConfigRepo();
    state.verify.tencent = {
      group: 'tencent',
      status: 'failed',
      message: 'timeout',
      verifiedAt,
    };
    return repo;
  }

  it('24 小时内的失败隐藏入口', async () => {
    resetMembersEnv({
      TENCENTCLOUD_SECRET_ID: 'secret-id',
      TENCENTCLOUD_SECRET_KEY: 'secret-key',
    });
    setConfigRepoOverride(repoWithProbeFailure(hoursAgo(1)));

    await expect(isMemberAccountConfigured()).resolves.toBe(false);
  });

  it('超过 24 小时的失败视为未知，不隐藏入口', async () => {
    resetMembersEnv({
      TENCENTCLOUD_SECRET_ID: 'secret-id',
      TENCENTCLOUD_SECRET_KEY: 'secret-key',
    });
    setConfigRepoOverride(repoWithProbeFailure(hoursAgo(25)));

    expect(isProbeStale(hoursAgo(25))).toBe(true);
    await expect(isMemberAccountConfigured()).resolves.toBe(true);
  });

  it('没有时间戳的失败按未知处理', () => {
    expect(isProbeStale(null)).toBe(true);
    expect(isProbeStale('not-a-date')).toBe(true);
    expect(isProbeStale(new Date().toISOString())).toBe(false);
  });
});

describe('resolveModeAvailability：切换器显隐', () => {
  it('凭据缺失时切换器不渲染（两模式都开着）', async () => {
    resetMembersEnv({ TENCENTCLOUD_SECRET_ID: '', TENCENTCLOUD_SECRET_KEY: '' });

    await expect(resolveModeAvailability(BOTH)).resolves.toEqual({
      memberReady: false,
      switcherVisible: false,
    });

    const html = renderToStaticMarkup(
      createElement(ModeSwitch, { currentMode: 'assign', modes: BOTH, memberReady: false })
    );
    expect(html).toBe('');
  });

  it('成员可用且两模式开启时才渲染切换器', async () => {
    resetMembersEnv();

    await expect(resolveModeAvailability(BOTH)).resolves.toEqual({
      memberReady: true,
      switcherVisible: true,
    });

    const html = renderToStaticMarkup(
      createElement(ModeSwitch, { currentMode: 'assign', modes: BOTH, memberReady: true })
    );
    expect(html).toContain('学校配额');
    expect(html).toContain('个人自费');
  });

  it('只开一种模式时不渲染切换器', async () => {
    resetMembersEnv();
    await expect(resolveModeAvailability(ASSIGN_ONLY)).resolves.toEqual({
      memberReady: false,
      switcherVisible: false,
    });
    await expect(resolveModeAvailability(MEMBER_ONLY)).resolves.toEqual({
      memberReady: true,
      switcherVisible: false,
    });
  });
});

describe('/api/portal/members 的失败语义', () => {
  it('CAM 凭据缺失 → 503 not_configured（不是 403）', async () => {
    resetMembersEnv({ TENCENTCLOUD_SECRET_ID: '', TENCENTCLOUD_SECRET_KEY: '' });
    const request = await memberRequest('http://portal.test/api/portal/members', {
      body: { email: 'a@school.edu', countryCode: '86', phone: '13800000000', departmentPath: '信息中心' },
    });

    const response = await POST(request);
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe('not_configured');
  });

  it('GET 同样在 CAM 凭据缺失时返回 503 not_configured', async () => {
    resetMembersEnv({ TENCENTCLOUD_SECRET_ID: '', TENCENTCLOUD_SECRET_KEY: '' });
    const request = await memberRequest('http://portal.test/api/portal/members', { method: 'GET' });
    const response = await GET(request);

    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe('not_configured');
  });

  it('成员模式关闭 → 403 mode_disabled（优先于凭据判定）', async () => {
    resetMembersEnv();
    const { repo } = memoryConfigRepo({ modeAssignEnabled: true, modeMemberEnabled: false });
    setConfigRepoOverride(repo);
    await refreshConfigOverlay();

    const request = await memberRequest('http://portal.test/api/portal/members', {
      body: { email: 'a@school.edu', countryCode: '86', phone: '13800000000', departmentPath: '信息中心' },
    });
    const response = await POST(request);

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe('mode_disabled');
  });
});
