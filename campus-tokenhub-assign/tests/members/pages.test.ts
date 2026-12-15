/**
 * 成员页面入口：配置缺失时降级、非管理员被挡、申请单状态机沿用迁移规则。
 *
 * 页面是 Server Component，直接调用后渲染为静态 HTML；会话与管理员判定用 mock 注入，
 * 避免测试依赖真实登录态与数据库名单。
 */
vi.mock('@/lib/gateway/users', () => ({ getUser: async () => ({ user_type: 'teacher' }) }));
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetConfigCache } from '@/lib/config';
import { resetConfigStoreCache, setConfigRepoOverride } from '@/lib/config/store';
import { assertTransition, canEditContact, canSubmit } from '@/lib/members/rules';
import type { MemberApplication } from '@/lib/members/types';
import MembersPage from '@/app/(portal)/members/page';
import ReviewPage from '@/app/(portal)/members/review/page';
import { memoryConfigRepo } from '../helpers/config';

const mocks = vi.hoisted(() => ({
  redirect: vi.fn((url: string): never => {
    throw new Error(`redirect:${url}`);
  }),
  isMemberAdmin: vi.fn(async () => false),
  readStore: vi.fn(async (): Promise<unknown[]> => []),
}));

// 页面在「功能可用」分支会渲染真实的 ApplicationForm（客户端组件），它依赖 useRouter
vi.mock('next/navigation', () => ({
  redirect: mocks.redirect,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
// 申请单来自数据库：页面测试只关心「拿到某种状态的单子后渲染什么」，存储层换成可注入的 mock
vi.mock('@/lib/members/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/members/store')>();
  return { ...actual, readStore: mocks.readStore };
});
vi.mock('@/lib/members/access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/members/access')>();
  return { ...actual, isMemberAdmin: mocks.isMemberAdmin };
});
vi.mock('@/lib/auth/current', () => ({
  requireCurrentSession: vi.fn(async () => ({
    sub: '7:17915',
    email: 'teacher@school.edu',
    name: '张三',
    octafuse_user_id: 'gw-1',
    admin: false,
    iat: 0,
    exp: 0,
  })),
}));

const BASE_ENV = {
  OCTAFUSE_ADMIN_BASE: 'http://gateway.test:8789',
  OCTAFUSE_PROXY_BASE: 'http://gateway.test:8790',
  OCTAFUSE_ADMIN_API_KEY: 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035',
  OCTAFUSE_EXTERNAL_SYSTEM: 'campus-tokenhub',
  SESSION_SECRET: 'members-pages-test-session-secret-32',
  PUBLIC_BASE_URL: 'http://portal.test',
};

const original = { ...process.env };

/** 成员链路只认真实腾讯云凭据：需要「功能可用」的用例先把 CAM 凭据配上 */
function enableMemberAccount(): void {
  process.env.TENCENTCLOUD_SECRET_ID = 'test-secret-id';
  process.env.TENCENTCLOUD_SECRET_KEY = 'test-secret-key';
  resetConfigCache();
}

beforeEach(() => {
  process.env = { ...original, ...BASE_ENV };
  delete process.env.TENCENTCLOUD_SECRET_ID;
  delete process.env.TENCENTCLOUD_SECRET_KEY;
  resetConfigCache();
  resetConfigStoreCache();
  // 成员可用性判定会读配置库里的探测结论：注入内存仓库，页面测试不连数据库
  setConfigRepoOverride(memoryConfigRepo().repo);
  mocks.redirect.mockClear();
  mocks.isMemberAdmin.mockReset();
  mocks.isMemberAdmin.mockResolvedValue(false);
  mocks.readStore.mockReset();
  mocks.readStore.mockResolvedValue([]);
});

afterEach(() => {
  process.env = { ...original };
  resetConfigCache();
  resetConfigStoreCache();
});

function application(status: MemberApplication['status']): MemberApplication {
  return { status } as MemberApplication;
}

/** 完整申请单：页面渲染状态卡与三步卡时会读到这些字段 */
function fullApplication(overrides: Partial<MemberApplication> = {}): MemberApplication {
  return {
    id: 'app-1',
    applicantSub: '7:17915',
    applicantName: '张三',
    userId: 17915,
    memberName: '张三-17915',
    email: 'zhangsan@school.edu',
    countryCode: '86',
    phone: '13800000000',
    departmentPath: '教务处',
    resolvedNodeId: 42,
    resolvedNodePath: '教务处',
    remark: 'portal:7:17915',
    status: 'active',
    uin: '100012345678',
    errorCode: null,
    errorMessage: null,
    tencentRequestId: null,
    reviewNote: null,
    reviewedBy: 'admin',
    reviewedAt: '2026-12-01T00:00:00.000Z',
    provisioningStartedAt: null,
    removingStartedAt: null,
    deletedAt: null,
    deleteRequestId: null,
    deleteError: null,
    lastAttemptAt: null,
    revision: 0,
    events: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('/members 未配置成员服务', () => {
  it('显示「暂未开放」降级页而不是 500 / 空白', async () => {
    const html = renderToStaticMarkup(await MembersPage());

    expect(html).toContain('成员账号申请暂未开放');
    expect(html).toContain('系统设置');
    // 降级页不渲染申请表单，也不把内部配置项名抛给老师
    expect(html).not.toContain('<form');
    expect(html).not.toContain('MEMBER_ACCOUNT_PROVIDER');
    // 功能不可用时不给指引入口：点过去也没有可申请的东西
    expect(html).not.toContain('/members/guide');
  });
});

describe('/members 页头引导', () => {
  it('功能可用时页头出现使用指引入口', async () => {
    enableMemberAccount();

    const html = renderToStaticMarkup(await MembersPage());

    expect(html).toContain('/members/guide');
    expect(html).toContain('使用指引');
  });
});

describe('/members/review 权限', () => {
  it('非管理员被挡回成员首页，不渲染审核列表', async () => {
    await expect(ReviewPage()).rejects.toThrow('redirect:/members');
    expect(mocks.redirect).toHaveBeenCalledWith('/members');
  });
});

describe('/members 已开通的三步流程', () => {
  it('active 在状态卡下方渲染三步流程卡', async () => {
    enableMemberAccount();
    mocks.readStore.mockResolvedValue([fullApplication()]);

    const html = renderToStaticMarkup(await MembersPage());

    expect(html).toContain('开通后三步');
    expect(html).toContain('激活账号');
    expect(html).toContain('登录腾讯云');
    expect(html).toContain('购买 TokenHub');
  });

  it('pending 不渲染三步流程卡', async () => {
    enableMemberAccount();
    mocks.readStore.mockResolvedValue([fullApplication({ status: 'pending', uin: null })]);

    const html = renderToStaticMarkup(await MembersPage());

    expect(html).toContain('我的成员账号申请');
    expect(html).not.toContain('开通后三步');
  });
});

describe('申请单状态机（迁移规则）', () => {
  it('可重新提交的状态保持原样', () => {
    for (const status of ['needs_email', 'needs_phone', 'rejected', 'failed', 'deleted'] as const) {
      expect(canSubmit(application(status))).toBe(true);
    }
    expect(canSubmit(application('pending'))).toBe(false);
    expect(canSubmit(application('active'))).toBe(false);
    expect(canSubmit(null)).toBe(true);
  });

  it('只允许表内迁移，终态 active 不能回到 pending', () => {
    expect(() => assertTransition('pending', 'provisioning')).not.toThrow();
    expect(() => assertTransition('failed', 'pending')).not.toThrow();
    expect(() => assertTransition('active', 'pending')).toThrow();
    expect(() => assertTransition('provisioning', 'rejected')).toThrow();
  });

  it('待审核期间允许本人修改联系方式', () => {
    expect(canEditContact(application('pending'))).toBe(true);
    expect(canEditContact(application('active'))).toBe(false);
  });
});
