/**
 * 开通后三步卡的渲染契约：三步标题、邮箱/成员名/Uin 落位、外链地址与安全属性。
 *
 * 组件是纯展示（无状态、无事件），直接当函数调用渲染即可，不需要 DOM 环境。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MemberNextSteps } from '@/components/members/MemberNextSteps';
import { TENCENT_CLOUD_CONSOLE_URL, TOKENHUB_OVERVIEW_URL } from '@/lib/members/links';
import type { MemberApplication } from '@/lib/members/types';

function makeApp(overrides: Partial<MemberApplication> = {}): MemberApplication {
  return {
    email: 'zhangsan@school.edu',
    memberName: '张三-17915',
    uin: '100012345678',
    ...overrides,
  } as MemberApplication;
}

function render(overrides: Partial<MemberApplication> = {}) {
  return renderToStaticMarkup(MemberNextSteps({ application: makeApp(overrides) }));
}

describe('开通后三步卡', () => {
  it('依次渲染激活、登录、购买三步', () => {
    const html = render();

    expect(html).toContain('激活账号');
    expect(html).toContain('登录腾讯云');
    expect(html).toContain('购买 TokenHub');

    expect(html.indexOf('激活账号')).toBeLessThan(html.indexOf('登录腾讯云'));
    expect(html.indexOf('登录腾讯云')).toBeLessThan(html.indexOf('购买 TokenHub'));
  });

  it('第一步显示申请时绑定的邮箱', () => {
    expect(render()).toContain('zhangsan@school.edu');
  });

  it('第二步显示成员名与 Uin；无 Uin 时不渲染该行', () => {
    const withUin = render();
    expect(withUin).toContain('张三-17915');
    expect(withUin).toContain('100012345678');

    const withoutUin = render({ uin: null });
    expect(withoutUin).toContain('张三-17915');
    expect(withoutUin).not.toContain('Uin');
  });

  it('两个外链指向集中管理的常量地址并在新窗口打开', () => {
    const html = render();

    expect(html).toContain(TENCENT_CLOUD_CONSOLE_URL);
    expect(html).toContain(TOKENHUB_OVERVIEW_URL);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('noreferrer');
  });
});
