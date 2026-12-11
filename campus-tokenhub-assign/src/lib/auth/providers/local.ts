import { AuthFlowError, type AuthAdapter } from './types';

/**
 * 账号密码登录：不跳转外部 IdP，登录页直接用 SCRAM 表单。
 *
 * 真正的校验在 `/api/auth/password/start|finish`，这里只负责让 registry / 登录页
 * 识别出「当前协议不是 SSO」。
 */
export const localAdapter: AuthAdapter = {
  kind: 'local',
  requiresRedirect: false,
  label: '账号密码登录',
  async start() {
    return '/login';
  },
  async complete() {
    throw new AuthFlowError('local_not_supported', '账号密码登录不经过外部回调');
  },
};
