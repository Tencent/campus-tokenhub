/**
 * 登录页错误码 → 中文文案。
 *
 * 用 Map 而非普通对象：`?error=__proto__` 之类原型链 key 不能被当成文案渲染。
 * 未知错误码一律回落到通用文案，不回显原始 query，避免构造站内钓鱼话术。
 *
 * 上游若需要给出比错误码更具体的原因，用 `signErrorDetail()` 签发一段
 * `error_detail` 放进 query：只有签名有效且未过期才展示，避免 query 被篡改成
 * 「学校账号已停用」这类站内钓鱼提示。
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

const ERROR_TEXT = new Map<string, string>([
  ['callback_unavailable', '登录回调暂不可用，请从登录页重新发起。'],
  ['tx_missing', '登录已超时，请重新登录。'],
  ['state_mismatch', '登录状态校验失败，请重新登录。'],
  ['code_missing', '登录回调缺少授权码，请重新登录。'],
  ['token_exchange_failed', '与学校认证服务通信失败，请稍后重试。'],
  ['user_info_failed', '获取师生信息失败，请稍后重试。'],
  ['login_restricted', '当前账号不在允许登录的范围内，请联系管理员开通。'],
  ['restrict_misconfigured', '登录限制配置不完整，请联系管理员。'],
  ['identity_invalid', '身份信息缺少用户标识，请联系管理员。'],
  ['ticket_missing', '统一认证回调缺少票据，请重新登录。'],
  ['ticket_invalid', '统一认证票据校验失败，请重新登录。'],
  ['token_missing', '统一认证回调缺少登录凭证，请重新登录。'],
  ['login_start_failed', '发起登录失败，请稍后重试。'],
  ['method_unavailable', '该登录方式当前不可用，请回到登录页重新选择。'],
  ['auth_unsafe', '登录认证配置无效，请在设置页修正登录方式与参数。'],
  // 引导期账号密码登录：关闭后统一提示改用学校认证，不透露账号是否存在
  ['password_invalid', '账号或密码不正确，请重试。'],
  ['password_disabled', '账号密码登录已关闭，请使用学校统一认证登录。'],
  ['password_rate_limited', '尝试过于频繁，请 15 分钟后再试。'],
  ['password_unconfigured', '尚未配置登录方式，请联系部署人员。'],
  // 改密成功后主动退回登录页：蓝色提示，不是报错
  ['password_changed', '密码已修改，请使用新密码重新登录。'],
  ['origin_mismatch', '请求来源校验失败，请从登录页重新提交。'],
  ['id_token_invalid', '身份信息校验失败，请联系管理员。'],
  ['nonce_mismatch', '登录状态校验失败，请重新登录。'],
  ['endpoint_blocked', '登录端点地址不被允许：它指向了本机或云元数据地址，请管理员在设置页修正。'],
  ['access_denied', '你取消了登录，或学校账号没有访问权限。'],
  ['login_failed', '登录失败，请重试。'],
  // 企业微信自建应用：上游 errcode / errmsg 只进服务端日志，不回显到登录页
  ['wecom_not_member', '非本企业成员，无法登录，请联系管理员。'],
  ['wecom_token_failed', '企业微信认证服务通信失败，请稍后重试。'],
  ['wecom_userinfo_failed', '获取企业微信成员信息失败，请稍后重试。'],
  ['wecom_config_missing', '企业微信登录尚未配置完成，请联系管理员。'],
  [
    'wecom_qr_unavailable',
    '扫码登录暂不可用（访问域名与 PUBLIC_BASE_URL 不一致或组件加载失败），请使用企业微信网页授权。',
  ],
]);

const GENERIC = '登录失败，请重试。';

/** 过滤控制字符，避免把不可见字符或终端转义序列塞进页面。 */
function stripControlChars(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, '');
}

/**
 * Mock 登录会把中文失败原因放在 query 里，需要保留可读性；
 * 但含邮箱 / URL / 过长内容的文本不予回显，防止被人拿去造钓鱼提示。
 */
function isSafeChineseReason(value: string): boolean {
  if (!/[\u4e00-\u9fa5]/.test(value)) return false;
  if (value.length > 40) return false;
  if (/@|https?:\/\/|\/\//.test(value)) return false;
  return true;
}

export function readableError(code: string | undefined | null): string | null {
  if (!code) return null;

  const known = ERROR_TEXT.get(code);
  if (known) return known;

  const cleaned = stripControlChars(code);
  return isSafeChineseReason(cleaned) ? cleaned : GENERIC;
}

// ------------------------------------------------------------ 签名 error_detail

const DETAIL_VERSION = 'v1';
const DEFAULT_DETAIL_TTL_MS = 10 * 60 * 1000;
const DETAIL_MAX_LENGTH = 200;

type SignedDetailPayload = {
  /** 具体原因（已过滤控制字符） */
  d: string;
  /** 过期时间（毫秒时间戳） */
  e: number;
};

function toBase64Url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

function signDetailPayload(encoded: string, secret: string): string {
  return toBase64Url(createHmac('sha256', secret).update(`${DETAIL_VERSION}.${encoded}`).digest());
}

function normalizeDetail(value: string): string | null {
  const cleaned = stripControlChars(value).trim();
  if (!cleaned) return null;
  return cleaned.slice(0, DETAIL_MAX_LENGTH);
}

/**
 * 签发登录失败原因。仅服务端调用（需要 `SESSION_SECRET`）。
 *
 * 格式：`v1.<base64url(payload)>.<base64url(hmac)>`；payload 含过期时间，
 * 不做加密——原因本身要展示给用户，签名只防篡改。
 */
export function signErrorDetail(
  detail: string,
  options: { secret: string; now?: number; ttlMs?: number }
): string {
  const text = normalizeDetail(detail);
  if (!text) throw new Error('error_detail 不能为空');

  const payload: SignedDetailPayload = {
    d: text,
    e: (options.now ?? Date.now()) + (options.ttlMs ?? DEFAULT_DETAIL_TTL_MS),
  };
  const encoded = toBase64Url(JSON.stringify(payload));
  return `${DETAIL_VERSION}.${encoded}.${signDetailPayload(encoded, options.secret)}`;
}

/**
 * 读取并校验登录失败原因。签名不符、格式畸形、已过期、缺少密钥都返回 null，
 * 由调用方回落到错误码对应的固定文案。
 */
export function readSignedErrorDetail(
  token: string | null | undefined,
  options: { secret?: string | null; now?: number }
): string | null {
  const secret = options.secret;
  if (!token || !secret) return null;

  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== DETAIL_VERSION) return null;

  const [, encoded, signature] = parts;
  if (!encoded || !signature) return null;

  const expected = signDetailPayload(encoded, secret);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length) return null;
  if (!timingSafeEqual(actualBuffer, expectedBuffer)) return null;

  let payload: SignedDetailPayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedDetailPayload;
  } catch {
    return null;
  }

  if (typeof payload.d !== 'string' || typeof payload.e !== 'number') return null;
  if (payload.e <= (options.now ?? Date.now())) return null;

  return normalizeDetail(payload.d);
}

/**
 * 登录页最终展示的文案：签名有效的 `error_detail` 优先，否则按错误码回落。
 * 两者都没有时返回 null（不渲染错误框）。
 */
export function resolveLoginErrorMessage(input: {
  error?: string | null;
  errorDetail?: string | null;
  secret?: string | null;
  now?: number;
}): string | null {
  const detail = readSignedErrorDetail(input.errorDetail, {
    secret: input.secret,
    now: input.now,
  });
  if (detail) return detail;
  return readableError(input.error);
}
