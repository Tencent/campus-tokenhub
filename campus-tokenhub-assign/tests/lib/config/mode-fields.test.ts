/**
 * 模式三字段：默认值、DB overlay 覆盖与组合合法性校验。
 *
 * 三个字段是同一组约束（两开关不能同时关闭、默认模式必须已开启），
 * 这里先按「纯函数 + 配置默认值」锁定语义，保存入口与设置页共用同一个 validateModes。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PUT } from '@/app/api/portal/settings/route';
import { loadConfig, resetConfigCache } from '@/lib/config';
import { applyOverlay, getOverlaySnapshot, resetOverlayForTests } from '@/lib/config/overlay';
import { FIELDS, SETTINGS_GROUP_FIELDS } from '@/lib/config/fields';
import { validateModes } from '@/lib/config/validate';
import { resetConfigStoreCache, setConfigRepoOverride } from '@/lib/config/store';
import { memoryConfigRepo, storedConfig } from '../../helpers/config';
import { clearAdminRoster, stubAdminRoster } from '../../helpers/admin-roster';
import { memberRequest } from '../../helpers/members';

const BASE_ENV = {
  OCTAFUSE_ADMIN_BASE: 'http://gateway.test:8789',
  OCTAFUSE_PROXY_BASE: 'http://gateway.test:8790',
  OCTAFUSE_ADMIN_API_KEY: 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035',
  OCTAFUSE_EXTERNAL_SYSTEM: 'campus-tokenhub',
  SESSION_SECRET: 'mode-fields-test-session-secret-32-chars',
};

const DEFAULT_MODES = { assignEnabled: true, memberEnabled: true, defaultMode: 'assign' } as const;

const original = { ...process.env };

beforeEach(() => {
  process.env = { ...original, ...BASE_ENV };
  resetConfigCache();
  resetOverlayForTests();
});

afterEach(() => {
  process.env = { ...original };
  resetConfigCache();
  resetOverlayForTests();
});

describe('模式字段声明', () => {
  it('三个字段落在 app 段与「首页配置」分组，列名与规格一致', () => {
    expect(FIELDS.modeAssignEnabled).toMatchObject({
      column: 'mode_assign_enabled',
      section: 'app',
      type: 'boolean',
    });
    expect(FIELDS.modeMemberEnabled).toMatchObject({
      column: 'mode_member_enabled',
      section: 'app',
      type: 'boolean',
    });
    expect(FIELDS.modeDefault).toMatchObject({
      column: 'mode_default',
      section: 'app',
      type: 'enum',
      enumValues: ['assign', 'member'],
    });

    expect(SETTINGS_GROUP_FIELDS.school).toEqual(
      expect.arrayContaining(['modeAssignEnabled', 'modeMemberEnabled', 'modeDefault'])
    );
  });
});

describe('模式默认值', () => {
  it('未配置时默认两个模式开启、默认模式为 assign', () => {
    expect(loadConfig(BASE_ENV).modes).toEqual(DEFAULT_MODES);
  });

  it('DB 有值时覆盖默认值，NULL 保持默认', () => {
    const base = loadConfig(BASE_ENV);

    expect(applyOverlay(base, storedConfig({})).modes).toEqual(DEFAULT_MODES);
    expect(
      applyOverlay(
        base,
        storedConfig({ modeAssignEnabled: true, modeMemberEnabled: false, modeDefault: 'assign' })
      ).modes
    ).toEqual({ assignEnabled: true, memberEnabled: false, defaultMode: 'assign' });
  });
});

describe('validateModes', () => {
  it('同时关闭两个模式被拒，并提示至少保留一个模式', () => {
    expect(() =>
      validateModes({ assignEnabled: false, memberEnabled: false, defaultMode: 'assign' })
    ).toThrow(/至少保留一个模式/);
  });

  it('默认模式指向已关闭的模式被拒', () => {
    expect(() =>
      validateModes({ assignEnabled: false, memberEnabled: true, defaultMode: 'assign' })
    ).toThrow(/默认模式必须已开启/);
    expect(() =>
      validateModes({ assignEnabled: true, memberEnabled: false, defaultMode: 'member' })
    ).toThrow(/默认模式必须已开启/);
  });

  it('合法组合通过（含默认 member 且成员模式开启）', () => {
    expect(() => validateModes(DEFAULT_MODES)).not.toThrow();
    expect(() =>
      validateModes({ assignEnabled: true, memberEnabled: true, defaultMode: 'member' })
    ).not.toThrow();
    expect(() =>
      validateModes({ assignEnabled: true, memberEnabled: false, defaultMode: 'assign' })
    ).not.toThrow();
    expect(() =>
      validateModes({ assignEnabled: false, memberEnabled: true, defaultMode: 'member' })
    ).not.toThrow();
  });
});

describe('保存入口 /api/portal/settings 共用同一校验', () => {
  const ENDPOINT = 'http://portal.test/api/portal/settings';

  async function put(values: Record<string, unknown>): Promise<Response> {
    return PUT(await memberRequest(ENDPOINT, { method: 'PUT', body: { values } }));
  }

  beforeEach(() => {
    stubAdminRoster(['7:17915']);
    resetConfigStoreCache();
  });

  afterEach(() => {
    clearAdminRoster();
    resetConfigStoreCache();
  });

  it('把两个模式都关掉时返回 400，且不写库', async () => {
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);

    const response = await put({ modeAssignEnabled: false, modeMemberEnabled: false });

    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('至少保留一个模式');
    expect(state.calls.write).toBe(0);
    expect(Object.values(state.values).filter((value) => value !== null)).toEqual([]);
  });

  it('默认模式指向已关闭的模式时返回 400，且不写库', async () => {
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);

    const response = await put({ modeMemberEnabled: false, modeDefault: 'member' });

    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('默认模式必须已开启');
    expect(state.calls.write).toBe(0);
  });

  it('合法组合保存成功并落库', async () => {
    const { repo, state } = memoryConfigRepo();
    setConfigRepoOverride(repo);

    const response = await put({ modeMemberEnabled: false });

    expect(response.status).toBe(200);
    expect(state.values.modeMemberEnabled).toBe(false);
    // 保存后立即刷新 overlay：读回的值同样是 false，而不是字符串 / NULL
    expect(getOverlaySnapshot().stored?.app.modeMemberEnabled).toBe(false);
  });
});
