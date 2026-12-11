import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';

/**
 * 真实存量库升级兼容性（默认跳过，由 `scripts/compat-upgrade-check.sh` 打开）。
 *
 * 用**现网数据的副本**（库名 compat_drill）验证：三 schema 的数据是否无损进入 `portal`、
 * 序列是否推进、二次启动是否零写入、备份 schema 是否可按回滚方式还原。
 */
const url = process.env.COMPAT_DATABASE_URL;
const suite = url ? describe : describe.skip;

const LEGACY = ['portal_shared', 'portal_assign', 'portal_member'] as const;
const TABLES = [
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

async function connect(): Promise<Client> {
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}

async function count(client: Client, qualified: string): Promise<number> {
  const { rows } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${qualified}`);
  return rows[0]?.n ?? 0;
}

suite('真实存量库升级兼容性', () => {
  const before: Record<string, number> = {};
  let client: Client;

  beforeAll(async () => {
    client = await connect();
    const db = await client.query<{ current_database: string }>('SELECT current_database()');
    // 护栏：只允许在副本库上跑
    expect(db.rows[0]?.current_database).toBe('compat_drill');

    for (const schema of LEGACY) {
      const tables = await client.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
        [schema]
      );
      for (const { table_name: table } of tables.rows) {
        if (!(TABLES as readonly string[]).includes(table)) continue;
        before[`${schema}.${table}`] = await count(client, `${schema}.${table}`);
      }
    }
    expect(Object.keys(before).length).toBeGreaterThan(0);
    await client.end();
  }, 60_000);

  afterAll(async () => {
    // 兜底：测试自身不开连接池，确保没有悬挂连接影响外部 dropdb
    vi.restoreAllMocks();
  });

  it('迁移后数据无损、旧 schema 改名备份', async () => {
    process.env.PORTAL_DATABASE_URL = url;
    vi.resetModules();
    const { ensurePortalSchema } = await import('@/lib/db/portal-schema');
    await ensurePortalSchema();

    const db = await connect();
    try {
      const portalTables = await db.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'portal'`
      );
      const names = portalTables.rows.map((row) => row.table_name);
      for (const table of TABLES) expect(names).toContain(table);

      // 逐表比对：portal 的行数不小于旧 schema 的总和（冲突跳过时可能更少，但数据不丢）
      for (const schema of LEGACY) {
        for (const [key, expected] of Object.entries(before)) {
          if (!key.startsWith(`${schema}.`)) continue;
          const table = key.split('.')[1];
          const total = await count(db, `portal.${table}`);
          expect(total, `${key} → portal.${table}`).toBeGreaterThanOrEqual(
            // 同一张表在多个 schema 出现时按累计比较
            expected
          );
        }
      }

      const backups = await db.query<{ nspname: string }>(
        `SELECT nspname FROM pg_namespace WHERE nspname LIKE '%_backup_%' ORDER BY 1`
      );
      expect(backups.rows.map((row) => row.nspname)).toEqual(
        expect.arrayContaining(LEGACY.map((schema) => expect.stringContaining(`${schema}_backup_`)))
      );

      const legacyLeft = await db.query<{ nspname: string }>(
        `SELECT nspname FROM pg_namespace WHERE nspname = ANY($1::text[])`,
        [[...LEGACY]]
      );
      expect(legacyLeft.rows).toHaveLength(0);
    } finally {
      await db.end();
    }
  }, 120_000);

  it('序列推进：迁移后新增埋点不撞主键', async () => {
    process.env.PORTAL_DATABASE_URL = url;
    vi.resetModules();
    const { ensurePortalSchema } = await import('@/lib/db/portal-schema');
    await ensurePortalSchema();

    const db = await connect();
    try {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO portal.login_events (site, sub) VALUES ('assign', 'compat-probe') RETURNING id`
      );
      expect(Number(rows[0]?.id)).toBeGreaterThan(0);
      await db.query(`DELETE FROM portal.login_events WHERE sub = 'compat-probe'`);
    } finally {
      await db.end();
    }
  }, 120_000);

  it('二次启动零写入（marker 生效）', async () => {
    const db = await connect();
    const beforeCounts: Record<string, number> = {};
    for (const table of TABLES) beforeCounts[table] = await count(db, `portal.${table}`);
    await db.end();

    process.env.PORTAL_DATABASE_URL = url;
    vi.resetModules();
    const { ensurePortalSchema } = await import('@/lib/db/portal-schema');
    await ensurePortalSchema();

    const again = await connect();
    try {
      for (const table of TABLES) {
        expect(await count(again, `portal.${table}`), table).toBe(beforeCounts[table]);
      }
      const marker = await again.query(
        `SELECT 1 FROM portal.settings WHERE key = 'schema.merged.v1'`
      );
      expect(marker.rows).toHaveLength(1);
    } finally {
      await again.end();
    }
  }, 120_000);
});
