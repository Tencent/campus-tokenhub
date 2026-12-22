/**
 * 登录方式（多选）的唯一口径。
 *
 * 登录页可以同时露出多个入口，因此登录方式是一个**集合**：
 * - SSO 协议（oauth2 / cas / wecom）可以同时启用多种——每种各自跳转不同的认证方，
 *   登录页按协议各给一个入口，回调靠签名事务里记下的协议选适配器；
 * - 账号密码（local）可以与任意一种 SSO 协议并存，也可以单独启用。
 *
 * 这里只做纯集合运算，不读配置、不碰数据库：配置层（`config.ts` / `overlay.ts`）、
 * 校验层（`auth-validate.ts`）、路由与页面都从这里取同一套判定，避免各处各写一份。
 */

/** 全部可用登录方式；与 `fields.ts` 里 `loginMethods` 字段的取值同源 */
export const LOGIN_METHODS = ['oauth2', 'cas', 'wecom', 'local'] as const;
export type LoginMethod = (typeof LOGIN_METHODS)[number];

/** SSO 协议：需要跳转外部认证方，可以同时启用多种 */
export const SSO_METHODS = ['oauth2', 'cas', 'wecom'] as const;
export type SsoMethod = (typeof SSO_METHODS)[number];

/** 账号密码登录（网关师生账号 + 部署管理员账号，共用同一张 SCRAM 表单） */
export const PASSWORD_METHOD: LoginMethod = 'local';

export function isLoginMethod(value: unknown): value is LoginMethod {
  return typeof value === 'string' && (LOGIN_METHODS as readonly string[]).includes(value);
}

export function isSsoMethod(value: unknown): value is SsoMethod {
  return typeof value === 'string' && (SSO_METHODS as readonly string[]).includes(value);
}

/**
 * 归一化：去重、丢弃非法值、保持声明顺序。
 *
 * 非法值直接丢弃而不是抛错：库里可能残留历史值（脏数据不该让整份配置读不出来），
 * 真正的安全兜底在 `assertAuthSafe` —— 它按「归一化后是否仍非法」判定。
 */
export function normalizeLoginMethods(raw: unknown): LoginMethod[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];
  const result: LoginMethod[] = [];
  for (const item of list) {
    const value = typeof item === 'string' ? item.trim() : '';
    if (!isLoginMethod(value)) continue;
    if (!result.includes(value)) result.push(value);
  }
  return result;
}

/** 当前启用的 SSO 协议（按声明顺序，可能多种）；没有启用任何 SSO 时返回 null */
export function ssoMethodOf(methods: readonly string[] | undefined | null): SsoMethod | null {
  return ssoMethodsOf(methods)[0] ?? null;
}

/** 当前启用的**全部** SSO 协议：多协议并存时登录页按它逐个给入口 */
export function ssoMethodsOf(methods: readonly string[] | undefined | null): SsoMethod[] {
  return (methods ?? []).filter(isSsoMethod);
}

/** 是否启用了账号密码登录 */
export function hasPasswordMethod(methods: readonly string[] | undefined | null): boolean {
  return (methods ?? []).includes(PASSWORD_METHOD);
}

/**
 * 派生出的单值「主登录方式」：有 SSO 用第一种 SSO，否则按账号密码。
 *
 * 只给仍需要单值的旧调用点用（`auth.provider` 派生、日志、启动期判定）；
 * 判断「能不能用某条通道」必须用 `ssoMethodsOf` / `hasPasswordMethod`，不能看这个值。
 */
export function primaryLoginMethod(methods: readonly string[] | undefined | null): LoginMethod {
  return ssoMethodOf(methods) ?? PASSWORD_METHOD;
}

/**
 * 集合合法性：返回中文错误文案，合法返回 null。
 *
 * - 一个都不选 = 谁都登不进来，必须拦在保存之前；
 * - 多种 SSO 协议并存是**允许**的：登录页按协议各给一个入口，回调用签名事务里
 *   记下的协议选适配器，不存在「只有一份参数能生效」的问题。
 */
export function validateLoginMethods(methods: readonly string[]): string | null {
  if (methods.length === 0) return '至少要启用一种登录方式';
  return null;
}
