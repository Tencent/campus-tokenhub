/**
 * 真库升级演练（由 `scripts/drill-schema-merge.sh` 驱动）。
 *
 * 只在独立库 `drill_merge` 上跑：脚本先建库、造三 schema 夹具，再把连接串经
 * `DRILL_DATABASE_URL` 传进来。未设置该变量时整体跳过，避免本地/CI 普通跑测连库。
 *
 * 覆盖五个场景：旧表少列、序列推进、二次启动幂等、备份 schema、改名回滚。
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { ensurePortalSchema, resetPortalSchemaCache } from '@/lib/db/portal-schema';
import { closeDb } from '@/lib/db/portal-db';

const DRILL_URL = (process.env.DRILL_DATABASE_URL ?? '').trim();
const describeDrill = DRILL_URL ? describe : describe.skip;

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

const LEGACY_SCHEMAS = ['portal_shared', 'portal_assign', 'portal_member'] as const;

describeDrill('真库演练：三 schema → portal', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DRILL_URL, max: 3 });
    // 兜底护栏：本测试会改 schema 名，只允许在演练库上跑
    const { rows } = await pool.query<{ db: string }>('SELECT current_database() AS db');
    if (rows[0]?.db !== 'drill_merge') {
      throw new Error(`拒绝在非演练库执行（${rows[0]?.db}），请用 scripts/drill-schema-merge.sh`);
    }
    process.env.PORTAL_DATABASE_URL = DRILL_URL;
  });

  afterAll(async () => {
    await closeDb();
    await pool?.end();
  });

  async function countRows(table: string): Promise<number> {
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM portal.${table}`
    );
    return Number(rows[0]?.n ?? 0);
  }

  /** 行数 + 备份 schema 数：用于比对二次启动是否产生任何写入 */
  async function snapshot(): Promise<Record<string, number>> {
    const state: Record<string, number> = {};
    for (const table of TEN_TABLES) state[table] = await countRows(table);
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pg_namespace
        WHERE nspname ~ '^portal_(shared|assign|member)_backup_[0-9]{8}(_[0-9]+)?$'`
    );
    state.backups = Number(rows[0]?.n ?? 0);
    return state;
  }

  it('复制数据、推进序列、二次幂等、备份与回滚可用', async () => {
    resetPortalSchemaCache();
    await ensurePortalSchema();

    // 1) 十张表齐备
    const { rows: tableRows } = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'portal' AND table_type = 'BASE TABLE'`
    );
    const tables = new Set(tableRows.map((row) => row.table_name));
    for (const table of TEN_TABLES) expect(tables.has(table), `缺表 ${table}`).toBe(true);

    // 2) 逐表行数（含「旧表少列」的 app_config）
    expect(await countRows('admins')).toBe(2);
    expect(await countRows('app_config')).toBe(1);
    expect(await countRows('activity_configs')).toBe(1);
    expect(await countRows('member_applications')).toBe(1);
    expect(await countRows('login_events')).toBe(2);
    expect(await countRows('page_views')).toBe(2);

    // 旧表少列：只复制公共列，缺的模式列取目标默认值（NULL）
    const { rows: configRows } = await pool.query<{ school_name: string | null }>(
      `SELECT school_name FROM portal.app_config`
    );
    expect(configRows).toEqual([{ school_name: '演练学校' }]);

    const { rows: appRows } = await pool.query<{ applicant_sub: string }>(
      `SELECT applicant_sub FROM portal.member_applications`
    );
    // 同 sub 两条不同 id：只保留一条，且不因二级唯一索引失败
    expect(appRows).toEqual([{ applicant_sub: 'drill-sub-1' }]);

    // 3) 旧 schema 已改名，出现 3 个 *_backup_<YYYYMMDD>
    const { rows: legacyRows } = await pool.query<{ nspname: string }>(
      `SELECT nspname FROM pg_namespace WHERE nspname = ANY($1::text[])`,
      [[...LEGACY_SCHEMAS]]
    );
    expect(legacyRows).toEqual([]);

    const { rows: backupRows } = await pool.query<{ nspname: string }>(
      `SELECT nspname FROM pg_namespace
        WHERE nspname ~ '^portal_(shared|assign|member)_backup_[0-9]{8}$'
        ORDER BY nspname`
    );
    const backups = backupRows.map((row) => row.nspname);
    expect(backups).toHaveLength(3);
    for (const name of backups) expect(name).toMatch(/^portal_(shared|assign|member)_backup_\d{8}$/);
    console.info(`[drill] 备份 schema=${backups.join(', ')}`);

    // 4) marker 已写入
    const { rows: markerRows } = await pool.query<{ value: string }>(
      `SELECT value FROM portal.settings WHERE key = 'schema.merged.v1'`
    );
    expect(markerRows).toEqual([{ value: '1' }]);

    // 5) setval 生效：下一条 login_events 不撞主键
    const { rows: inserted } = await pool.query<{ id: string }>(
      `INSERT INTO portal.login_events (site, sub) VALUES ('assign', 'drill-new') RETURNING id`
    );
    expect(Number(inserted[0]?.id)).toBe(3);
    expect(await countRows('login_events')).toBe(3);

    // 6) 二次启动：marker 生效，零写入
    resetPortalSchemaCache();
    const before = await snapshot();
    await ensurePortalSchema();
    const after = await snapshot();
    expect(after).toEqual(before);
    console.info('[drill] 二次启动：行数与备份 schema 数量均未变化');

    // 7) 回滚：把备份 schema 改回原名，portal 数据仍在
    for (const name of backups) {
      const match = /^(portal_(?:shared|assign|member))_backup_\d{8}$/.exec(name);
      expect(match, `备份名不符合预期：${name}`).not.toBeNull();
      await pool.query(`ALTER SCHEMA ${name} RENAME TO ${match![1]}`);
    }
    expect(await countRows('admins')).toBe(2);
    expect(await countRows('member_applications')).toBe(1);
    expect(await countRows('login_events')).toBe(3);

    const { rows: restored } = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM portal_shared.admins`
    );
    expect(Number(restored[0]?.count)).toBe(2);
    console.info('[drill] 回滚：旧 schema 已改回原名，portal 数据仍为 admins=2 / member_applications=1 / login_events=3');
  });
});
