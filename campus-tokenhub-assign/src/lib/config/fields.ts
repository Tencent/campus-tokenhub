/**
 * 配置字段模型：两张结构化表的类型化「唯一声明处」。
 *
 * 替代原来的 `CONFIG_REGISTRY`（一行一个 key 字符串）：
 * - `StoredAppConfig` / `StoredLoginConfig` 是数据库行的类型化形状（NULL = 未配置，回落默认值）；
 * - `APP_FIELDS` / `LOGIN_FIELDS` 声明每个字段的列名、校验规则与稳定元信息；
 * - 上层只按字段 id（keyof Stored*）读写，不再用 `auth.*` 之类的字符串做查找。
 *
 * `auditName` / `cryptoKey` 保留旧 key 名不是业务 key：前者让审计记录可读且连续，
 * 后者是历史密文的 HKDF info + AAD，换掉会导致已落库的 Client Secret / AK/SK 解不开。
 */

import {
  PERMISSION_ID_MAX,
  PERMISSION_ID_MIN,
  REQUIRED_PERMISSION_IDS,
  toList,
} from './parse';
import { isDangerousSvg, parseLogoDataUrl } from './logo';
import { LOGIN_METHODS } from '@/lib/auth/login-methods';

export class ConfigValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigValueError';
  }
}

/** 登录限制可用的字段（与字段映射后的身份字段同名；`custom` 表示任意 claims 级联路径） */
export type RestrictFieldName =
  | 'subject'
  | 'email'
  | 'name'
  | 'schoolCode'
  | 'schoolName'
  | 'roles'
  | 'custom';

export const RESTRICT_FIELD_NAMES: readonly RestrictFieldName[] = [
  'subject',
  'email',
  'name',
  'schoolCode',
  'schoolName',
  'roles',
  'custom',
];

/**
 * 登录限制条件：多条之间是「且」，全部满足才允许登录；
 * 单条按该字段的候选值「任一命中」（`roles` 这类多值字段才有多个候选）。
 */
export type RestrictCondition = {
  field: RestrictFieldName;
  /** 仅 field='custom' 使用：claims 级联路径，如 data.user_id */
  path: string;
  value: string;
};

export type ConfigValue =
  | string
  | number
  | boolean
  | string[]
  | number[]
  | RestrictCondition[];
export type FieldType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'enum'
  | 'string[]'
  | 'number[]'
  | 'conditions'
  | 'image';
export type ProbeGroup = 'tencent' | 'currency';
export type ConfigSection = 'app' | 'login';
export type SettingsGroup = 'school' | 'quota' | 'member' | 'auth';

/** 门户模式：学校配额 / 个人自费；三字段的组合约束见 `validate.ts` 的 validateModes */
export const PORTAL_MODES = ['assign', 'member'] as const;
export type PortalMode = (typeof PORTAL_MODES)[number];

export type ModeConfig = {
  /** 学校配额模式开关；与 memberEnabled 不能同时为 false */
  assignEnabled: boolean;
  /** 个人自费模式开关 */
  memberEnabled: boolean;
  /** 未带模式偏好时的落地模式；必须是已开启的模式 */
  defaultMode: PortalMode;
};

/** 模式默认值：两模式开启、默认采买。DB 列为 NULL 时回落到这里 */
export const DEFAULT_MODES: ModeConfig = {
  assignEnabled: true,
  memberEnabled: true,
  defaultMode: 'assign',
};

export type StoredAppConfig = {
  schoolName: string | null;
  loginTitle: string | null;
  loginSubtitle: string | null;
  footerContact: string | null;
  brandColor: string | null;
  logo: string | null;
  defaultBudgetMax: number | null;
  defaultBudgetPeriod: string | null;
  /** 开户默认限流（写入网关 `users.rate_limit`）；NULL = 不限 */
  defaultRateLimitRpm: number | null;
  defaultRateLimitTpm: number | null;
  /**
   * 开户默认图片并发（写入网关 `users.rate_limit.imageConcurrency`）。
   * NULL = 未配置，回落默认 2；`0` 是有效值（拒绝全部图片请求），不能当成未配置。
   */
  defaultRateLimitImageConcurrency: number | null;
  /** 开户默认语音并发（写入网关 `users.rate_limit.audioConcurrency`）；语义同上 */
  defaultRateLimitAudioConcurrency: number | null;
  /** 登录数据统计总开关：NULL / false = 关闭（缺省关闭），true 才采集与展示 */
  activityEnabled: boolean | null;
  /** 模式开关与默认模式：NULL 时回落默认 true / true / assign */
  modeAssignEnabled: boolean | null;
  modeMemberEnabled: boolean | null;
  modeDefault: string | null;
  tencentSecretId: string | null;
  tencentSecretKey: string | null;
  tencentPermissionIds: number[] | null;
};

export type StoredLoginConfig = {
  /**
   * 旧版单选登录方式：只为兼容历史数据保留。
   *
   * `loginMethods` 为空时按它回落成单元素集合；设置页不再写它。
   */
  provider: string | null;
  /** 已启用的登录方式（多选）：多种 SSO 协议可并存，也可与 `local`（账号密码）并存 */
  loginMethods: string[] | null;
  oauth2AuthorizationEndpoint: string | null;
  oauth2TokenEndpoint: string | null;
  oauth2UserInfoEndpoint: string | null;
  oauth2ClientId: string | null;
  oauth2ClientSecret: string | null;
  oauth2Scopes: string | null;
  oauth2TokenAuthMethod: string | null;
  oauth2UserInfoTokenCarrier: string | null;
  oauth2FieldMapSubject: string | null;
  oauth2FieldMapEmail: string | null;
  oauth2FieldMapName: string | null;
  oauth2FieldMapSchoolCode: string | null;
  oauth2FieldMapSchoolName: string | null;
  oauth2FieldMapDepartment: string | null;
  oauth2FieldMapRoles: string | null;
  /** 登录用户角色命中这些值时自动加入管理员名单（只增不删） */
  adminRoles: string[] | null;
  teacherRoles: string[] | null;
  studentRoles: string[] | null;
  casLoginUrl: string | null;
  casTicketValidateUrl: string | null;
  /** 企业微信自建应用：三项必填 + 可选授权范围（未配置回落 snsapi_base） */
  wecomCorpId: string | null;
  wecomAgentId: string | null;
  wecomClientSecret: string | null;
  wecomScope: string | null;
  restrictEnabled: boolean | null;
  restrictConditions: RestrictCondition[] | null;
  /** 部署管理员（引导期账号密码登录）：只在 SSO 未齐或救急时用 */
  localAdminMode: string | null;
  localAdminUsername: string | null;
  localAdminPassword: string | null;
};

export type AppField = keyof StoredAppConfig;
export type LoginField = keyof StoredLoginConfig;
export type ConfigField = AppField | LoginField;

export type FieldDescriptor = {
  /** 数据库列名（只由类型化描述符提供，不接受外部输入） */
  column: string;
  section: ConfigSection;
  auditName: string;
  /** 只有密钥字段有：必须与旧版 key 完全一致，保证历史密文可解 */
  cryptoKey?: string;
  env?: string;
  type: FieldType;
  label: string;
  description?: string;
  secret?: boolean;
  enumValues?: readonly string[];
  min?: number;
  max?: number;
  exclusiveMin?: boolean;
  integer?: boolean;
  maxLength?: number;
  pattern?: RegExp;
  patternHint?: string;
  requiredItems?: readonly number[];
  probeGroup?: ProbeGroup;
};

const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const HTTP_URL = /^https?:\/\/[^\s]+$/i;

/** 企业微信配置的可复用片段：AgentID 格式、scope 枚举与默认值只有这一处来源 */
export const WECOM_AGENT_ID_PATTERN = /^\d+$/;
export const WECOM_SCOPES = ['snsapi_base', 'snsapi_privateinfo'] as const;
export type WecomScope = (typeof WECOM_SCOPES)[number];
export const DEFAULT_WECOM_SCOPE: WecomScope = 'snsapi_base';

export const APP_FIELDS: Record<AppField, FieldDescriptor> = {
  schoolName: {
    column: 'school_name', section: 'app', auditName: 'portal.school_name',
    type: 'string', label: '学校名称',
    description: '侧边栏展示；登录时认证方返回校名时以登录值为准', maxLength: 60,
  },
  loginTitle: {
    column: 'login_title', section: 'app', auditName: 'portal.login_title',
    type: 'string', label: '登录页标题', maxLength: 60,
  },
  loginSubtitle: {
    column: 'login_subtitle', section: 'app', auditName: 'portal.login_subtitle',
    type: 'string', label: '登录页副标题', maxLength: 120,
  },
  footerContact: {
    column: 'footer_contact', section: 'app', auditName: 'portal.footer_contact',
    type: 'string', label: '页脚联系窗口',
    description: '如「账号无法登录？联系信息化办公室 010-xxxx」', maxLength: 120,
  },
  brandColor: {
    column: 'brand_color', section: 'app', auditName: 'portal.brand_color',
    type: 'string', label: '主题色', pattern: HEX_COLOR, patternHint: '#rgb 或 #rrggbb', maxLength: 7,
  },
  logo: {
    column: 'logo', section: 'app', auditName: 'portal.logo',
    type: 'image', label: 'Logo', description: 'PNG / JPEG / SVG，不超过 200KB', maxLength: 280_000,
  },
  defaultBudgetMax: {
    column: 'default_budget_max', section: 'app', auditName: 'portal.default_budget_max',
    type: 'number', label: '开户默认额度',
    min: 0, exclusiveMin: true, probeGroup: 'currency',
  },
  defaultBudgetPeriod: {
    column: 'default_budget_period', section: 'app', auditName: 'portal.default_budget_period',
    type: 'enum', label: '额度周期',
    enumValues: ['daily', 'monthly', 'none'], probeGroup: 'currency',
  },
  // 默认限流：开户时写入网关 `users.rate_limit`；0 是有效值（拒绝全部），留空才表示不限
  defaultRateLimitRpm: {
    column: 'default_rate_limit_rpm', section: 'app', auditName: 'portal.default_rate_limit_rpm',
    type: 'number', label: '开户默认 RPM',
    min: 0, integer: true,
  },
  defaultRateLimitTpm: {
    column: 'default_rate_limit_tpm', section: 'app', auditName: 'portal.default_rate_limit_tpm',
    type: 'number', label: '开户默认 TPM',
    min: 0, integer: true,
  },
  // 图片 / 语音并发：NULL = 未配置（回落默认 2）；0 是有效值（拒绝该类全部请求）
  defaultRateLimitImageConcurrency: {
    column: 'default_rate_limit_image_concurrency', section: 'app',
    auditName: 'portal.default_rate_limit_image_concurrency',
    type: 'number', label: '开户默认图片并发',
    min: 0, integer: true,
  },
  defaultRateLimitAudioConcurrency: {
    column: 'default_rate_limit_audio_concurrency', section: 'app',
    auditName: 'portal.default_rate_limit_audio_concurrency',
    type: 'number', label: '开户默认语音并发',
    min: 0, integer: true,
  },
  activityEnabled: {
    column: 'activity_enabled', section: 'app', auditName: 'portal.activity_enabled',
    type: 'boolean', label: '登录数据统计',
    description: '开启后采集两站的登录与页面访问，并在管理台「分析 → 登录数据」展示；关闭时不采集、接口关闭、菜单隐藏',
  },
  // 模式三字段是一组约束：两开关不能同时关闭，默认模式必须是已开启的模式（见 validateModes）
  modeAssignEnabled: {
    column: 'mode_assign_enabled', section: 'app', auditName: 'portal.mode_assign_enabled',
    type: 'boolean', label: '学校配额模式',
    description: '关闭后算力、模型集市等采买入口隐藏，访问对应页面会被重定向',
  },
  modeMemberEnabled: {
    column: 'mode_member_enabled', section: 'app', auditName: 'portal.mode_member_enabled',
    type: 'boolean', label: '个人自费模式',
    description: '关闭后成员账号与成员审核入口隐藏，访问对应页面会被重定向',
  },
  modeDefault: {
    column: 'mode_default', section: 'app', auditName: 'portal.mode_default',
    type: 'enum', label: '默认模式',
    description: '未带模式偏好时落地到该模式；必须是已开启的模式',
    enumValues: PORTAL_MODES,
  },
  tencentSecretId: {
    column: 'tencent_secret_id_enc', section: 'app', auditName: 'tencent.secret_id',
    cryptoKey: 'tencent.secret_id', env: 'TENCENTCLOUD_SECRET_ID',
    type: 'string', label: '腾讯云 CAM SecretId', secret: true, maxLength: 128,
    probeGroup: 'tencent',
  },
  tencentSecretKey: {
    column: 'tencent_secret_key_enc', section: 'app', auditName: 'tencent.secret_key',
    cryptoKey: 'tencent.secret_key', env: 'TENCENTCLOUD_SECRET_KEY',
    type: 'string', label: '腾讯云 CAM SecretKey', secret: true, maxLength: 256,
    probeGroup: 'tencent',
  },
  tencentPermissionIds: {
    column: 'tencent_permission_ids', section: 'app', auditName: 'tencent.permission_ids',
    env: 'MEMBER_ACCOUNT_PERMISSION_IDS', type: 'number[]', label: '财务权限',
    min: PERMISSION_ID_MIN, max: PERMISSION_ID_MAX, integer: true,
    requiredItems: REQUIRED_PERMISSION_IDS,
  },
};

export const LOGIN_FIELDS: Record<LoginField, FieldDescriptor> = {
  localAdminMode: {
    column: 'local_admin_mode', section: 'login', auditName: 'auth.localAdmin.mode',
    env: 'PORTAL_ADMIN_LOGIN', type: 'enum', label: '通道状态',
    description:
      '自动（推荐）：先保留，统一认证调通后由运维改为「关闭」；强制开启：始终保留，仅救急用；关闭：通道立即失效，已签发的密码会话同时作废',
    enumValues: ['auto', 'on', 'off'],
  },
  localAdminUsername: {
    column: 'local_admin_username', section: 'login', auditName: 'auth.localAdmin.username',
    env: 'PORTAL_ADMIN_USERNAME', type: 'string', label: '部署管理员账号',
    description: '第一次配置统一认证时用；调通后把上面的「通道状态」改成「关闭」',
    maxLength: 64,
  },
  localAdminPassword: {
    column: 'local_admin_password_enc', section: 'login', auditName: 'auth.localAdmin.password',
    cryptoKey: 'auth.localAdmin.password', env: 'PORTAL_ADMIN_PASSWORD',
    type: 'string', label: '部署管理员密码', secret: true, maxLength: 256,
    description: '落库加密保存；留空表示不配置（不显示原值）',
  },
  provider: {
    column: 'provider', section: 'login', auditName: 'auth.provider',
    type: 'enum', label: '用户登录方式（旧字段）',
    description: '历史单选字段，仅用于旧数据回落；设置页改用「登录方式（可多选）」',
    enumValues: ['oauth2', 'cas', 'wecom', 'local'],
  },
  loginMethods: {
    column: 'login_methods', section: 'login', auditName: 'auth.loginMethods',
    type: 'string[]', label: '登录方式（可多选）',
    description:
      '师生在登录页可以用哪些方式进来：统一身份认证（OAuth2 / CAS / 企业微信）可同时启用多种，也可与「账号密码」并存；保存后立即生效',
    enumValues: LOGIN_METHODS,
  },
  oauth2AuthorizationEndpoint: {
    column: 'oauth2_authorization_endpoint', section: 'login', auditName: 'auth.oauth2.authorizationEndpoint',
    type: 'string', label: '认证授权端点 URL',
    description: '即 Authorization Endpoint，浏览器跳到这里授权', pattern: HTTP_URL, maxLength: 500,
  },
  oauth2TokenEndpoint: {
    column: 'oauth2_token_endpoint', section: 'login', auditName: 'auth.oauth2.tokenEndpoint',
    type: 'string', label: 'Token 端点 URL',
    description: '即 Token Endpoint，服务端用 authorization code 换 token', pattern: HTTP_URL, maxLength: 500,
  },
  oauth2UserInfoEndpoint: {
    column: 'oauth2_user_info_endpoint', section: 'login', auditName: 'auth.oauth2.userInfoEndpoint',
    type: 'string', label: '用户信息端点 URL',
    description: '即 Userinfo Endpoint，用 token 读取当前用户身份', pattern: HTTP_URL, maxLength: 500,
  },
  oauth2ClientId: {
    column: 'oauth2_client_id', section: 'login', auditName: 'auth.oauth2.clientId',
    type: 'string', label: 'Client ID', maxLength: 200,
  },
  oauth2ClientSecret: {
    column: 'oauth2_client_secret_enc', section: 'login', auditName: 'auth.oauth2.clientSecret',
    cryptoKey: 'auth.oauth2.clientSecret',
    type: 'string', label: 'Client Secret', secret: true, maxLength: 256,
  },
  oauth2Scopes: {
    column: 'oauth2_scopes', section: 'login', auditName: 'auth.oauth2.scopes',
    type: 'string', label: '授权范围',
    description: '空格分隔；留空回落 openid profile email', maxLength: 300,
  },
  oauth2TokenAuthMethod: {
    column: 'oauth2_token_auth_method', section: 'login', auditName: 'auth.oauth2.tokenAuthMethod',
    type: 'enum', label: 'Token 端点认证方式',
    description: '对应 Token Endpoint Auth Method',
    enumValues: ['client_secret_basic', 'client_secret_post'],
  },
  oauth2UserInfoTokenCarrier: {
    column: 'oauth2_user_info_token_carrier', section: 'login', auditName: 'auth.oauth2.userInfoTokenCarrier',
    type: 'enum', label: 'UserInfo Token 携带方式',
    enumValues: ['header', 'query'],
  },
  oauth2FieldMapSubject: {
    column: 'oauth2_field_map_subject', section: 'login', auditName: 'auth.oauth2.fieldMap.subject',
    type: 'string', label: '外部用户 ID',
    description: 'userinfo 里的字段路径，如 user_id 或 data.user_id；支持 {school_id}:{user_id} 模板；留空用内置兼容字段',
    maxLength: 200,
  },
  oauth2FieldMapEmail: {
    column: 'oauth2_field_map_email', section: 'login', auditName: 'auth.oauth2.fieldMap.email',
    type: 'string', label: '邮箱',
    description: '留空时用外部用户 ID 派生占位邮箱：{外部用户ID}@PORTAL_EMAIL_DOMAIN（默认 school.local）', maxLength: 200,
  },
  oauth2FieldMapName: {
    column: 'oauth2_field_map_name', section: 'login', auditName: 'auth.oauth2.fieldMap.name',
    type: 'string', label: '姓名',
    description: '留空时回退 user_name / name / nickname 等内置字段', maxLength: 200,
  },
  oauth2FieldMapSchoolCode: {
    column: 'oauth2_field_map_school_code', section: 'login', auditName: 'auth.oauth2.fieldMap.schoolCode',
    type: 'string', label: '学校编码',
    description: '机构 / 学校 ID 字段路径，如 school_id；供登录限制匹配', maxLength: 200,
  },
  oauth2FieldMapSchoolName: {
    column: 'oauth2_field_map_school_name', section: 'login', auditName: 'auth.oauth2.fieldMap.schoolName',
    type: 'string', label: '学校名称',
    description: '学校名称字段路径，如 school_name；侧边栏优先显示该值', maxLength: 200,
  },
  oauth2FieldMapDepartment: {
    column: 'oauth2_field_map_department', section: 'login', auditName: 'auth.oauth2.fieldMap.department',
    type: 'string', label: '部门字段', description: 'IdP 返回部门路径的字段名，如 department', maxLength: 200,
  },
  oauth2FieldMapRoles: {
    column: 'oauth2_field_map_roles', section: 'login', auditName: 'auth.oauth2.fieldMap.roles',
    type: 'string', label: '角色',
    description: '角色字段路径，如 role_name；支持数组或逗号分隔字符串', maxLength: 200,
  },
  teacherRoles: {
    column: 'teacher_roles', section: 'login', auditName: 'auth.teacherRoles',
    type: 'string[]', label: '教师角色取值', maxLength: 500,
    description: '多个值用逗号分隔，忽略英文大小写，例如 teacher, 1',
  },
  studentRoles: {
    column: 'student_roles', section: 'login', auditName: 'auth.studentRoles',
    type: 'string[]', label: '学生角色取值', maxLength: 500,
    description: '多个值用逗号分隔，忽略英文大小写，例如 student, 2',
  },
  adminRoles: {
    column: 'admin_roles', section: 'login', auditName: 'auth.adminRoles',
    type: 'string[]', label: '自动同步为管理员的角色',
    description:
      '登录用户的角色命中下列任一值（忽略大小写）时，自动加入管理员名单；只新增不删除，留空表示关闭',
    patternHint: '多个角色用逗号分隔，如 school_admin, super_admin',
    maxLength: 500,
  },
  casLoginUrl: {
    column: 'cas_login_url', section: 'login', auditName: 'auth.cas.loginUrl',
    type: 'string', label: 'CAS 认证 URL',
    description: '学校 CAS Server 的登录地址', pattern: HTTP_URL, maxLength: 500,
  },
  casTicketValidateUrl: {
    column: 'cas_ticket_validate_url', section: 'login', auditName: 'auth.cas.ticketValidateUrl',
    type: 'string', label: 'CAS Ticket 校验 URL',
    description: '学校 CAS Server 的 serviceValidate 地址', pattern: HTTP_URL, maxLength: 500,
  },
  wecomCorpId: {
    column: 'wecom_corp_id', section: 'login', auditName: 'auth.wecom.corpId',
    type: 'string', label: '企业 CorpID',
    description: '企业微信「我的企业 → 企业信息」页面获取', maxLength: 200,
  },
  wecomAgentId: {
    column: 'wecom_agent_id', section: 'login', auditName: 'auth.wecom.agentId',
    type: 'string', label: '应用 AgentID',
    description: '自建应用详情页的 AgentId，只能是数字', maxLength: 64,
    pattern: WECOM_AGENT_ID_PATTERN, patternHint: '纯数字，如 1000002',
  },
  wecomClientSecret: {
    column: 'wecom_client_secret_enc', section: 'login', auditName: 'auth.wecom.clientSecret',
    cryptoKey: 'auth.wecom.clientSecret',
    type: 'string', label: '应用 Secret', secret: true, maxLength: 256,
    description: '落库加密保存；留空表示不修改，如需清除请使用清除操作',
  },
  wecomScope: {
    column: 'wecom_scope', section: 'login', auditName: 'auth.wecom.scope',
    type: 'enum', label: '网页授权范围',
    description: '留空回落 snsapi_base；需要读取敏感资料时才选 snsapi_privateinfo',
    enumValues: WECOM_SCOPES,
  },
  restrictEnabled: {
    column: 'restrict_enabled', section: 'login', auditName: 'auth.restrict.enabled',
    type: 'boolean', label: '限制可登录的用户',
    description: '开启后，只有下方字段命中允许值的账号才能登录',
  },
  restrictConditions: {
    column: 'restrict_conditions', section: 'login', auditName: 'auth.restrict.conditions',
    type: 'conditions', label: '允许登录的条件',
    description: '多条条件必须全部满足（且）才能登录；同一字段只能填一个值',
  },
};

/**
 * 按 SSO 协议归属的登录参数。
 *
 * 设置页只显示当前协议的参数，「配置无法解密」告警同口径——当前协议用不到的
 * 字段坏掉不影响登录，不该催运维重填。
 */
export type SsoProvider = 'oauth2' | 'cas' | 'wecom';

export const SSO_PROVIDER_FIELDS: Record<SsoProvider, readonly LoginField[]> = {
  oauth2: [
    'oauth2AuthorizationEndpoint',
    'oauth2TokenEndpoint',
    'oauth2UserInfoEndpoint',
    'oauth2ClientId',
    'oauth2ClientSecret',
    'oauth2Scopes',
    'oauth2TokenAuthMethod',
    'oauth2UserInfoTokenCarrier',
    'oauth2FieldMapSubject',
    'oauth2FieldMapEmail',
    'oauth2FieldMapName',
    'oauth2FieldMapSchoolCode',
    'oauth2FieldMapSchoolName',
    'oauth2FieldMapDepartment',
    'oauth2FieldMapRoles',
  ],
  cas: ['casLoginUrl', 'casTicketValidateUrl'],
  wecom: ['wecomCorpId', 'wecomAgentId', 'wecomClientSecret', 'wecomScope'],
};

/** 字段 → 所属协议；不在表里的（portal / 账号密码 / 登录限制）与协议无关 */
const PROVIDER_FIELD_OWNER = new Map<ConfigField, SsoProvider>();
for (const [provider, fields] of Object.entries(SSO_PROVIDER_FIELDS) as [
  SsoProvider,
  readonly LoginField[],
][]) {
  for (const field of fields) PROVIDER_FIELD_OWNER.set(field, provider);
}

/**
 * 只保留「当前启用的登录方式用得到」的坏字段。
 *
 * 实测场景：先配过企业微信、后来改用 oauth2，库里残留的 `wecom_client_secret_enc`
 * 是上一套 `CONFIG_ENCRYPTION_KEY` / `SESSION_SECRET` 加密的，换过密钥后永远解不开。
 * 它对 oauth2 登录没有任何影响（不参与必填判定，也不进登录流程），
 * 却让设置页顶部长期挂着「请重新填写」，而企微参数在 oauth2 下根本不显示——用户无从处理。
 *
 * 登录方式可多选，因此这里按**集合**判定：任一已启用方式的参数坏掉都要催重填。
 */
export function brokenFieldsForProvider(
  brokenFields: readonly ConfigField[],
  methods: readonly string[] | string
): ConfigField[] {
  const enabled = new Set(typeof methods === 'string' ? [methods] : methods);
  return brokenFields.filter((field) => {
    const owner = PROVIDER_FIELD_OWNER.get(field);
    return owner === undefined || enabled.has(owner);
  });
}

export const FIELDS: Record<ConfigField, FieldDescriptor> = {
  ...APP_FIELDS,
  ...LOGIN_FIELDS,
};

export const APP_FIELD_NAMES = Object.keys(APP_FIELDS) as AppField[];
export const LOGIN_FIELD_NAMES = Object.keys(LOGIN_FIELDS) as LoginField[];
export const CONFIG_FIELD_NAMES = Object.keys(FIELDS) as ConfigField[];
export const SECRET_FIELD_NAMES = CONFIG_FIELD_NAMES.filter(
  (field) => FIELDS[field].secret
) as Extract<
  ConfigField,
  | 'tencentSecretId'
  | 'tencentSecretKey'
  | 'oauth2ClientSecret'
  | 'wecomClientSecret'
  | 'localAdminPassword'
>[];

/** 设置页分组：每个字段只属于一个 tab，避免再用 `auth.*` 前缀猜归属 */
export const SETTINGS_GROUP_FIELDS: Record<SettingsGroup, readonly ConfigField[]> = {
  school: [
    'schoolName', 'loginTitle', 'loginSubtitle', 'footerContact', 'brandColor', 'logo',
    'activityEnabled',
    'modeAssignEnabled', 'modeMemberEnabled', 'modeDefault',
  ],
  quota: [
    'defaultBudgetMax', 'defaultBudgetPeriod',
    'defaultRateLimitRpm', 'defaultRateLimitTpm',
    'defaultRateLimitImageConcurrency', 'defaultRateLimitAudioConcurrency',
  ],
  member: ['tencentSecretId', 'tencentSecretKey', 'tencentPermissionIds'],
  auth: LOGIN_FIELD_NAMES,
};

export function isConfigField(value: unknown): value is ConfigField {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(FIELDS, value);
}

export function fieldsForSettingsGroup(group: SettingsGroup): readonly ConfigField[] {
  return SETTINGS_GROUP_FIELDS[group];
}

/** 只读的构建期 / 部署参数（与旧 READONLY_ENV_KEYS 同口径） */
export const READONLY_ENV_KEYS = [
  { env: 'PORTAL_BASE_PATH', label: '门户挂载前缀', reason: '构建期生效，需重建镜像' },
  { env: 'ADMIN_UI_PUBLIC_PATH', label: '管理台公网前缀', reason: '构建期生效，需重建镜像' },
  { env: 'NEXT_PUBLIC_PROXY_BASE', label: '浏览器访问网关地址', reason: '构建期注入浏览器，需重建镜像' },
  { env: 'OCTAFUSE_ADMIN_BASE', label: '网关管理端地址', reason: '容器拓扑，需改环境变量' },
  { env: 'OCTAFUSE_PROXY_BASE', label: '网关代理端地址', reason: '容器拓扑，需改环境变量' },
  { env: 'PORTAL_DATABASE_URL', label: '门户数据库连接', reason: '基础设施，需改环境变量' },
] as const;

/**
 * 已迁移到数据库、不再读取的环境变量。
 *
 * 配置只存数据库后，老部署的 `.env` 里往往还留着这些值。保留这份清单只为启动期提示：
 * 静默失效会让运维以为改了 `.env` 就生效，实际必须去设置页维护。
 */
export const RETIRED_ENV_KEYS = [
  'AUTH_PROVIDER',
  // 成员链路改为只对接真实腾讯云接口：provider 开关与 mock 放行开关都已移除，
  // 能不能用只取决于设置页里的 CAM 凭据
  'MEMBER_ACCOUNT_PROVIDER',
  'PORTAL_ALLOW_LOCAL_MOCK',
  'MEMBER_PUBLIC_BASE_URL',
  'PORTAL_SCHOOL_NAME',
  'DEFAULT_BUDGET_MAX',
  'DEFAULT_BUDGET_PERIOD',
  'DEFAULT_RATE_LIMIT_RPM',
  'DEFAULT_RATE_LIMIT_TPM',
  'OAUTH2_AUTHORIZATION_ENDPOINT',
  'OAUTH2_TOKEN_ENDPOINT',
  'OAUTH2_USERINFO_ENDPOINT',
  'OAUTH2_CLIENT_ID',
  'OAUTH2_CLIENT_SECRET',
  'OAUTH2_SCOPES',
  'OAUTH2_TOKEN_AUTH_METHOD',
  'OAUTH2_USERINFO_TOKEN_CARRIER',
  'CAS_LOGIN_URL',
  'CAS_TICKET_VALIDATE_URL',
] as const;

export function descriptor(field: ConfigField): FieldDescriptor {
  const def = FIELDS[field];
  if (!def) throw new ConfigValueError(`未知的配置字段：${field}`);
  return def;
}

/** 空的结构化配置：所有字段 NULL = 完全回落默认值。放在无依赖模块，edge 也能安全引用。 */
export function emptyStoredValues(): { app: StoredAppConfig; login: StoredLoginConfig } {
  const app = {} as StoredAppConfig;
  for (const field of APP_FIELD_NAMES) app[field] = null;
  const login = {} as StoredLoginConfig;
  for (const field of LOGIN_FIELD_NAMES) login[field] = null;
  return { app, login };
}

export function fieldsForProbe(group: ProbeGroup): ConfigField[] {
  return CONFIG_FIELD_NAMES.filter((name) => FIELDS[name].probeGroup === group);
}

function asString(field: FieldDescriptor, raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ConfigValueError(`${field.label} 必须是文本`);
  }
  const value = raw.trim();
  if (value.length > (field.maxLength ?? 500)) {
    throw new ConfigValueError(`${field.label} 不能超过 ${field.maxLength ?? 500} 个字符`);
  }
  if (field.pattern && !field.pattern.test(value)) {
    throw new ConfigValueError(
      `${field.label} 格式不正确，应形如 ${field.patternHint ?? String(field.pattern)}`
    );
  }
  return value;
}

/** 表单以 JSON 字符串提交条件列表；解析失败按「格式不对」报错，不静默清空 */
function parseConditionJson(def: FieldDescriptor, raw: string): unknown {
  const text = raw.trim();
  if (!text) return [];
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ConfigValueError(`${def.label} 不是合法的条件列表`);
  }
}

/** 按类型化字段校验并转换输入值；所有写入必须先过这里 */
export function toConfigValue(field: ConfigField, raw: unknown): ConfigValue {
  const def = descriptor(field);
  switch (def.type) {
    case 'string':
    case 'image': {
      const value = asString(def, raw);
      // 与上传接口同口径：设置页直接贴 data URL 时也要过一遍危险特征，
      // 否则「上传会被拦、手贴能存」就是一条绕过路径（回传虽有 CSP 兜底，但不该靠它）
      if (value.startsWith('data:image/svg+xml')) {
        const parsed = parseLogoDataUrl(value);
        if (parsed && isDangerousSvg(parsed.bytes)) {
          throw new ConfigValueError(`${def.label} 含有可执行内容（脚本/事件属性），已拒绝保存`);
        }
      }
      return value;
    }
    case 'number': {
      if (raw === '' || raw === null || raw === undefined) {
        throw new ConfigValueError(`${def.label} 必须是数字`);
      }
      const value = typeof raw === 'number' ? raw : Number(String(raw).trim());
      if (!Number.isFinite(value)) {
        throw new ConfigValueError(`${def.label} 必须是数字，当前是 ${String(raw)}`);
      }
      if (def.integer && !Number.isInteger(value)) {
        throw new ConfigValueError(`${def.label} 必须是整数`);
      }
      if (def.min !== undefined) {
        if (def.exclusiveMin ? value <= def.min : value < def.min) {
          throw new ConfigValueError(
            def.exclusiveMin ? `${def.label} 必须大于 ${def.min}` : `${def.label} 不能小于 ${def.min}`
          );
        }
      }
      if (def.max !== undefined && value > def.max) {
        throw new ConfigValueError(`${def.label} 不能大于 ${def.max}`);
      }
      return value;
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return raw;
      const text = String(raw).trim().toLowerCase();
      if (text === 'true' || text === '1' || text === 'on') return true;
      if (text === 'false' || text === '0' || text === 'off') return false;
      throw new ConfigValueError(`${def.label} 只能是 true 或 false，当前是 ${String(raw)}`);
    }
    case 'enum': {
      const values = def.enumValues ?? [];
      const value = String(raw).trim();
      if (!values.includes(value)) {
        throw new ConfigValueError(
          `${def.label} 只能是 ${values.join('、')}，当前是 ${value || '空'}`
        );
      }
      return value;
    }
    case 'string[]': {
      const list = Array.isArray(raw) ? raw : toList(String(raw));
      const cleaned: string[] = [];
      for (const item of list) {
        if (typeof item !== 'string') throw new ConfigValueError(`${def.label} 只能包含文本`);
        const value = item.trim();
        // 声明了取值范围的数组字段（目前只有「登录方式」）必须逐项落在范围内：
        // 非法协议混进配置表会让运行期守卫把整站登录拦掉，不如在写库前就拒。
        if (value && def.enumValues && !def.enumValues.includes(value)) {
          throw new ConfigValueError(
            `${def.label} 只能包含 ${def.enumValues.join('、')}，当前包含 ${value}`
          );
        }
        if (value && !cleaned.includes(value)) cleaned.push(value);
      }
      return cleaned;
    }
    case 'number[]': {
      const list = Array.isArray(raw) ? raw : toList(String(raw));
      const parsed: number[] = [];
      for (const item of list) {
        if (typeof item === 'string' && !item.trim()) continue;
        const value = Number(typeof item === 'string' ? item.trim() : item);
        if (!Number.isFinite(value)) {
          throw new ConfigValueError(`${def.label} 只能包含数字，当前包含 ${String(item)}`);
        }
        if (def.integer && !Number.isInteger(value)) {
          throw new ConfigValueError(`${def.label} 只能包含整数`);
        }
        if (def.min !== undefined && value < def.min) {
          throw new ConfigValueError(`${def.label} 取值不能小于 ${def.min}`);
        }
        if (def.max !== undefined && value > def.max) {
          throw new ConfigValueError(`${def.label} 取值不能大于 ${def.max}`);
        }
        parsed.push(value);
      }
      const unique = [...new Set(parsed)].sort((a, b) => a - b);
      const missing = (def.requiredItems ?? []).filter((id) => !unique.includes(id));
      if (missing.length > 0) {
        throw new ConfigValueError(
          `${def.label} 必须包含 ${def.requiredItems?.join('、')}，当前缺少 ${missing.join('、')}`
        );
      }
      return unique;
    }
    case 'conditions': {
      const list = typeof raw === 'string' ? parseConditionJson(def, raw) : raw;
      if (!Array.isArray(list)) throw new ConfigValueError(`${def.label} 必须是条件列表`);
      const cleaned: RestrictCondition[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new ConfigValueError(`${def.label} 的每一项必须是「字段 + 取值」`);
        }
        const record = item as Record<string, unknown>;
        const name = String(record.field ?? '').trim();
        if (!RESTRICT_FIELD_NAMES.includes(name as RestrictFieldName)) {
          throw new ConfigValueError(`${def.label} 里有不支持的字段：${name || '空'}`);
        }
        const path = typeof record.path === 'string' ? record.path.trim() : '';
        const value = String(record.value ?? '').trim();
        // 半填的行按「草稿」跳过，不报错：
        //   1) 关闭登录限制时，页面上可能留着没填完的行，不该因此拦住整份保存
        //      （用户真实场景：开了开关 → 又关掉 → 保存被拒）；
        //   2) 启用状态下「条件不足」由 validateAuthSectionErrors 统一报错，口径只有一处，
        //      避免字段级与跨字段两套文案打架。
        if (!value) continue;
        if (name === 'custom' && !path) continue;
        const condition: RestrictCondition = {
          field: name as RestrictFieldName,
          path: name === 'custom' ? path : '',
          value,
        };
        // 同一字段 + 同一取值只留一条：重复条件对「且」的判断没有意义
        const seen = cleaned.some(
          (itemCondition) =>
            itemCondition.field === condition.field &&
            itemCondition.path === condition.path &&
            itemCondition.value.toLowerCase() === condition.value.toLowerCase()
        );
        if (!seen) cleaned.push(condition);
      }
      return cleaned;
    }
    default:
      throw new ConfigValueError(`${def.label} 的类型不支持`);
  }
}

/** 表单失焦提示用：只返回字段 id 与中文错误，不抛异常 */
export function validateField(field: ConfigField, raw: unknown): { field: ConfigField; message: string } | null {
  try {
    toConfigValue(field, raw);
    return null;
  } catch (error) {
    if (error instanceof ConfigValueError) return { field, message: error.message };
    throw error;
  }
}

/** 从环境变量读字段值；缺失或空白返回 undefined（由 env 基础配置提供默认值） */
export function fromEnv(field: ConfigField, env: Record<string, string | undefined>): ConfigValue | undefined {
  const key = descriptor(field).env;
  if (!key) return undefined;
  const raw = env[key];
  if (raw === undefined || !raw.trim()) return undefined;
  return toConfigValue(field, raw);
}

/** 明文列 / 数组列的序列化：DB 里数组以 JSON 文本或原生数组存储，二者都由此转换 */
export function serializeFieldValue(field: ConfigField, value: ConfigValue): string {
  const type = descriptor(field).type;
  if (type === 'string[]' || type === 'number[]' || type === 'conditions') {
    return JSON.stringify(value);
  }
  return String(value);
}

export function deserializeFieldValue(field: ConfigField, text: string): ConfigValue {
  const type = descriptor(field).type;
  if (type === 'string[]' || type === 'number[]' || type === 'conditions') {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error('配置值不是数组');
    return toConfigValue(field, parsed);
  }
  return toConfigValue(field, text);
}
