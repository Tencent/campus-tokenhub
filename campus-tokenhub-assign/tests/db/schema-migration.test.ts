import { describe, expect, it } from 'vitest';
import {
  buildMigrationPlan,
  buildBackupSchemaName,
  SERIAL_TABLES,
  SINGLE_ROW_TABLES,
  LEGACY_SCHEMAS,
} from '@/lib/db/schema-migration';

describe('迁移计划生成', () => {
  it('按列名交集生成显式列清单，禁止 SELECT *', () => {
    const plan = buildMigrationPlan({
      legacy: { schema: 'portal_shared', table: 'app_config', columns: ['school_name', 'logo'] },
      targetColumns: ['school_name', 'logo', 'mode_assign_enabled', 'mode_member_enabled', 'mode_default'],
      targetHasRows: false,
    });
    expect(plan.insertSql).not.toContain('SELECT *');
    expect(plan.insertSql).toContain('(school_name, logo)');
    expect(plan.insertSql).toContain('FROM portal_shared.app_config');
    expect(plan.insertSql).toContain('ON CONFLICT (singleton) DO NOTHING');
    expect(plan.insertSql).not.toContain('mode_assign_enabled');
  });

  it('单行表已有数据时跳过并记录', () => {
    const plan = buildMigrationPlan({
      legacy: { schema: 'portal_shared', table: 'app_config', columns: ['school_name'] },
      targetColumns: ['school_name'],
      targetHasRows: true,
    });
    expect(plan.insertSql).toBeNull();
    expect(plan.skippedReason).toBe('target_has_rows');
  });

  it('带二级唯一索引的成员申请单使用不带 target 的 ON CONFLICT', () => {
    const plan = buildMigrationPlan({
      legacy: { schema: 'portal_member', table: 'member_applications', columns: ['id', 'applicant_sub'] },
      targetColumns: ['id', 'applicant_sub'],
      targetHasRows: false,
    });
    expect(plan.insertSql).toContain('ON CONFLICT DO NOTHING');
    expect(plan.insertSql).not.toMatch(/ON CONFLICT\s*\(/);
  });

  it('普通表按主键冲突跳过', () => {
    const plan = buildMigrationPlan({
      legacy: { schema: 'portal_shared', table: 'admins', columns: ['sub'] },
      targetColumns: ['sub'],
      targetHasRows: false,
    });
    expect(plan.insertSql).toContain('ON CONFLICT (sub) DO NOTHING');
  });

  it('自增表产出 setval 语句', () => {
    expect(SERIAL_TABLES).toContain('login_events');
    const plan = buildMigrationPlan({
      legacy: { schema: 'portal_shared', table: 'login_events', columns: ['id', 'site'] },
      targetColumns: ['id', 'site'],
      targetHasRows: false,
    });
    expect(plan.sequenceSql).toContain("pg_get_serial_sequence('portal.login_events', 'id')");
    expect(plan.sequenceSql).toContain('max(id)');
  });
});

describe('备份 schema 命名', () => {
  it('默认带日期后缀', () => {
    expect(buildBackupSchemaName('portal_shared', '20261207', [])).toBe(
      'portal_shared_backup_20261207'
    );
  });

  it('重名时追加序号，避免同日重跑失败', () => {
    expect(
      buildBackupSchemaName('portal_shared', '20261207', ['portal_shared_backup_20261207'])
    ).toBe('portal_shared_backup_20261207_2');
  });
});

describe('常量', () => {
  it('覆盖三个旧 schema 与单行表', () => {
    expect([...LEGACY_SCHEMAS]).toEqual(['portal_shared', 'portal_assign', 'portal_member']);
    expect([...SINGLE_ROW_TABLES]).toEqual(['app_config', 'login_config']);
  });
});

import { migrateLegacySchemas, type Db } from '@/lib/db/schema-migration';

type Call = { text: string; params?: unknown[] };

function fakeDb(handler: (text: string, params?: unknown[]) => { rows: Record<string, unknown>[] }) {
  const calls: Call[] = [];
  const db: Db = {
    async query(text: string, params?: unknown[]) {
      calls.push({ text, params });
      return handler(text, params) as { rows: never[] };
    },
  };
  return { db, calls };
}

describe('迁移执行器', () => {
  it('已迁移（marker 存在）时直接返回，不做任何写入', async () => {
    const { db, calls } = fakeDb((text) => {
      if (text.includes('FROM portal.settings WHERE key')) return { rows: [{ exists: true }] };
      return { rows: [] };
    });
    const report = await migrateLegacySchemas(db);
    expect(report.reason).toBe('already_merged');
    expect(calls.some((c) => c.text.startsWith('ALTER SCHEMA'))).toBe(false);
  });

  it('没有旧 schema 时视为无需迁移', async () => {
    const { db } = fakeDb((text) => (text.includes('FROM portal.settings WHERE key') ? { rows: [{ exists: false }] } : { rows: [] }));
    const report = await migrateLegacySchemas(db);
    expect(report.reason).toBe('no_legacy');
  });

  it('有旧 schema 时复制、推进序列、改名备份并写 marker', async () => {
    const { db, calls } = fakeDb((text, params) => {
      if (text.includes('FROM portal.settings WHERE key')) return { rows: [{ exists: false }] };
      if (text.includes('FROM pg_namespace WHERE nspname = ANY')) return { rows: [{ name: 'portal_shared' }] };
      if (text.includes('FROM pg_namespace')) return { rows: [{ name: 'portal_shared' }, { name: 'public' }] };
      if (text.includes('FROM information_schema.tables WHERE table_schema = $1') && !text.includes('EXISTS')) {
        return { rows: [{ name: 'admins' }, { name: 'legacy_stray' }] };
      }
      if (text.includes('EXISTS (') && text.includes('information_schema.tables')) {
        return { rows: [{ exists: params?.[1] === 'admins' }] };
      }
      if (text.includes('FROM information_schema.columns') && params?.[0] === 'portal_shared') {
        return { rows: [{ name: 'sub' }, { name: 'role' }] };
      }
      if (text.includes('FROM information_schema.columns')) {
        return { rows: [{ name: 'sub' }, { name: 'role' }, { name: 'created_at' }] };
      }
      return { rows: [] };
    });

    const logs: string[] = [];
    const report = await migrateLegacySchemas(db, {
      today: '20261207',
      log: (message) => logs.push(message),
    });

    expect(logs[0]).toBe('[portal-migrate] schema=portal 开始检查旧 schema');
    expect(logs).toContain(
      '[portal-migrate] 完成：备份 portal_shared → portal_shared_backup_20261207；WARN 1 条'
    );
    expect(logs.join('\n')).not.toMatch(/password|postgres:\/\//i);
    expect(report.migrated).toBe(true);
    expect(report.tables).toEqual([
      expect.objectContaining({ schema: 'portal_shared', table: 'admins', action: 'copied' }),
    ]);
    expect(report.warnings).toContain('跳过清单外旧表：portal_shared.legacy_stray');
    expect(report.backups).toEqual([
      { from: 'portal_shared', to: 'portal_shared_backup_20261207' },
    ]);

    const sql = calls.map((c) => c.text).join('\n');
    expect(sql).toContain('INSERT INTO portal.admins (sub, role) SELECT sub, role FROM portal_shared.admins ON CONFLICT (sub) DO NOTHING');
    expect(sql).toContain('ALTER SCHEMA portal_shared RENAME TO portal_shared_backup_20261207');
    expect(calls.some((c) => c.params?.[0] === 'schema.merged.v1')).toBe(true);
  });

  it('跳过表打印原因（单行表已有数据 / 无公共列）', async () => {
    const logs: string[] = [];
    const { db } = fakeDb((text, params) => {
      if (text.includes('FROM portal.settings WHERE key')) return { rows: [{ exists: false }] };
      if (text.includes('FROM pg_namespace WHERE nspname = ANY')) {
        return { rows: [{ name: 'portal_shared' }] };
      }
      if (text.includes('FROM pg_namespace')) return { rows: [{ name: 'portal_shared' }] };
      if (text.includes('FROM information_schema.tables WHERE table_schema = $1') && !text.includes('EXISTS')) {
        return { rows: [{ name: 'app_config' }, { name: 'activity_configs' }] };
      }
      if (text.includes('EXISTS (') && text.includes('information_schema.tables')) {
        return {
          rows: [{ exists: params?.[1] === 'app_config' || params?.[1] === 'activity_configs' }],
        };
      }
      if (text.includes('SELECT EXISTS (SELECT 1 FROM portal.app_config')) {
        return { rows: [{ exists: true }] };
      }
      if (text.includes('FROM information_schema.columns') && params?.[0] === 'portal_shared') {
        return {
          rows:
            params?.[1] === 'activity_configs'
              ? [{ name: 'payload' }]
              : [{ name: 'singleton' }, { name: 'school_name' }],
        };
      }
      if (text.includes('FROM information_schema.columns')) {
        return { rows: [{ name: 'singleton' }, { name: 'school_name' }] };
      }
      return { rows: [] };
    });

    await migrateLegacySchemas(db, { today: '20261207', log: (message) => logs.push(message) });

    expect(logs).toContain(
      '[portal-migrate] portal_shared.app_config → portal.app_config 跳过：目标单行表已有数据，保留现有值'
    );
    expect(logs).toContain(
      '[portal-migrate] portal_shared.activity_configs → portal.activity_configs 跳过：无公共列（目标新增列取默认值：singleton, school_name）'
    );
  });

  it('任一步失败向上抛，交由事务回滚', async () => {
    const { db } = fakeDb((text) => {
      if (text.includes('FROM portal.settings WHERE key')) return { rows: [{ exists: false }] };
      if (text.includes('FROM pg_namespace WHERE nspname = ANY')) return { rows: [{ name: 'portal_shared' }] };
      if (text.includes('FROM pg_namespace')) return { rows: [{ name: 'portal_shared' }] };
      throw new Error('boom');
    });
    await expect(migrateLegacySchemas(db)).rejects.toThrow('boom');
  });
});
