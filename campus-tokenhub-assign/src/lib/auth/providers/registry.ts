/**
 * 认证适配器注册表。
 *
 * 路由只通过 `getAuthAdapter()` 拿适配器：新增协议时在这里挂一行即可，
 * 登录页 / 发起登录 / 回调三处都不用改。
 */

import { getConfig, type AppConfig } from '@/lib/config';
import { assertAuthSafe } from '@/lib/config/auth-validate';
import { isSsoMethod, ssoMethodsOf } from '@/lib/auth/login-methods';
import { oauth2Adapter } from './oauth2';
import { casAdapter } from './cas';
import { wecomAdapter } from './wecom';
import { localAdapter } from './local';
import { AuthFlowError, type AuthAdapter } from './types';

const ADAPTERS: Record<AppConfig['auth']['provider'], AuthAdapter> = {
  oauth2: oauth2Adapter,
  cas: casAdapter,
  wecom: wecomAdapter,
  local: localAdapter,
};

/**
 * 取某个协议对应的适配器。
 *
 * 多种 SSO 协议可以同时启用，因此调用方要指明本次走哪一种：
 * - `method` 省略时取第一种已启用的 SSO（只开账号密码时给 local 适配器）；
 * - `method` 指定时必须是**已启用**的 SSO 协议，否则抛 `method_unavailable`——
 *   发起登录与回调都靠它挡住「拿一个没启用的协议去跳转 / 收尾」。
 */
export function getAuthAdapter(
  cfg: AppConfig = getConfig(),
  method?: string | null
): AuthAdapter {
  // 认证决策汇聚点守卫：默认参数与显式传入的 cfg 都必须先校验（安全红线）
  assertAuthSafe(cfg.auth, process.env.NODE_ENV ?? '');
  const enabled = ssoMethodsOf(cfg.auth.loginMethods);
  if (method) {
    if (!isSsoMethod(method) || !enabled.includes(method)) {
      throw new AuthFlowError('method_unavailable', `登录方式 ${method} 当前未启用`);
    }
    return ADAPTERS[method];
  }
  return ADAPTERS[enabled[0] ?? 'local'];
}

/**
 * 取适配器抛出的错误码。路由只需要把 `code` 拼到 `/login?error=`，
 * 不关心具体是哪个错误类（标准 OAuth2 / CAS 适配器抛出的错误都带 code）。
 */
export function authErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code ? code : null;
}
