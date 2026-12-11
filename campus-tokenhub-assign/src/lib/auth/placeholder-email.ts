/**
 * 占位邮箱：认证方不返回真实邮箱时，统一用「外部用户 ID @ 邮箱域名」派生。
 *
 * 邮箱只承担「同一 external_system 内唯一标识」的职责，姓名走网关 `users.name`。
 * 不把姓名拼进 local part——那样既受 local part 合法性约束，也让下游必须反解字符串，
 * 改姓名还会牵动唯一索引 `(external_system, email)`。
 */

/** 未配置 `PORTAL_EMAIL_DOMAIN` 时的兜底域名 */
export const DEFAULT_PLACEHOLDER_EMAIL_DOMAIN = 'school.local';

/** 域名归一化：去空白、去前导 `@`、转小写；空值回落默认域名 */
export function normalizeEmailDomain(input?: string | null): string {
  const domain = (input ?? '').trim().replace(/^@+/, '').toLowerCase();
  return domain || DEFAULT_PLACEHOLDER_EMAIL_DOMAIN;
}

/**
 * 外部用户 ID → 邮箱 local part。
 *
 * `100051:10131002` → `100051.10131002`：冒号（aie 的 `{school_id}:{user_id}`）不是合法的
 * local part 字符，斜杠（企业微信 `CorpId/userid`）与空白同理，统一换成点。
 */
export function emailLocalPart(externalUserId: string): string {
  return (externalUserId ?? '')
    .trim()
    .replace(/[:@\s/]+/g, '.')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+|\.+$/g, '');
}

/** 派生占位邮箱：`100051:10131002` + `school.local` → `100051.10131002@school.local` */
export function placeholderEmail(externalUserId: string, domain?: string | null): string {
  return `${emailLocalPart(externalUserId)}@${normalizeEmailDomain(domain)}`;
}

/**
 * 判断某个邮箱是不是「由外部 ID 派生」的占位地址（不代表真实邮箱）。
 *
 * 新口径按当前配置的域名派生；存量还有两种形状要能在开户时认出来，
 * 否则会把占位地址当真实邮箱原样上报。
 */
export function isPlaceholderEmail(
  externalUserId: string,
  email?: string | null,
  domain?: string | null
): boolean {
  const value = (email ?? '').trim().toLowerCase();
  if (!value) return true;

  const sub = (externalUserId ?? '').trim();
  const known = new Set([
    placeholderEmail(sub, domain).toLowerCase(),
    placeholderEmail(sub, DEFAULT_PLACEHOLDER_EMAIL_DOMAIN).toLowerCase(),
    // 早期口径：冒号换短横（`100051-10131002@school.local`）
    `${sub.replace(/[:@\s/]+/g, '-')}@${DEFAULT_PLACEHOLDER_EMAIL_DOMAIN}`.toLowerCase(),
    // 更早期口径：原始 sub 直接当 local part
    `${sub}@${DEFAULT_PLACEHOLDER_EMAIL_DOMAIN}`.toLowerCase(),
  ]);
  return known.has(value);
}
