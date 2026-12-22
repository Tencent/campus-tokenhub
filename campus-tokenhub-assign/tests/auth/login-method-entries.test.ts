import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import {
  LoginMethodEntries,
  type LoginMethodEntry,
} from '@/components/auth/LoginMethodEntries';

/**
 * 多登录方式并存时的入口呈现。
 *
 * 这里只做服务端渲染断言（测试环境是 node，没有 DOM）：入口是否都露出来、
 * 默认选中谁、未选中的面板是否还没挂载。点击切换由浏览器里的组件状态负责。
 */

const OAUTH2_ENTRY: LoginMethodEntry = {
  key: 'oauth2',
  title: '统一身份认证',
  hint: '跳转学校登录页，用学校账号登录',
  icon: 'shield',
  panel: createElement('p', null, 'OAUTH2-PANEL'),
};

const CAS_ENTRY: LoginMethodEntry = {
  key: 'cas',
  title: '统一身份认证（CAS）',
  hint: '跳转学校 CAS，用学校账号登录',
  icon: 'shield',
  panel: createElement('p', null, 'CAS-PANEL'),
};

const WECOM_ENTRY: LoginMethodEntry = {
  key: 'wecom',
  title: '企业微信',
  hint: '扫码登录，或在企微内免密进入',
  icon: 'qr',
  panel: createElement('p', null, 'WECOM-PANEL'),
};

const PASSWORD_ENTRY: LoginMethodEntry = {
  key: 'local',
  title: '账号密码',
  hint: '用学号 / 工号和口令直接登录',
  icon: 'lock',
  panel: createElement('p', null, 'PASSWORD-PANEL'),
};

function render(
  overrides: Partial<Parameters<typeof LoginMethodEntries>[0]> = {}
): string {
  return renderToString(
    createElement(LoginMethodEntries, {
      entries: [OAUTH2_ENTRY, PASSWORD_ENTRY],
      ...overrides,
    })
  );
}

describe('LoginMethodEntries（多种登录方式并存）', () => {
  it('每个入口都露出来，并带各自的一句话说明', () => {
    const html = render();

    expect(html).toContain('role="tablist"');
    expect(html).toContain('选择登录方式');
    expect(html).toContain('统一身份认证');
    expect(html).toContain('跳转学校登录页，用学校账号登录');
    expect(html).toContain('账号密码');
    expect(html).toContain('用学号 / 工号和口令直接登录');
  });

  it('默认选中第一个入口，且只挂载它的面板', () => {
    const html = render();

    expect(html).toMatch(/id="login-tab-oauth2"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="login-tab-local"[^>]*aria-selected="false"/);
    expect(html).toContain('OAUTH2-PANEL');
    // 另一侧第一次被选中才挂载：打开登录页不会顺带请求口令 / 企微二维码接口
    expect(html).not.toContain('PASSWORD-PANEL');
  });

  it('默认入口可指定：默认账号密码时只挂载口令面板', () => {
    const html = render({ defaultKey: 'local' });

    expect(html).toMatch(/id="login-tab-local"[^>]*aria-selected="true"/);
    expect(html).toContain('PASSWORD-PANEL');
    expect(html).not.toContain('OAUTH2-PANEL');
  });

  it('未选中的一侧只是隐藏：面板容器仍在，便于切换后保留已输入内容', () => {
    // 面板容器用 class="hidden" 隐藏，而不是条件卸载
    const html = render({ defaultKey: 'local' });
    expect(html).toContain('id="login-panel-oauth2"');
    expect(html).toContain('id="login-panel-local"');
    expect(html).toMatch(/id="login-panel-oauth2"[^>]*class="hidden"/);
  });

  it('defaultKey 不在集合里时回落第一个入口', () => {
    const html = render({ defaultKey: 'not-enabled' });

    expect(html).toMatch(/id="login-tab-oauth2"[^>]*aria-selected="true"/);
    expect(html).toContain('OAUTH2-PANEL');
  });

  it('多种 SSO 协议与账号密码同时启用时，四个入口都在且只挂载默认那个面板', () => {
    const html = render({
      entries: [OAUTH2_ENTRY, CAS_ENTRY, WECOM_ENTRY, PASSWORD_ENTRY],
    });

    for (const key of ['oauth2', 'cas', 'wecom', 'local']) {
      expect(html).toContain(`id="login-tab-${key}"`);
      expect(html).toContain(`id="login-panel-${key}"`);
    }
    expect(html).toContain('统一身份认证（CAS）');
    expect(html).toContain('企业微信');
    // 只有默认选中的面板挂载：企微二维码接口不会被顺带请求
    expect(html).toContain('OAUTH2-PANEL');
    expect(html).not.toContain('CAS-PANEL');
    expect(html).not.toContain('WECOM-PANEL');
    expect(html).not.toContain('PASSWORD-PANEL');
  });

  it('没有入口时什么都不渲染', () => {
    expect(render({ entries: [] })).toBe('');
  });
});
