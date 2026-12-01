import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { isRosterEmpty, rosterNoticeContent, rosterNoticeKind } from '@/lib/admin/roster-notice';
import { RosterEmptyNotice } from '@/components/admin/RosterEmptyNotice';

describe('isRosterEmpty', () => {
  it('空数组视为空', () => {
    expect(isRosterEmpty([])).toBe(true);
  });

  it('只有引导期账号（local:）仍视为空', () => {
    expect(isRosterEmpty(['local:ops-admin'])).toBe(true);
    expect(isRosterEmpty(['LOCAL:ops-admin', 'local:other'])).toBe(true);
  });

  it('有真实 SSO 身份时不为空', () => {
    expect(isRosterEmpty(['100315:17915'])).toBe(false);
    expect(isRosterEmpty(['local:ops-admin', '100315:17915'])).toBe(false);
  });
});

describe('rosterNoticeKind', () => {
  it('名单为空时提示 empty', () => {
    expect(rosterNoticeKind([], false)).toBe('empty');
  });

  it('名单非空时无提示', () => {
    expect(rosterNoticeKind(['100315:17915'], false)).toBeNull();
  });

  it('读不到名单时优先提示 degraded', () => {
    expect(rosterNoticeKind([], true)).toBe('degraded');
    expect(rosterNoticeKind(['100315:17915'], true)).toBe('degraded');
  });
});

describe('rosterNoticeContent', () => {
  it('空名单文案用用户能懂的说法，不出现内部术语「认领」', () => {
    const content = rosterNoticeContent('empty');
    expect(content.title).toContain('自动成为全局管理员');
    expect(content.body).toContain('全局管理员');
    expect(content.body).toContain('学校账号登录');
    expect(`${content.title}${content.body}`).not.toContain('认领');
  });

  it('权限描述贴合成员站：只提成员审核与系统设置，不抄统一采买站的运营活动与网关后台', () => {
    const body = rosterNoticeContent('empty').body;
    expect(body).toContain('审核成员申请');
    expect(body).not.toContain('运营活动');
    expect(body).not.toContain('网关管理后台');
  });

  it('读不到名单的文案不把环境变量名抛给管理员', () => {
    const content = rosterNoticeContent('degraded');
    expect(content.title).not.toBe(rosterNoticeContent('empty').title);
    expect(content.body).not.toContain('PORTAL_DATABASE_URL');
  });
});

describe('RosterEmptyNotice', () => {
  it('渲染为 role=alert 并带关键文案', () => {
    const html = renderToStaticMarkup(createElement(RosterEmptyNotice, { kind: 'empty' }));

    expect(html).toContain('role="alert"');
    expect(html).toContain('自动成为全局管理员');
  });

  it('degraded 渲染读不到名单的文案', () => {
    const html = renderToStaticMarkup(createElement(RosterEmptyNotice, { kind: 'degraded' }));

    expect(html).toContain('role="alert"');
    expect(html).toContain('读不到管理员名单');
  });
});
