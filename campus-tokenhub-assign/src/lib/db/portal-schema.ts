/**
 * 门户自有表的建表与一次性迁移。
 *
 * 表都在同一个 Postgres 的 `portal` schema 下，与网关的 `octafuse_gateway.*` 隔离：
 * - `${OWN_SCHEMA}.activity_configs`：运营活动，一行一个活动（原来是一段 JSON 塞在网关 system_config）
 * - `${SHARED_SCHEMA}.admins`：全局管理员名单，一行一个身份（原来是逗号串）
 * - `portal.app_config`：首页与品牌 / 额度 / 成员凭据等通用运行期配置
 * - `portal.login_config`：登录认证配置（`auth.*`），从 `app_config` 拆出来的独立表
 * - `${SHARED_SCHEMA}.settings`：内部标记表，只记录「某份数据是否已迁移过」，不是业务数据，页面不展示
 *
 * DDL 在进程内只跑一次（`ensurePortalSchema`），用事务 + advisory lock 兜住并发启动。
 */

import {
  APP_CONFIG_TABLE,
  SETTINGS_TABLE,
  OWN_SCHEMA,
  SHARED_SCHEMA,
  LEGACY_APP_CONFIG_TABLE,
  LEGACY_LOGIN_CONFIG_TABLE,
  LOGIN_CONFIG_KEY_PREFIX,
  LOGIN_CONFIG_TABLE,
  STRUCTURED_MIGRATION_MARKER,
} from '@/lib/config/tables';
import {
  APP_FIELD_NAMES,
  FIELDS,
  LOGIN_FIELD_NAMES,
  fieldsForProbe,
  type ConfigField,
  type ProbeGroup,
} from '@/lib/config/fields';
import { ACTIVITY_OBSOLETE_INDEX_STATEMENTS, ACTIVITY_SCHEMA_STATEMENTS } from '@campus/portal-activity';
import { withTransaction, type Db } from './portal-db';
import { migrateLegacySchemas } from './schema-migration';

/** 建表锁：多个门户副本同时启动时，只有拿到锁的那个真正建表 */
const SCHEMA_LOCK_KEY = 'campus_tokenhub_schema_v1';

/**
 * 共享表 DDL（管理员/配置/审计/会话吊销/标记/埋点）。
 * 合并前抽在 `shared-schema.ts`，单 schema 后直接内联，避免再出现「两份必须逐字相同」的副本。
 */
const SHARED_TABLE_STATEMENTS: readonly string[] = [
  `CREATE SCHEMA IF NOT EXISTS ${SHARED_SCHEMA}`,
  `CREATE TABLE IF NOT EXISTS ${SHARED_SCHEMA}.admins (
     sub        text PRIMARY KEY,
     role       text NOT NULL DEFAULT 'portal_admin',
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `ALTER TABLE ${SHARED_SCHEMA}.admins ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT \'portal_admin\'`,
  // role 是历史列：早期按「审核管理员 / 门户管理员」分权，现在名单里的人一律是全局管理员
  // （代码不再读它）。这里把默认值与历史行都归并成 portal_admin，免得库里的数据与页面文案打架。
  `ALTER TABLE ${SHARED_SCHEMA}.admins ALTER COLUMN role SET DEFAULT \'portal_admin\'`,
  `UPDATE ${SHARED_SCHEMA}.admins SET role = 'portal_admin' WHERE role <> 'portal_admin'`,
  `CREATE TABLE IF NOT EXISTS ${SHARED_SCHEMA}.settings (
     key        text PRIMARY KEY,
     value      text NOT NULL,
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  // 会话吊销：无状态 JWT 记不下「已登出」，这里按用户存一个时间点，
  // 签发时间早于该点的会话一律失效（登出即吊销该用户所有设备上的会话）。
  `CREATE TABLE IF NOT EXISTS ${SHARED_SCHEMA}.session_revocations (
     sub            text PRIMARY KEY,
     revoked_before timestamptz NOT NULL,
     updated_at     timestamptz NOT NULL DEFAULT now()
   )`,
  // 运行期配置：单行结构化表，一个字段一列；NULL 表示未配置（读取时回落到有效默认值）。
  // 密钥只写 *_enc（AES-256-GCM 密文），数组用 Postgres 原生数组类型。
  `CREATE TABLE IF NOT EXISTS ${APP_CONFIG_TABLE} (
     singleton              boolean PRIMARY KEY DEFAULT true CHECK (singleton),
     school_name            text,
     login_title            text,
     login_subtitle         text,
     footer_contact         text,
     brand_color            text,
     logo                   text,
     default_budget_max     integer,
     default_budget_period  text,
     default_rate_limit_rpm integer,
     default_rate_limit_tpm integer,
     -- 图片 / 语音默认并发：NULL = 未配置（回落默认 2）；0 是有效值（拒绝该类全部请求）
     default_rate_limit_image_concurrency integer,
     default_rate_limit_audio_concurrency integer,
     -- 登录数据统计总开关：NULL = 关闭（缺省关闭）
     activity_enabled       boolean,
     mode_assign_enabled    boolean,
     mode_member_enabled    boolean,
     mode_default           text,
     tencent_secret_id_enc  bytea,
     tencent_secret_key_enc bytea,
     tencent_permission_ids integer[],
     tencent_verify_status  text NOT NULL DEFAULT 'unverified',
     tencent_verify_message text,
     tencent_verified_at    timestamptz,
     currency_verify_status  text NOT NULL DEFAULT 'unverified',
     currency_verify_message text,
     currency_verified_at    timestamptz,
     updated_by  text,
     updated_at  timestamptz NOT NULL DEFAULT now()
   )`,
  // 登录认证配置单独一张单行结构化表：敏感度、备份口径与排查入口都能单独处理。
  `CREATE TABLE IF NOT EXISTS ${LOGIN_CONFIG_TABLE} (
     singleton                       boolean PRIMARY KEY DEFAULT true CHECK (singleton),
     provider                        text,
     login_methods                   text[],
     oauth2_authorization_endpoint   text,
     oauth2_token_endpoint           text,
     oauth2_user_info_endpoint       text,
     oauth2_client_id                text,
     oauth2_client_secret_enc        bytea,
     oauth2_scopes                   text,
     oauth2_token_auth_method        text,
     oauth2_user_info_token_carrier  text,
     oauth2_field_map_subject        text,
     oauth2_field_map_email          text,
     oauth2_field_map_name           text,
     oauth2_field_map_school_code    text,
     oauth2_field_map_school_name    text,
     oauth2_field_map_department     text,
     oauth2_field_map_roles          text,
     admin_roles                     text[],
     teacher_roles                   text[],
     student_roles                   text[],
     cas_login_url                   text,
     cas_ticket_validate_url         text,
     restrict_enabled                boolean,
     restrict_conditions             jsonb,
     updated_by  text,
     updated_at  timestamptz NOT NULL DEFAULT now(),
     local_admin_mode                text,
     local_admin_username            text,
     local_admin_password_enc        bytea,
     wecom_corp_id                   text,
     wecom_agent_id                  text,
     wecom_client_secret_enc         bytea,
     wecom_scope                     text
   )`,
  // 默认限流（开户时写入网关 users.rate_limit；NULL = 不限）
  // 给「表已存在但缺这两列」的老库补列；新建表已在 DDL 里带这两列，这里是空操作
  //
  // ⚠ 顺序要求：这些 ALTER 必须排在 app_config / login_config 的 CREATE TABLE **之后**。
  // `ADD COLUMN IF NOT EXISTS` 只对列判存，表本身不存在时整条语句会报错；
  // 一旦排在建表之前，全新库（没有任何 portal 表）会在事务里失败并整体回滚，
  // 表现是「门户起来了但读不到配置：relation portal.app_config does not exist」。
  `ALTER TABLE ${APP_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS default_rate_limit_rpm integer`,
  `ALTER TABLE ${APP_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS default_rate_limit_tpm integer`,
  // 图片 / 语音默认并发：NULL = 未配置（回落默认 2）；0 是有效值，不能当未配置
  `ALTER TABLE ${APP_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS default_rate_limit_image_concurrency integer`,
  `ALTER TABLE ${APP_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS default_rate_limit_audio_concurrency integer`,
  // 登录数据统计总开关：缺省 NULL（= 关闭）。关闭后两站不采集、网关不出接口、菜单不展示。
  `ALTER TABLE ${APP_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS activity_enabled boolean`,
  // 部署管理员（引导期账号密码登录）从「只能环境变量」改为「可界面配置」。
  // 归属 login 分区，所以加在 login_config 上，不是 app_config。
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS local_admin_mode text`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS local_admin_username text`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS local_admin_password_enc bytea`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS local_admin_salt text`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS local_admin_iterations integer`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS local_admin_stored_key text`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS local_admin_server_key text`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS local_admin_verifier_updated_at timestamptz`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS oauth2_field_map_department text`,
  // 登录方式改为多选：多种 SSO 协议可并存，也可与账号密码并存。
  // 老库这一列是 NULL，读取时按旧的 `provider` 单值回落成单元素集合（见 overlay）。
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS login_methods text[]`,
  // 角色自动同步管理员：登录用户角色命中配置值时加入管理员名单（只增不删）
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS admin_roles text[]`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS teacher_roles text[]`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS student_roles text[]`,
  // 企业微信（自建应用）登录：Secret 只存 AES-GCM 密文；scope 默认 snsapi_base 由代码层提供，
  // 列留空表示未配置，便于部署种子按「只补空值」写入。
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS wecom_corp_id text`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS wecom_agent_id text`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS wecom_client_secret_enc bytea`,
  `ALTER TABLE ${LOGIN_CONFIG_TABLE} ADD COLUMN IF NOT EXISTS wecom_scope text`,
  // 配置变更审计：只存键名、动作与脱敏提示，永不存明文/密文
  `CREATE TABLE IF NOT EXISTS ${SHARED_SCHEMA}.config_audit (
     id         bigserial PRIMARY KEY,
     key        text NOT NULL,
     action     text NOT NULL,
     value_hint text,
     actor_sub  text,
     actor_ip   text,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  // 登录事件与页面访问表：由共享包 `packages/portal-activity` 单一维护，
  // 两站展开同一份语句，避免手写两份 DDL 时漏改一侧。
  ...ACTIVITY_SCHEMA_STATEMENTS,
];


export const PORTAL_SCHEMA_STATEMENTS: readonly string[] = [
  ...SHARED_TABLE_STATEMENTS,
  `CREATE SCHEMA IF NOT EXISTS ${OWN_SCHEMA}`,
  `CREATE TABLE IF NOT EXISTS ${OWN_SCHEMA}.activity_configs (
     id          text PRIMARY KEY,
     title       text NOT NULL,
     points      integer NOT NULL,
     period      text NOT NULL,
     summary     jsonb NOT NULL DEFAULT '[]'::jsonb,
     grant_mode  text,
     model_ids   jsonb NOT NULL DEFAULT '[]'::jsonb,
     badge       text,
     cta_label   text,
     starts_on   text,
     ends_on     text,
     weekdays    smallint[],
     closed_hint text,
     featured    boolean NOT NULL DEFAULT false,
     enabled     boolean NOT NULL DEFAULT true,
     sort_order  integer NOT NULL DEFAULT 0,
     created_at  timestamptz NOT NULL DEFAULT now(),
     updated_at  timestamptz NOT NULL DEFAULT now()
   )`,
  `ALTER TABLE ${OWN_SCHEMA}.activity_configs ADD COLUMN IF NOT EXISTS grant_mode text`,
  `ALTER TABLE ${OWN_SCHEMA}.activity_configs ADD COLUMN IF NOT EXISTS model_ids jsonb NOT NULL DEFAULT '[]'::jsonb`,
  // 成员账号申请单（原成员站 `portal_member.member_applications`，一行一张单）
  `CREATE TABLE IF NOT EXISTS ${OWN_SCHEMA}.member_applications (
     id                      text PRIMARY KEY,
     applicant_sub           text NOT NULL,
     applicant_name          text NOT NULL,
     user_id                 integer NOT NULL,
     member_name             text NOT NULL,
     email                   text NOT NULL,
     country_code            text NOT NULL,
     phone                   text NOT NULL,
     department_path         text NOT NULL DEFAULT '',
     resolved_node_id        integer,
     resolved_node_path      text,
     remark                  text NOT NULL DEFAULT '',
     status                  text NOT NULL,
     uin                     text,
     error_code              text,
     error_message           text,
     tencent_request_id      text,
     review_note             text,
     reviewed_by             text,
     reviewed_at             text,
     provisioning_started_at text,
     removing_started_at     text,
     deleted_at              text,
     delete_request_id       text,
     delete_error            text,
     last_attempt_at         text,
     revision                integer NOT NULL DEFAULT 0,
     events                  jsonb NOT NULL DEFAULT '[]'::jsonb,
     created_at              text NOT NULL,
     updated_at              text NOT NULL
   )`,
  // 已存在的旧表不会随 CREATE TABLE IF NOT EXISTS 补列，这里幂等补上 revision
  `ALTER TABLE ${OWN_SCHEMA}.member_applications ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0`,
  // 删除成员账号（active → removing → deleted）
  `ALTER TABLE ${OWN_SCHEMA}.member_applications ADD COLUMN IF NOT EXISTS removing_started_at text`,
  `ALTER TABLE ${OWN_SCHEMA}.member_applications ADD COLUMN IF NOT EXISTS deleted_at text`,
  `ALTER TABLE ${OWN_SCHEMA}.member_applications ADD COLUMN IF NOT EXISTS delete_request_id text`,
  `ALTER TABLE ${OWN_SCHEMA}.member_applications ADD COLUMN IF NOT EXISTS delete_error text`,
  `CREATE INDEX IF NOT EXISTS idx_portal_member_applications_sub ON ${OWN_SCHEMA}.member_applications (applicant_sub)`,
  // 一人一单：业务上必然唯一（提交前按 applicant_sub 查重 + advisory lock），
  // 这里补数据库兜底，避免并发/历史数据出现同一人多行导致 findBySub 只取第一条。
  // 先清理重复行（保留最近更新的一条），否则唯一索引会建失败并让进程启动即崩。
  `DELETE FROM ${OWN_SCHEMA}.member_applications a
     USING ${OWN_SCHEMA}.member_applications b
     WHERE a.applicant_sub = b.applicant_sub
       AND (a.updated_at < b.updated_at OR (a.updated_at = b.updated_at AND a.id < b.id))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uk_portal_member_applications_sub ON ${OWN_SCHEMA}.member_applications (applicant_sub)`,
];

/**
 * 登录配置拆分迁移：把还留在 `app_config` 里的 `auth.*` 行搬进 `login_config`。
 *
 * 幂等：每次启动都会执行，搬完旧表里就没有这些行了，后续执行是空操作。
 * `ON CONFLICT ... DO UPDATE ... WHERE` 只在旧行更新时间更晚时覆盖新表，
 * 避免手工回填的旧值把新表里的新值盖掉；`RETURNING` 用来统计真实迁移条数。
 */
export const LOGIN_CONFIG_MIGRATION_SQL = `
  INSERT INTO ${LOGIN_CONFIG_TABLE} (
    key, value_plain, value_enc, is_secret, updated_by, updated_at,
    verify_status, verify_message, verified_at
  )
  SELECT key, value_plain, value_enc, is_secret, updated_by, updated_at,
         verify_status, verify_message, verified_at
    FROM ${APP_CONFIG_TABLE}
   WHERE key LIKE '${LOGIN_CONFIG_KEY_PREFIX}%'
  ON CONFLICT (key) DO UPDATE
    SET value_plain    = EXCLUDED.value_plain,
        value_enc      = EXCLUDED.value_enc,
        is_secret      = EXCLUDED.is_secret,
        updated_by     = EXCLUDED.updated_by,
        updated_at     = EXCLUDED.updated_at,
        verify_status  = EXCLUDED.verify_status,
        verify_message = EXCLUDED.verify_message,
        verified_at    = EXCLUDED.verified_at
    WHERE EXCLUDED.updated_at > ${LOGIN_CONFIG_TABLE}.updated_at
  RETURNING key
`;

/** 迁移后清掉旧表里的登录配置：保证同一份配置只存在于一张表，不会读串 */
export const LOGIN_CONFIG_CLEANUP_SQL =
  `DELETE FROM ${APP_CONFIG_TABLE} WHERE key LIKE '${LOGIN_CONFIG_KEY_PREFIX}%'`;

/** SQL 文本只由代码里的常量/描述符拼成，不接受外部输入 */
function sqlStringList(values: readonly string[]): string {
  return values.map((value) => `'${value.replace(/'/g, "''")}'`).join(', ');
}

/**
 * 登录限制条件的迁移表达式。
 *
 * 旧模型是「一个字段 + 多个允许值、任一命中」，新模型是「多条条件、且」：
 * 这里把每个允许值展开成一条独立条件（更严格，宁可拒绝也不静默放开）。
 */
function legacyConditionsExpression(legacyTable: string): string {
  const raw = (key: string) =>
    `(SELECT value_plain FROM ${legacyTable} WHERE key = ${sqlStringList([key])} LIMIT 1)`;
  const values = `CASE
      WHEN btrim(${raw('auth.restrict.allowedValues')}) LIKE '[%'
        THEN ${raw('auth.restrict.allowedValues')}::jsonb
      ELSE to_jsonb(string_to_array(coalesce(${raw('auth.restrict.allowedValues')}, ''), ','))
    END`;
  return `(SELECT jsonb_agg(jsonb_build_object(
             'field', coalesce(nullif(btrim(${raw('auth.restrict.field')}), ''), 'subject'),
             'path', coalesce(btrim(${raw('auth.restrict.customField')}), ''),
             'value', btrim(item)
           ) ORDER BY btrim(item))
           FILTER (WHERE btrim(item) <> '')
           FROM jsonb_array_elements_text(${values}) AS item)`;
}

/** 旧 EAV 表某个字段的取值表达式；密钥列取 value_enc，数组列从 JSON 文本转成 Postgres 数组 */
function legacyFieldExpression(field: ConfigField, legacyTable: string): string {
  const def = FIELDS[field];
  if (def.type === 'conditions') return legacyConditionsExpression(legacyTable);
  const key = sqlStringList([def.auditName]);
  if (def.secret) {
    return `(SELECT value_enc FROM ${legacyTable} WHERE key = ${key} LIMIT 1)`;
  }
  if (def.type === 'number[]' || def.type === 'string[]') {
    const cast = def.type === 'number[]' ? 'integer' : 'text';
    // 旧 EAV 里数组既可能是 '[1,2]'，也可能是逗号串 'a,b'，两种都兼容
    const raw = `(SELECT value_plain FROM ${legacyTable} WHERE key = ${key} LIMIT 1)`;
    const json = `CASE
        WHEN btrim(${raw}) LIKE '[%' THEN ${raw}::jsonb
        ELSE to_jsonb(string_to_array(coalesce(${raw}, ''), ','))
      END`;
    return `(SELECT coalesce(array_agg(btrim(item)::${cast}) FILTER (WHERE btrim(item) <> ''), '{}'::${cast}[])
               FROM jsonb_array_elements_text(${json}) AS item)`;
  }
  const raw = `max(value_plain) FILTER (WHERE key = ${key})`;
  if (def.type === 'number') return `(${raw})::integer`;
  if (def.type === 'boolean') return `(${raw})::boolean`;
  return raw;
}

/** 探测分组的验证状态：按组内最差项合并（failed > unverified > ok） */
function legacyVerifyExpressions(group: ProbeGroup): string[] {
  const keys = sqlStringList(fieldsForProbe(group).map((field) => FIELDS[field].auditName));
  const scoped = `FILTER (WHERE key IN (${keys}))`;
  return [
    `CASE
       WHEN count(*) ${scoped} = 0 THEN 'unverified'
       WHEN bool_or(verify_status = 'failed') ${scoped} THEN 'failed'
       WHEN bool_or(verify_status IS DISTINCT FROM 'ok') ${scoped} THEN 'unverified'
       ELSE 'ok'
     END`,
    `(max(verify_message) FILTER (WHERE key IN (${keys}) AND verify_status IS DISTINCT FROM 'ok'))`,
    `(max(verified_at) ${scoped})`,
  ];
}

function legacyInsertSql(
  table: string,
  legacyTable: string,
  fields: readonly ConfigField[],
  verifyGroups: readonly ProbeGroup[]
): string {
  const verifyColumns = verifyGroups.flatMap((group) => [
    `${group}_verify_status`,
    `${group}_verify_message`,
    `${group}_verified_at`,
  ]);
  const verifyExpressions = verifyGroups.flatMap((group) =>
    legacyVerifyExpressions(group)
  );
  const columns = [
    'singleton',
    ...fields.map((field) => FIELDS[field].column),
    ...verifyColumns,
    'updated_by',
    'updated_at',
  ];
  const values = [
    'true',
    ...fields.map((field) => legacyFieldExpression(field, legacyTable)),
    ...verifyExpressions,
    'max(updated_by)',
    'coalesce(max(updated_at), now())',
  ];
  return `INSERT INTO ${table} (${columns.join(', ')})\n  SELECT ${values.join(', ')}\n    FROM ${legacyTable}`;
}

/**
 * EAV → 结构化单行表的透视迁移 SQL（用描述符生成，避免列清单与代码漂移）。
 * 只在检测到旧表时执行；两批 SQL 与建表、DROP 在同一个事务里。
 */
export function buildStructuredConfigMigrationSql(): { app: string; login: string } {
  return {
    app: legacyInsertSql(
      APP_CONFIG_TABLE,
      LEGACY_APP_CONFIG_TABLE,
      APP_FIELD_NAMES,
      ['tencent', 'currency']
    ),
    login: legacyInsertSql(
      LOGIN_CONFIG_TABLE,
      LEGACY_LOGIN_CONFIG_TABLE,
      LOGIN_FIELD_NAMES,
      []
    ),
  };
}

/** 用 information_schema 判断表是否还是旧 EAV 形态（有 key 列） */
async function isEavTable(db: Db, table: string): Promise<boolean> {
  const [schemaName, tableName] = table.split('.');
  const { rows } = await db.query<{ hasKey: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2 AND column_name = 'key'
     ) AS "hasKey"`,
    [schemaName, tableName]
  );
  return Boolean(rows[0]?.hasKey);
}

let ready: Promise<void> | null = null;

/**
 * 确保门户自己的 schema 与表存在。
 *
 * 失败时清掉缓存的 Promise，下次调用重试（数据库晚于门户起来是常见情况）。
 */
export function ensurePortalSchema(): Promise<void> {
  if (!ready) {
    ready = createSchema().catch((error: unknown) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

async function createSchema(): Promise<void> {
  await withTransaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [SCHEMA_LOCK_KEY]);

    // 先跑一次 DDL：settings / config_audit 等表必须存在才能读写迁移标记。
    // CREATE TABLE IF NOT EXISTS 对已有的 EAV 配置表是空操作，改名后会再跑一次建新表。
    for (const sql of PORTAL_SCHEMA_STATEMENTS) await db.query(sql);
    // 废弃索引清理必须放在迁移标记的提前返回之前：老库早已打过标记，
    // 放到后面就永远跑不到，那个索引会一直留着继续吃写入。
    for (const sql of ACTIVITY_OBSOLETE_INDEX_STATEMENTS) await db.query(sql);
    // 三 schema → portal 的一次性合并。必须放在结构化迁移标记的提前返回之前：
    // 老库早就打过那个标记，放后面会让合并永远跑不到。
    await migrateLegacySchemas(db, { log: (message) => console.info(message) });
    if (await readSetting(db, STRUCTURED_MIGRATION_MARKER)) return;

    const [appEav, loginEav] = await Promise.all([
      isEavTable(db, APP_CONFIG_TABLE),
      isEavTable(db, LOGIN_CONFIG_TABLE),
    ]);

    // 更早的版本把 auth.* 混在 app_config 里，先做一次拆分再透视成结构化列。
    if (appEav && loginEav) {
      await db.query(LOGIN_CONFIG_MIGRATION_SQL);
      await db.query(LOGIN_CONFIG_CLEANUP_SQL);
    }

    // PostgreSQL 的 RENAME TO 只接受表名，不接受 schema 限定名
    if (appEav) await db.query(`ALTER TABLE ${APP_CONFIG_TABLE} RENAME TO ${LEGACY_APP_CONFIG_TABLE.split('.')[1]}`);
    if (loginEav) {
      await db.query(`ALTER TABLE ${LOGIN_CONFIG_TABLE} RENAME TO ${LEGACY_LOGIN_CONFIG_TABLE.split('.')[1]}`);
    }

    if (appEav || loginEav) {
      for (const sql of PORTAL_SCHEMA_STATEMENTS) await db.query(sql);
    }

    const migration = buildStructuredConfigMigrationSql();
    if (appEav) {
      await db.query(migration.app);
      await db.query(`DROP TABLE ${LEGACY_APP_CONFIG_TABLE}`);
      console.info(`[portal-schema] 已把通用配置迁移到 ${APP_CONFIG_TABLE} 的结构化列`);
    }
    if (loginEav) {
      await db.query(migration.login);
      await db.query(`DROP TABLE ${LEGACY_LOGIN_CONFIG_TABLE}`);
      console.info(`[portal-schema] 已把登录配置迁移到 ${LOGIN_CONFIG_TABLE} 的结构化列`);
    }

    await writeSetting(db, STRUCTURED_MIGRATION_MARKER, new Date().toISOString());
  });
}

/** 测试用：忘掉「已建表」状态 */
export function resetPortalSchemaCache(): void {
  ready = null;
}

/** 单个键的标记（内部迁移用）。 */
export async function readSetting(db: Db, key: string): Promise<string | null> {
  // ⚠️ 必须用模板字符串：单引号里 `${...}` 不会插值，PG 会在 `$` 处报语法错误
  const { rows } = await db.query<{ value: string }>(
    `SELECT value FROM ${SETTINGS_TABLE} WHERE key = $1`,
    [key]
  );
  return rows[0]?.value ?? null;
}

export async function writeSetting(db: Db, key: string, value: string): Promise<void> {
  await db.query(
    `INSERT INTO ${SHARED_SCHEMA}.settings (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, value]
  );
}
