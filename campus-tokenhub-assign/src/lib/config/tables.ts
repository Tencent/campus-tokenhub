/**
 * 表名与 schema 的唯一声明处。
 *
 * 合并后只有**一个** schema：`portal`。管理员名单、登录配置、品牌、会话吊销、审计、
 * 运营活动、成员申请单、登录/访问埋点全部在同一 schema 下（见 design D6）。
 *
 * 与网关的 `octafuse_gateway.*` 仍然隔离：门户不建也不改网关表，唯一例外是管理员候选页
 * 只读 `octafuse_gateway.users` 补姓名（失败降级）。
 *
 * 历史背景：拆仓期间曾分 `portal_shared` / `portal_assign` / `portal_member` 三层，
 * 启动迁移会把它们并入 `portal` 并改名为 `*_backup_<日期>`（见 `db/schema-migration.ts`）。
 */

export const PORTAL_SCHEMA = 'portal';

/** 兼容旧调用点的别名：合并后两个 schema 常量语义相同 */
export const SHARED_SCHEMA = PORTAL_SCHEMA;
export const OWN_SCHEMA = PORTAL_SCHEMA;

export function ownSchema(): string {
  return OWN_SCHEMA;
}

export function ownTable(name: string): string {
  return `${OWN_SCHEMA}.${name}`;
}

export const ADMINS_TABLE = ownTable('admins');
export const APP_CONFIG_TABLE = ownTable('app_config');
export const LOGIN_CONFIG_TABLE = ownTable('login_config');
export const SETTINGS_TABLE = ownTable('settings');
export const SESSION_REVOCATIONS_TABLE = ownTable('session_revocations');
export const CONFIG_AUDIT_TABLE = ownTable('config_audit');

/** 结构化迁移期间的临时表名（迁移完成后在同事务内 DROP） */
export const LEGACY_APP_CONFIG_TABLE = ownTable('app_config_eav_legacy');
export const LEGACY_LOGIN_CONFIG_TABLE = ownTable('login_config_eav_legacy');

export const ACTIVITY_CONFIGS_TABLE = ownTable('activity_configs');
export const MEMBER_APPLICATIONS_TABLE = ownTable('member_applications');

/** 供新代码按语义取表名，避免手写字符串 */
export function tables() {
  return {
    admins: ADMINS_TABLE,
    appConfig: APP_CONFIG_TABLE,
    loginConfig: LOGIN_CONFIG_TABLE,
    settings: SETTINGS_TABLE,
    sessionRevocations: SESSION_REVOCATIONS_TABLE,
    configAudit: CONFIG_AUDIT_TABLE,
    activityConfigs: ACTIVITY_CONFIGS_TABLE,
    memberApplications: MEMBER_APPLICATIONS_TABLE,
    loginEvents: ownTable('login_events'),
    pageViews: ownTable('page_views'),
  } as const;
}

/** settings 表里的迁移标记：存在即表示两张配置表已是结构化形态 */
export const STRUCTURED_MIGRATION_MARKER = 'config.structured.v1';

/**
 * 旧 EAV 登录配置键前缀，只用于一次性迁移 SQL 里的 `LIKE 'auth.%'`。
 * 新结构化表按字段 id 直接读写，不再按 key 字符串路由。
 */
export const LOGIN_CONFIG_KEY_PREFIX = 'auth.';
