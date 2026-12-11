import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ADMINS_TABLE,
  APP_CONFIG_TABLE,
  CONFIG_AUDIT_TABLE,
  LOGIN_CONFIG_TABLE,
  SESSION_REVOCATIONS_TABLE,
  SETTINGS_TABLE,
  ownSchema,
  ownTable,
  tables,
} from '@/lib/config/tables';

describe('数据层 schema 常量（合并后单 portal）', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('schema 固定为 portal', () => {
    expect(ownSchema()).toBe('portal');
  });

  it('六张共享表全部带 portal 前缀', () => {
    const shared = [
      ADMINS_TABLE,
      APP_CONFIG_TABLE,
      LOGIN_CONFIG_TABLE,
      SETTINGS_TABLE,
      SESSION_REVOCATIONS_TABLE,
      CONFIG_AUDIT_TABLE,
    ];
    for (const name of shared) {
      expect(name.startsWith('portal.')).toBe(true);
    }
  });

  it('tables() 产出全部业务表且都在 portal 下', () => {
    const all = tables();
    expect(all.admins).toBe('portal.admins');
    expect(all.appConfig).toBe('portal.app_config');
    expect(all.loginConfig).toBe('portal.login_config');
    expect(all.settings).toBe('portal.settings');
    expect(all.sessionRevocations).toBe('portal.session_revocations');
    expect(all.configAudit).toBe('portal.config_audit');
    expect(all.activityConfigs).toBe('portal.activity_configs');
    expect(all.memberApplications).toBe('portal.member_applications');
  });

  it('表名拼接走 ownTable，不写死 schema', () => {
    expect(ownTable('anything')).toBe('portal.anything');
  });

  it('环境变量不能改变 schema 名（防止运行期配置与静态 DDL 不一致）', async () => {
    vi.stubEnv('PORTAL_SCHEMA', 'hacked');
    vi.stubEnv('PORTAL_SHARED_SCHEMA', 'hacked');
    vi.resetModules();
    const mod = await import('@/lib/config/tables');
    expect(mod.ownSchema()).toBe('portal');
  });
});

describe('SQL 插值回归', () => {
  it('DDL 源码里不存在「单引号字符串包裹 ${}」的写法（不会插值，PG 会在 $ 处报语法错）', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(join(process.cwd(), 'src/lib/db/portal-schema.ts'), 'utf8');
    // 逐行找：以单引号开头且包含 ${ 的字符串字面量
    const bad = source
      .split('\n')
      .filter((line) => /^\s*'[^']*\$\{/.test(line));
    expect(bad).toEqual([]);
  });
});
