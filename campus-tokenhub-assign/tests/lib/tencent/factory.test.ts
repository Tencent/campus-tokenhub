import { beforeEach, describe, expect, it } from 'vitest';
import { resetConfigCache } from '@/lib/config';
import {
  getOrganizationClient,
  resetOrganizationClientCache,
  setOrganizationClientOverride,
} from '@/lib/tencent/factory';
import { createFakeOrganizationClient } from '../../helpers/organization-client';

const baseEnv = {
  OCTAFUSE_ADMIN_BASE: 'http://gateway.test:8789',
  OCTAFUSE_PROXY_BASE: 'http://gateway.test:8790',
  // 合并后门户调网关管理接口必须有集成密钥；成员链路本身仍不依赖网关
  OCTAFUSE_ADMIN_API_KEY: 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035',
  OCTAFUSE_EXTERNAL_SYSTEM: 'campus-tokenhub',
  SESSION_SECRET: 'K7q2mZ9rT4wX8bN3vF6hJ1sL5pY0cA2d',
  PUBLIC_BASE_URL: 'http://portal.test',
};

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('MEMBER_') || key.startsWith('TENCENTCLOUD_') || key === 'NODE_ENV') {
      delete process.env[key];
    }
  }
  Object.assign(process.env, baseEnv);
  resetConfigCache();
  setOrganizationClientOverride(null);
  resetOrganizationClientCache();
});

describe('getOrganizationClient', () => {
  it('永远返回真实腾讯云客户端（没有 mock provider 可切）', () => {
    // MEMBER_ACCOUNT_PROVIDER 已废弃：即便老部署残留该变量，拿到的仍是真实实现
    Object.assign(process.env, { MEMBER_ACCOUNT_PROVIDER: 'mock' });
    resetConfigCache();

    const client = getOrganizationClient();
    // 假客户端只由测试注入，这里的方法集必须与真实客户端一致
    expect(Object.keys(client).sort()).toEqual(
      [
        'addNode',
        'bindEmail',
        'createMember',
        'deleteMember',
        'describeNodes',
        'findMemberByName',
        'getEmailBindStatus',
      ].sort()
    );
  });

  it('单测注入的替身优先于真实实现', async () => {
    const fake = createFakeOrganizationClient();
    setOrganizationClientOverride(fake);

    expect(getOrganizationClient()).toBe(fake);

    const { nodes } = await fake.describeNodes();
    expect(nodes.length).toBeGreaterThan(0);
  });

  it('清掉替身即回到真实实现', () => {
    const fake = createFakeOrganizationClient();
    setOrganizationClientOverride(fake);
    expect(getOrganizationClient()).toBe(fake);

    setOrganizationClientOverride(null);
    expect(getOrganizationClient()).not.toBe(fake);
  });
});
