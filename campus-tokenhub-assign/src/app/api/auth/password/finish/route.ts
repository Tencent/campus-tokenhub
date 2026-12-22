import { NextResponse, type NextRequest } from 'next/server';
import { assertSameOrigin } from '@/lib/api/guard';
import { GatewayError } from '@/lib/gateway/client';
import { finishLocalAuth } from '@/lib/gateway/local-auth';
import { finishBootstrapScram, isBootstrapState } from '@/lib/auth/bootstrap-scram';
import { canUsePasswordLogin } from '@/lib/auth/local-admin';
import { hasPasswordMethod } from '@/lib/auth/login-methods';
import { refreshConfigOverlay } from '@/lib/config/overlay';
import {
  PasswordRateLimitError,
  assertPasswordLoginAllowed,
  recordPasswordLoginFailure,
  resetPasswordLoginFailures,
} from '@/lib/auth/password-rate-limit';
import { clientIp } from '@/lib/audit';
import { getConfig } from '@/lib/config';
import {
  buildSessionCookie,
  clearLegacyRootSessionCookie,
  signSession,
} from '@/lib/auth/session';
import {
  establishSession,
  provisionSafely,
  resolveLoginModePreference,
  sanitizeNextPath,
} from '@/lib/auth/login';
import { provisionUser } from '@/lib/gateway/users';
import { setModeCookie } from '@/lib/portal/mode-cookie';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const ip = clientIp(request.headers);
  let username = '';
  try {
    assertSameOrigin(request);
    const body = (await request.json()) as Record<string, unknown>;
    for (const key of ['password', 'new_password']) {
      if (key in body) return NextResponse.json({ success: false, message: 'password is not accepted' }, { status: 400 });
    }
    const state = String(body.state ?? '');
    const clientFinal = String(body.client_final ?? '');
    const proof = String(body.proof ?? '');
    if (!state || !clientFinal || !proof) {
      return NextResponse.json({ success: false, message: 'state, client_final and proof are required' }, { status: 400 });
    }

    // 登录是安全决策点：先强制重读一次配置，避免拿 30 秒 TTL 的旧快照放行已关闭的入口
    await refreshConfigOverlay();
    const cfg = getConfig();
    const bootstrap = isBootstrapState(state);
    // 两类账号各看各的开关：部署管理员看「通道状态」，师生账号看登录方式是否勾选账号密码
    const allowed = bootstrap
      ? canUsePasswordLogin(cfg)
      : hasPasswordMethod(cfg.auth.loginMethods);
    if (!allowed) {
      return NextResponse.json(
        { success: false, message: '账号密码登录已关闭' },
        { status: 403 }
      );
    }

    if (bootstrap) {
      const result = await finishBootstrapScram({ state, clientFinal, proof });
      const target = sanitizeNextPath(
        typeof body.next === 'string' ? body.next : '',
        '/overview'
      );
      const sid = crypto.randomUUID();
      // 引导管理员同样开户：不接 SSO、也不建本地账号的部署里它是唯一的账号，
      // 不开户就会一登录就停在「账号正在开通中」，每次都要手点「重试开通」。
      // 开户失败仍然签发会话（null 走既有降级路径），登录不能被网关波动拦住。
      const identity = {
        sub: `local:${result.username}`,
        email: `${result.username}@local`,
        name: result.username,
      };
      const { octafuseUserId, gatewayName } = await provisionSafely(identity, provisionUser);
      const token = await signSession({
        sub: identity.sub,
        email: identity.email,
        name: gatewayName || identity.name,
        octafuseUserId,
        admin: true,
        // 必须打标记：运维把「通道状态」置 off 后，这个会话要在请求期立即失效
        loginMethod: 'password',
        sid,
      });
      const cookie = buildSessionCookie(token);
      const response = NextResponse.json({
        success: true,
        must_change_password: false,
        next: target,
      });
      response.cookies.set(cookie.name, cookie.value, cookie.options);
      clearLegacyRootSessionCookie(response, cookie);
      const mode = resolveLoginModePreference({
        next: target,
        cookie: request.headers.get('cookie'),
        modes: cfg.modes,
      });
      setModeCookie(response, mode.mode);
      return response;
    }

    const data = await finishLocalAuth({ state, clientFinal, proof });
    username = data.user.username;
    resetPasswordLoginFailures(`ip:${ip}`);
    resetPasswordLoginFailures(`u:${username.toLowerCase()}`);

    const target = sanitizeNextPath(
      typeof body.next === 'string' ? body.next : '',
      '/overview'
    );
    const sid = crypto.randomUUID();
    const token = await establishSession(
      {
        sub: `school:${data.user.username}`,
        email: data.user.email ?? `${data.user.username}@school.local`,
        name: data.user.name ?? data.user.username,
      },
      async () => ({
        ok: true,
        octafuseUserId: data.user.id,
        name: data.user.name,
      }),
      // 打标记：管理员取消勾选「账号密码」后，这个会话要在请求期立即失效
      { pwdChangeRequired: data.user.mustChangePassword, sid, loginMethod: 'local' }
    );
    const cookie = buildSessionCookie(token);
    const response = NextResponse.json({
      success: true,
      must_change_password: data.user.mustChangePassword,
      next: data.user.mustChangePassword ? '/account/password' : target,
    });
    response.cookies.set(cookie.name, cookie.value, cookie.options);
    clearLegacyRootSessionCookie(response, cookie);

    const mode = resolveLoginModePreference({
      next: target,
      cookie: request.headers.get('cookie'),
      modes: cfg.modes,
    });
    setModeCookie(response, mode.mode);
    return response;
  } catch (error) {
    if (error instanceof PasswordRateLimitError) {
      return NextResponse.json(
        { success: false, message: error.message },
        { status: 429, headers: { 'retry-after': String(error.retryAfterSeconds) } }
      );
    }
    if (error instanceof GatewayError) {
      recordPasswordLoginFailure(`ip:${ip}`);
      if (username) recordPasswordLoginFailure(`u:${username.toLowerCase()}`);
      return NextResponse.json(
        { success: false, message: '账号或口令不正确' },
        { status: error.status === 401 ? 401 : 502 }
      );
    }
    console.error('[local-login] failed:', error);
    return NextResponse.json({ success: false, message: '登录失败' }, { status: 400 });
  }
}
