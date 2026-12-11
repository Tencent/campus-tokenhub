/**
 * 三 schema → 单 `portal` 的一次性启动迁移。
 *
 * 拆仓期间数据被分到 `portal_shared` / `portal_assign` / `portal_member`；合并后统一进
 * `portal`。迁移是**复制式**的：先按列名交集把数据搬进 `portal`，再把旧 schema 改名备份，
 * 不 DROP——回滚只需把名字改回来。
 *
 * 三条硬规则（评审结论，见 openspec design D6）：
 * 1. **禁止 `SELECT *`**：目标表比旧表可能多出列（模式三列），按位置装配会直接报错。
 * 2. **禁止用 `ON CONFLICT (id)` 处理带二级唯一索引的表**：`member_applications` 的唯一键是
 *    `applicant_sub`，只锁主键会让「id 不同、sub 相同」的行撞索引。
 * 3. **复制后推进序列**：`login_events` / `page_views` / `config_audit` 的 `id` 是 bigserial，
 *    不 `setval` 会在下一次写入时撞主键。
 */

import { PORTAL_SCHEMA, SETTINGS_TABLE } from '@/lib/config/tables';

export const LEGACY_SCHEMAS = ['portal_shared', 'portal_assign', 'portal_member'] as const;

export const SINGLE_ROW_TABLES = ['app_config', 'login_config'] as const;

/** 含 bigserial 主键、复制后必须推进序列的表 */
export const SERIAL_TABLES = ['login_events', 'page_views', 'config_audit'] as const;

/** 迁移标记：写进 portal.settings，存在即跳过 */
export const SCHEMA_MERGE_MARKER = 'schema.merged.v1';

/** 每张表的主键（用于 ON CONFLICT 目标） */
const PRIMARY_KEYS: Record<string, string> = {
  admins: 'sub',
  app_config: 'singleton',
  login_config: 'singleton',
  settings: 'key',
  session_revocations: 'sub',
  config_audit: 'id',
  activity_configs: 'id',
  member_applications: 'id',
  login_events: 'id',
  page_views: 'id',
};

/** 有二级唯一索引的表：冲突目标不能用主键，交给不带 target 的 ON CONFLICT */
const SECONDARY_UNIQUE_TABLES = new Set(['member_applications']);

/** 迁移白名单：清单外的旧表只告警、不迁移 */
export const MIGRATION_TABLES = Object.keys(PRIMARY_KEYS);

export type Db = {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params?: unknown[]
  ): Promise<{ rows: R[] }>;
};

export type MigrationPlanInput = {
  legacy: { schema: string; table: string; columns: string[] };
  targetColumns: string[];
  targetHasRows: boolean;
};

export type MigrationPlan = {
  insertSql: string | null;
  sequenceSql: string | null;
  skippedReason?: 'target_has_rows' | 'no_common_columns';
  skippedColumns: string[];
};

/**
 * 列名来自 information_schema 且已与目标列求过交集，这里只做形式校验，不加引号
 * （全部是 snake_case，无保留字）。
 */
function safeIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`非法列名：${name}`);
  return name;
}

export function buildMigrationPlan(input: MigrationPlanInput): MigrationPlan {
  const { legacy, targetColumns, targetHasRows } = input;
  const isSingleRow = (SINGLE_ROW_TABLES as readonly string[]).includes(legacy.table);

  if (isSingleRow && targetHasRows) {
    return { insertSql: null, sequenceSql: null, skippedReason: 'target_has_rows', skippedColumns: [] };
  }

  const common = legacy.columns.filter((column) => targetColumns.includes(column));
  const skippedColumns = targetColumns.filter((column) => !legacy.columns.includes(column));
  if (common.length === 0) {
    return { insertSql: null, sequenceSql: null, skippedReason: 'no_common_columns', skippedColumns };
  }

  const columns = common.map(safeIdent).join(', ');
  const conflict = SECONDARY_UNIQUE_TABLES.has(legacy.table)
    ? 'ON CONFLICT DO NOTHING'
    : `ON CONFLICT (${safeIdent(PRIMARY_KEYS[legacy.table] ?? 'id')}) DO NOTHING`;

  const insertSql =
    `INSERT INTO ${PORTAL_SCHEMA}.${legacy.table} (${columns}) ` +
    `SELECT ${columns} FROM ${legacy.schema}.${legacy.table} ${conflict}`;

  const sequenceSql = (SERIAL_TABLES as readonly string[]).includes(legacy.table)
    ? `SELECT setval(` +
      `pg_get_serial_sequence('${PORTAL_SCHEMA}.${legacy.table}', 'id'), ` +
      `GREATEST(COALESCE(max(id), 0), 1), max(id) IS NOT NULL` +
      `) FROM ${PORTAL_SCHEMA}.${legacy.table}`
    : null;

  return { insertSql, sequenceSql, skippedColumns };
}

export function buildBackupSchemaName(
  schema: string,
  date: string,
  existing: readonly string[]
): string {
  const base = `${schema}_backup_${date}`;
  if (!existing.includes(base)) return base;
  let index = 2;
  while (existing.includes(`${base}_${index}`)) index += 1;
  return `${base}_${index}`;
}

export type MigrationReport = {
  migrated: boolean;
  reason?: 'already_merged' | 'no_legacy';
  tables: {
    schema: string;
    table: string;
    action: 'copied' | 'skipped';
    reason?: string;
    skippedColumns?: string[];
  }[];
  backups: { from: string; to: string }[];
  warnings: string[];
};

type ExistsRow = { exists: boolean };
type NameRow = { name: string };

/**
 * 执行三 schema → portal 的复制式迁移。
 *
 * 必须在**已建好 portal 表**的事务里调用（`ensurePortalSchema` 内），这样任一步失败都能
 * 连同建表一起回滚，不会留下半迁移状态。
 */
export async function migrateLegacySchemas(
  db: Db,
  opts: { today?: string; log?: (message: string) => void } = {}
): Promise<MigrationReport> {
  const log = opts.log ?? (() => undefined);
  const today = opts.today ?? new Date().toISOString().slice(0, 10).replace(/-/g, '');

  // 只打印 schema 名与表名：这里绝不能带连接串、口令或密钥
  log(`[portal-migrate] schema=${PORTAL_SCHEMA} 开始检查旧 schema`);

  const marker = await db.query<ExistsRow>(
    `SELECT EXISTS (SELECT 1 FROM ${SETTINGS_TABLE} WHERE key = $1) AS exists`,
    [SCHEMA_MERGE_MARKER]
  );
  if (marker.rows[0]?.exists) {
    return { migrated: false, reason: 'already_merged', tables: [], backups: [], warnings: [] };
  }

  const schemas = await db.query<NameRow>(
    `SELECT nspname AS name FROM pg_namespace WHERE nspname = ANY($1::text[])`,
    [[...LEGACY_SCHEMAS]]
  );
  const existing = schemas.rows.map((row) => row.name);
  if (existing.length === 0) {
    return { migrated: false, reason: 'no_legacy', tables: [], backups: [], warnings: [] };
  }

  const report: MigrationReport = { migrated: true, tables: [], backups: [], warnings: [] };

  for (const schema of existing) {
    const legacyTables = await db.query<NameRow>(
      `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = $1`,
      [schema]
    );
    for (const row of legacyTables.rows) {
      if (!MIGRATION_TABLES.includes(row.name)) {
        report.warnings.push(`跳过清单外旧表：${schema}.${row.name}`);
      }
    }

    for (const table of MIGRATION_TABLES) {
      const exists = await db.query<ExistsRow>(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.tables
            WHERE table_schema = $1 AND table_name = $2
         ) AS exists`,
        [schema, table]
      );
      if (!exists.rows[0]?.exists) continue;

      const legacyColumns = await db.query<NameRow>(
        `SELECT column_name AS name FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
        [schema, table]
      );
      const targetColumns = await db.query<NameRow>(
        `SELECT column_name AS name FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
        [PORTAL_SCHEMA, table]
      );

      let targetHasRows = false;
      if ((SINGLE_ROW_TABLES as readonly string[]).includes(table)) {
        const rows = await db.query<ExistsRow>(
          `SELECT EXISTS (SELECT 1 FROM ${PORTAL_SCHEMA}.${table}) AS exists`
        );
        targetHasRows = Boolean(rows.rows[0]?.exists);
      }

      const plan = buildMigrationPlan({
        legacy: { schema, table, columns: legacyColumns.rows.map((r) => r.name) },
        targetColumns: targetColumns.rows.map((r) => r.name),
        targetHasRows,
      });

      if (!plan.insertSql) {
        report.tables.push({
          schema,
          table,
          action: 'skipped',
          reason: plan.skippedReason,
          skippedColumns: plan.skippedColumns,
        });
        log(
          `[portal-migrate] ${schema}.${table} → ${PORTAL_SCHEMA}.${table} 跳过：${skipReasonText(
            plan.skippedReason,
            plan.skippedColumns
          )}`
        );
        continue;
      }

      await db.query(plan.insertSql);
      if (plan.sequenceSql) await db.query(plan.sequenceSql);
      report.tables.push({ schema, table, action: 'copied', skippedColumns: plan.skippedColumns });
      log(
        `[portal-migrate] ${schema}.${table} → ${PORTAL_SCHEMA}.${table} 已复制` +
          (plan.skippedColumns.length ? `（目标新增列取默认值：${plan.skippedColumns.join(', ')}）` : '')
      );
    }
  }

  const allSchemas = await db.query<NameRow>(`SELECT nspname AS name FROM pg_namespace`);
  const known = allSchemas.rows.map((row) => row.name);
  for (const schema of existing) {
    const backup = buildBackupSchemaName(schema, today, known);
    await db.query(`ALTER SCHEMA ${safeSchema(schema)} RENAME TO ${safeSchema(backup)}`);
    known.push(backup);
    report.backups.push({ from: schema, to: backup });
    log(`[portal-migrate] 旧 schema 已改名备份：${schema} → ${backup}`);
  }

  await db.query(
    `INSERT INTO ${SETTINGS_TABLE} (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO NOTHING`,
    [SCHEMA_MERGE_MARKER, '1']
  );

  for (const warning of report.warnings) log(`[portal-migrate] WARN ${warning}`);
  const backups = report.backups.map((item) => `${item.from} → ${item.to}`).join('、') || '无';
  log(`[portal-migrate] 完成：备份 ${backups}；WARN ${report.warnings.length} 条`);
  return report;
}

/** 跳过原因的可读文案；只含表名/列名，不含任何连接信息 */
function skipReasonText(
  reason: MigrationPlan['skippedReason'],
  skippedColumns: string[]
): string {
  if (reason === 'target_has_rows') return '目标单行表已有数据，保留现有值';
  if (reason === 'no_common_columns') {
    return `无公共列（目标新增列取默认值：${skippedColumns.join(', ') || '无'}）`;
  }
  return '无可复制列';
}

function safeSchema(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`非法 schema 名：${name}`);
  return name;
}
