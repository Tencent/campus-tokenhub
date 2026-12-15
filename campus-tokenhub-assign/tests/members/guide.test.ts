/**
 * 成员使用指引页：纯静态内容，不读库、不调腾讯云。
 *
 * 断言四段结构、两个腾讯云外链与「新窗口打开」的安全属性、发票抬头归属，
 * 并确认凭据缺失时不会被降级文案污染（该页不依赖 `isMemberAccountConfigured`）。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import GuidePage from '@/app/(portal)/members/guide/page';
import { TENCENT_CLOUD_CONSOLE_URL, TOKENHUB_OVERVIEW_URL } from '@/lib/members/links';

vi.mock('@/lib/auth/current', () => ({ requireCurrentSession: async () => ({ octafuse_user_id: 'gw-1' }) }));
vi.mock('@/lib/gateway/users', () => ({ getUser: async () => ({ user_type: 'teacher' }) }));
vi.mock('@/lib/config', () => ({ getConfig: () => ({ modes: { memberEnabled: true } }) }));
async function render() {
  return renderToStaticMarkup(await GuidePage());
}

describe('成员使用指引页', () => {
  it('渲染四段结构', async () => {
    const html = await render();

    for (const heading of ['什么时候需要成员账号', '怎么申请', '开通后三步', '注意事项']) {
      expect(html).toContain(heading);
    }
  });

  it('三步包含激活、登录、购买', async () => {
    const html = await render();

    expect(html).toContain('激活账号');
    expect(html).toContain('登录腾讯云');
    expect(html).toContain('购买 TokenHub');
  });

  it('外链指向集中管理的常量地址并在新窗口打开', async () => {
    const html = await render();

    expect(html).toContain(TENCENT_CLOUD_CONSOLE_URL);
    expect(html).toContain(TOKENHUB_OVERVIEW_URL);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('noreferrer');
  });

  it('说明账单归成员、开票主体是学校，且不再展开账单与部门的关系', async () => {
    const html = await render();

    expect(html).toContain('开票主体是学校');
    // 不能再暗示成员账号能开出自己名下抬头的发票
    expect(html).not.toContain('自己名下的独立账单与发票');
    // 注意事项不再单列「账单/发票」「所属部门与账单归属」两条
    expect(html).not.toContain('不决定账单归属');
  });

  it('不包含成员申请未开放时的降级文案', async () => {
    expect(await render()).not.toContain('暂未开放');
  });
});
