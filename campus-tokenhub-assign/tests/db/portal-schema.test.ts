import { describe, expect, it } from 'vitest';
import { PORTAL_SCHEMA_STATEMENTS } from '@/lib/db/portal-schema';
import { tables } from '@/lib/config/tables';

/**
 * 单 schema 约束（design D6）：
 * 十张表全部落 `portal`，代码与 DDL 都不再出现 `portal_shared` / `portal_assign` / `portal_member`。
 */
const TEN_TABLES = [
  'admins',
  'app_config',
  'login_config',
  'settings',
  'session_revocations',
  'config_audit',
  'activity_configs',
  'member_applications',
  'login_events',
  'page_views',
] as const;

const OLD_SCHEMAS = ['portal_shared', 'portal_assign', 'portal_member'];

describe('单 portal schema 的 DDL', () => {
  const sql = PORTAL_SCHEMA_STATEMENTS.join('\n');

  it('不再引用旧 schema', () => {
    // 只看 schema 限定（`portal_xxx.`），索引名里的 portal_member_... 是历史命名，不算
    for (const old of OLD_SCHEMAS) {
      expect(sql).not.toMatch(new RegExp(`\\b${old}\\.`));
    }
  });

  it('十张表都在 portal 下建表', () => {
    for (const table of TEN_TABLES) {
      expect(sql).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS portal\\.${table}\\b`));
    }
  });

  it('建表语句只出现 portal schema', () => {
    const created = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+\.[a-z_]+)/g)].map(
      (match) => match[1]
    );
    expect(created.length).toBeGreaterThanOrEqual(TEN_TABLES.length);
    expect(created.every((name) => name.startsWith('portal.'))).toBe(true);
  });

  it('模式三列随建表补齐', () => {
    for (const column of ['mode_assign_enabled', 'mode_member_enabled', 'mode_default']) {
      expect(sql).toContain(column);
    }
  });
});

describe('表名常量', () => {
  it('全部指向 portal', () => {
    const all = Object.values(tables());
    expect(all.length).toBeGreaterThanOrEqual(8);
    for (const name of all) {
      expect(name.startsWith('portal.')).toBe(true);
    }
  });

  it('成员申请单表在 portal 下', () => {
    expect(tables().memberApplications).toBe('portal.member_applications');
  });
});
