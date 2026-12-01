import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetConfigCache } from '@/lib/config';
import { resetConfigStoreCache, setConfigRepoOverride } from '@/lib/config/store';
import { memoryConfigRepo } from '../../helpers/config';

const BASE_ENV = {
  OCTAFUSE_ADMIN_BASE: 'http://gateway.test:8789',
  OCTAFUSE_PROXY_BASE: 'http://gateway.test:8790',
  OCTAFUSE_ADMIN_API_KEY: 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035',
  OCTAFUSE_EXTERNAL_SYSTEM: 'campus-tokenhub',
  SESSION_SECRET: 'settings-view-test-session-secret-32ch',
};

const original = { ...process.env };

beforeEach(() => {
  process.env = { ...original, ...BASE_ENV };
  resetConfigCache();
  resetConfigStoreCache();
  const { repo } = memoryConfigRepo({ schoolName: '已存校名' });
  setConfigRepoOverride(repo);
});

afterEach(() => {
  process.env = { ...original };
  resetConfigCache();
  resetConfigStoreCache();
});

describe('设置页载荷：显式存值 vs 当前生效值', () => {
  it('载荷里不再带 L1 部署参数（连接串 / 容器地址）', async () => {
    process.env.PORTAL_DATABASE_URL = 'postgres://u:ssw0rd@db:5432/x';
    const { loadSettingsPayload } = await import('@/lib/config/settings-view');
    const payload = await loadSettingsPayload();

    const json = JSON.stringify(payload);
    expect(json).not.toContain('ssw0rd');
    expect(json).not.toContain('gateway-admin:8789');
  });
});

describe('解密失败字段的告警范围：只报当前登录协议用得到的', () => {
  /** 格式合法但解不开的密文（等价于「上一套密钥加密的残留」） */
  const staleCiphertext = () => Buffer.from(`v1:${Buffer.alloc(48, 7).toString('base64')}`);

  it('provider=oauth2 时，残留的企微 Secret 解不开不报警（它不参与登录）', async () => {
    const { repo } = memoryConfigRepo({
      provider: 'oauth2',
      wecomClientSecret: staleCiphertext(),
    });
    setConfigRepoOverride(repo);

    const { loadSettingsPayload } = await import('@/lib/config/settings-view');
    const payload = await loadSettingsPayload();

    expect(payload.brokenFields).toEqual([]);
  });

  it('provider=wecom 时，同一个坏字段仍要报出来', async () => {
    const { repo } = memoryConfigRepo({
      provider: 'wecom',
      wecomClientSecret: staleCiphertext(),
    });
    setConfigRepoOverride(repo);

    const { loadSettingsPayload } = await import('@/lib/config/settings-view');
    const payload = await loadSettingsPayload();

    expect(payload.brokenFields).toEqual(['wecomClientSecret']);
  });

  it('协议无关的坏字段（门户配置）不受筛选影响', async () => {
    const { repo } = memoryConfigRepo({ provider: 'oauth2', schoolName: '某学校' });
    setConfigRepoOverride(repo);

    const { brokenFieldsForProvider } = await import('@/lib/config/fields');
    expect(brokenFieldsForProvider(['schoolName', 'wecomClientSecret'], 'oauth2')).toEqual([
      'schoolName',
    ]);
  });
});
