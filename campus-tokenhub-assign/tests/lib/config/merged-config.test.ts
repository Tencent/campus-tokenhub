/**
 * 合并后的 AppConfig 环境解析：成员链路只对接真实腾讯云 + 模式开关跨字段校验。
 *
 * 这些规则是「双模式合回单应用」后的启动契约：
 * - 没有 provider 开关（`MEMBER_ACCOUNT_PROVIDER` 已废弃），老部署残留也不影响启动；
 * - 成员链路只走真实 organization 接口，没有 mock 实现可放行；
 * - 开启成员模式时 CAM 凭据必须已配置，由保存入口统一拦截。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PUT } from '@/app/api/portal/settings/route';
import { loadConfig, resetConfigCache } from '@/lib/config';
import { resetOverlayForTests } from '@/lib/config/overlay';
import { validateModes } from '@/lib/config/validate';
import { resetConfigStoreCache, setConfigRepoOverride } from '@/lib/config/store';
import { clearAdminRoster, stubAdminRoster } from '../../helpers/admin-roster';
import { memoryConfigRepo } from '../../helpers/config';
import { memberRequest, membersBaseEnv } from '../../helpers/members';

const base = {
  ...membersBaseEnv,
  MEMBER_ACCOUNT_POLICY_TYPE: 'Financial',
};

const original = { ...process.env };

beforeEach(() => {
  process.env = { ...original, ...base };
  delete (process.env as Record<string, string | undefined>).NODE_ENV;
  resetConfigCache();
  resetOverlayForTests();
});

afterEach(() => {
  process.env = { ...original };
  resetConfigCache();
  resetOverlayForTests();
  resetConfigStoreCache();
  clearAdminRoster();
});

describe('成员服务提供方已移除', () => {
  it('AppConfig.memberAccount 不再有 provider 字段', () => {
    const cfg = loadConfig(base);
    expect(Object.prototype.hasOwnProperty.call(cfg.memberAccount, 'provider')).toBe(false);
    expect(cfg.memberAccount.policyType).toBe('Financial');
  });

  it('老部署残留 MEMBER_ACCOUNT_PROVIDER 不报错、也不再生效', () => {
    expect(() =>
      loadConfig({ ...base, MEMBER_ACCOUNT_PROVIDER: 'mock', PORTAL_ALLOW_LOCAL_MOCK: '1' })
    ).not.toThrow();
  });
});

describe('凭据缺失时不能开启成员模式', () => {
  it('validateModes 在开关打开且 CAM 凭据未配置时拒绝', () => {
    expect(() =>
      validateModes(
        { assignEnabled: true, memberEnabled: true, defaultMode: 'assign' },
        { memberCredentialsConfigured: false }
      )
    ).toThrow(/CAM 凭据/);
  });

  it('CAM 凭据已配置时允许开启成员模式', () => {
    expect(() =>
      validateModes(
        { assignEnabled: true, memberEnabled: true, defaultMode: 'assign' },
        { memberCredentialsConfigured: true }
      )
    ).not.toThrow();
  });

  it('关闭成员模式不要求凭据', () => {
    expect(() =>
      validateModes(
        { assignEnabled: true, memberEnabled: false, defaultMode: 'assign' },
        { memberCredentialsConfigured: false }
      )
    ).not.toThrow();
  });

  it('保存入口拦截：凭据未配置时打开成员模式返回 400 且不写库', async () => {
    process.env.TENCENTCLOUD_SECRET_ID = '';
    process.env.TENCENTCLOUD_SECRET_KEY = '';
    resetConfigCache();
    stubAdminRoster(['7:17915']);
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);

    const response = await PUT(
      await memberRequest('http://portal.test/api/portal/settings', {
        method: 'PUT',
        body: { values: { modeMemberEnabled: true } },
      })
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('CAM 凭据');
    expect(state.calls.write).toBe(0);
  });
});

describe('MEMBER_PUBLIC_BASE_URL 退役', () => {
  it('不再进入 AppConfig.portal，也不再参与 URL 校验', () => {
    const cfg = loadConfig({
      ...base,
      MEMBER_PUBLIC_BASE_URL: 'not-a-url',
    });
    expect(Object.prototype.hasOwnProperty.call(cfg.portal, 'memberPublicBaseUrl')).toBe(false);
  });
});
