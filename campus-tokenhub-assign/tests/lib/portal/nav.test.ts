import { describe, expect, it } from 'vitest';
import { buildNav, isNavItemActive, resolveActiveHref } from '@/lib/portal/nav';

const BASE = {
  isAdmin: false,
  showSetup: false,
  showSettings: false,
  adminBase: null,
  memberReady: true,
} as const;

describe('导航按模式渲染', () => {
  it('assign 模式普通用户：四个采买入口，无成员入口', () => {
    const nav = buildNav({ ...BASE, mode: 'assign' });

    expect(nav.user.map((item) => item.label)).toEqual([
      '我的算力',
      '模型集市',
      '数据看板',
      '接入指南',
    ]);
    expect(nav.admin).toEqual([]);
    expect(nav.user.some((item) => item.href.includes('/members'))).toBe(false);
  });

  it('assign 模式管理员：初始化、运营活动、管理员、系统设置、网关后台，不含成员审核', () => {
    const nav = buildNav({
      ...BASE,
      mode: 'assign',
      isAdmin: true,
      showSetup: true,
      showSettings: true,
      adminBase: 'http://admin.test',
    });

    expect(nav.admin.map((item) => item.label)).toEqual([
      '初始化',
      '运营活动',
      '管理员',
      '系统设置',
      '网关管理后台',
    ]);
    expect(nav.admin.some((item) => item.label === '成员审核')).toBe(false);
  });

  it('member 模式普通用户：成员账号 + 使用指引，没有采买入口', () => {
    const nav = buildNav({ ...BASE, mode: 'member' });

    expect(nav.user.map((item) => item.label)).toEqual(['成员账号', '使用指引']);
    expect(nav.user[0].href).toBe('/members');
    expect(nav.user[1].href).toBe('/members/guide');
    expect(nav.admin).toEqual([]);
    expect(nav.user.some((item) => item.href === '/models')).toBe(false);
  });

  it('member 模式管理员：成员账号 + 使用指引 + 成员审核 / 管理员 / 系统设置，不含采买专属入口', () => {
    const nav = buildNav({
      ...BASE,
      mode: 'member',
      isAdmin: true,
      showSetup: true,
      showSettings: true,
      adminBase: 'http://admin.test',
    });

    expect(nav.user.map((item) => item.label)).toEqual(['成员账号', '使用指引']);
    expect(nav.admin.map((item) => item.label)).toEqual(['成员审核', '管理员', '系统设置']);

    const labels = [...nav.user, ...nav.admin].map((item) => item.label);
    for (const hidden of ['我的算力', '模型集市', '数据看板', '接入指南', '运营活动', '初始化', '网关管理后台']) {
      expect(labels).not.toContain(hidden);
    }
  });

  it('管理员组并集：管理员与系统设置两种模式都在，站外后台只在 assign 模式出现', () => {
    const assign = buildNav({
      ...BASE,
      mode: 'assign',
      isAdmin: true,
      showSettings: true,
      adminBase: 'http://admin.test',
    });
    const member = buildNav({
      ...BASE,
      mode: 'member',
      isAdmin: true,
      showSettings: true,
      adminBase: 'http://admin.test',
    });

    for (const mode of [assign, member]) {
      expect(mode.admin.map((item) => item.label)).toEqual(
        expect.arrayContaining(['管理员', '系统设置'])
      );
    }
    expect(assign.admin.some((item) => item.external)).toBe(true);
    expect(member.admin.some((item) => item.external)).toBe(false);
  });

  it('成员功能不可用时 member 模式不渲染成员入口，避免点进降级页', () => {
    const nav = buildNav({ ...BASE, mode: 'member', memberReady: false, isAdmin: true });

    expect(nav.user).toEqual([]);
    expect(nav.admin.map((item) => item.label)).toEqual(['管理员']);
  });

  it('showSetup 是服务端算好的权限位：非管理员在 assign 模式也能看到初始化', () => {
    const nav = buildNav({ ...BASE, mode: 'assign', showSetup: true, showSettings: true });

    expect(nav.admin.map((item) => item.label)).toEqual(['初始化']);
  });

  it('没有网关后台地址时不渲染外链', () => {
    const nav = buildNav({ ...BASE, mode: 'assign', isAdmin: true, adminBase: null });

    expect(nav.admin.some((item) => item.external)).toBe(false);
  });

  it('NavGroups 结构保持 { user, admin } 两个数组（合并回归）', () => {
    const nav = buildNav({ ...BASE, mode: 'assign' });

    expect(Object.keys(nav).sort()).toEqual(['admin', 'user']);
    expect(Array.isArray(nav.user)).toBe(true);
    expect(Array.isArray(nav.admin)).toBe(true);
  });
});

describe('active 判定与高亮唯一性', () => {
  it('按路径段前缀命中，站外链接不参与', () => {
    expect(isNavItemActive('/models/gpt-4', '/models')).toBe(true);
    expect(isNavItemActive('/models', '/models')).toBe(true);
    expect(isNavItemActive('/models-archive', '/models')).toBe(false);
    expect(isNavItemActive('/settings/admins', '/settings/admins')).toBe(true);
    expect(isNavItemActive('/settings', '/settings/admins')).toBe(false);
    expect(isNavItemActive('/overview', 'http://admin.test')).toBe(false);
  });

  const ADMIN_HREFS = [
    '/overview',
    '/models',
    '/dashboard',
    '/guide',
    '/activities',
    '/settings/admins',
    '/settings',
  ];

  it('父子入口不同时高亮：管理员名单页只亮「管理员」', () => {
    expect(isNavItemActive('/settings/admins', '/settings')).toBe(true);
    expect(resolveActiveHref('/settings/admins', ADMIN_HREFS)).toBe('/settings/admins');
  });

  it('系统设置页只高亮「系统设置」，其子页仍由「系统设置」兜底', () => {
    expect(resolveActiveHref('/settings', ADMIN_HREFS)).toBe('/settings');
    expect(resolveActiveHref('/settings/branding', ADMIN_HREFS)).toBe('/settings');
  });

  it('带 query 的 href 不因字符串更长而抢走高亮', () => {
    const hrefs = ['/settings', '/settings/admins?tab=active'];
    expect(resolveActiveHref('/settings/admins', hrefs)).toBe('/settings/admins?tab=active');
    expect(resolveActiveHref('/settings', ['/settings?tab=1', '/settings/admins'])).toBe(
      '/settings?tab=1'
    );
  });

  it('整份导航里任一页面最多一个入口命中', () => {
    const nav = buildNav({
      ...BASE,
      mode: 'assign',
      isAdmin: true,
      showSetup: true,
      showSettings: true,
      adminBase: 'http://admin.test',
    });
    const hrefs = [...nav.user, ...nav.admin]
      .filter((item) => !item.external)
      .map((item) => item.href);

    for (const href of hrefs) {
      expect(resolveActiveHref(href, hrefs)).toBe(href);
    }
  });
});
