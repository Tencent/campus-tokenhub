import { describe, expect, it, vi } from 'vitest';

/**
 * 埋点维度改为「模式」（组 7.4）。
 *
 * `site` 列保留 `assign` / `member` 两值，但语义从「站点」改为「当前模式」：
 * - 页面访问按路径所属模式写；
 * - 登录事件按落地模式写。
 *
 * 这里直接观察 recorder 调用的底层实例：同一份数据库写入逻辑按模式分派，
 * 不会把成员页访问写进采买维度。
 */

type Write = { site: string; kind: 'login' | 'page'; value: string };

const state = vi.hoisted(() => ({
  writes: [] as Write[],
  sites: [] as string[],
}));

vi.mock('@campus/portal-activity', () => ({
  normalizeVisitPath: (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    const path = raw.split('?')[0].split('#')[0];
    if (!path.startsWith('/') || path.startsWith('//')) return null;
    return path;
  },
  createActivityRecorder: (options: { site: string }) => {
    state.sites.push(options.site);
    return {
      site: options.site,
      recordLogin: async (input: { sub: string }) => {
        state.writes.push({ site: options.site, kind: 'login', value: input.sub });
      },
      recordPageView: async (_sub: string, path: string) => {
        state.writes.push({ site: options.site, kind: 'page', value: path });
      },
      pruneIfDue: async () => {},
    };
  },
}));

vi.mock('@/lib/db/portal-db', () => ({
  isPortalDbConfigured: () => true,
  getDb: () => ({ query: async () => ({ rows: [] }) }),
}));

vi.mock('@/lib/activity/enabled', () => ({
  isActivityEnabled: () => true,
}));

import { activityRecorder, activitySiteForMode, activitySiteForPath } from '@/lib/activity/recorder';

describe('site 按路径模式取值', () => {
  it('成员路径归 member，采买路径归 assign', () => {
    expect(activitySiteForPath('/members')).toBe('member');
    expect(activitySiteForPath('/members/review')).toBe('member');
    expect(activitySiteForPath('/overview')).toBe('assign');
    expect(activitySiteForPath('/models/gpt-4')).toBe('assign');
    // 共享页与未登记路径没有独立模式：与 resolveMode 保持一致回退 assign
    expect(activitySiteForPath('/settings')).toBe('assign');
    expect(activitySiteForPath('/unknown-page')).toBe('assign');
  });

  it('落地模式直接映射为 site', () => {
    expect(activitySiteForMode('assign')).toBe('assign');
    expect(activitySiteForMode('member')).toBe('member');
  });

  it('所有取值仍只有 assign / member', () => {
    const values = new Set<string>();
    for (const path of ['/members', '/members/review', '/overview', '/settings', '/x']) {
      values.add(activitySiteForPath(path));
    }
    values.add(activitySiteForMode('assign'));
    values.add(activitySiteForMode('member'));

    expect([...values].sort()).toEqual(['assign', 'member']);
  });
});

describe('recorder 按模式分派写入', () => {
  it('页面访问按路径模式写入', async () => {
    state.writes.length = 0;

    await activityRecorder.recordPageView('u-1', '/members?tab=all');
    await activityRecorder.recordPageView('u-1', '/overview');

    expect(state.writes).toEqual([
      { site: 'member', kind: 'page', value: '/members' },
      { site: 'assign', kind: 'page', value: '/overview' },
    ]);
  });

  it('登录事件按调用方传入的落地模式写入', async () => {
    state.writes.length = 0;

    await activityRecorder.recordLogin({ sub: 'u-1', method: 'password', site: 'member' });
    await activityRecorder.recordLogin({ sub: 'u-2', method: 'oauth2', site: 'assign' });

    expect(state.writes).toEqual([
      { site: 'member', kind: 'login', value: 'u-1' },
      { site: 'assign', kind: 'login', value: 'u-2' },
    ]);
  });

  it('未显式给 site 时登录按 assign 兜底（兼容旧调用）', async () => {
    state.writes.length = 0;

    await activityRecorder.recordLogin({ sub: 'u-3', method: 'cas' });

    expect(state.writes).toEqual([{ site: 'assign', kind: 'login', value: 'u-3' }]);
  });

  it('recorder 创建时仍只接受 assign / member 两个值', () => {
    expect(state.sites.sort()).toEqual(['assign', 'member']);
  });
});
