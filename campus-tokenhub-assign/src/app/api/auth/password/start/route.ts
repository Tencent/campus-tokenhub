import { NextResponse, type NextRequest } from 'next/server';
import { assertSameOrigin } from '@/lib/api/guard';
import { GatewayError } from '@/lib/gateway/client';
import { startLocalAuth } from '@/lib/gateway/local-auth';
import { startBootstrapScram } from '@/lib/auth/bootstrap-scram';
import { canUsePasswordLogin } from '@/lib/auth/local-admin';
import { hasPasswordMethod } from '@/lib/auth/login-methods';
import { getConfig } from '@/lib/config';
import { refreshConfigOverlay } from '@/lib/config/overlay';
import {
  PasswordRateLimitError,
  assertPasswordLoginAllowed,
  recordPasswordLoginFailure,
} from '@/lib/auth/password-rate-limit';
import { clientIp } from '@/lib/audit';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const ip = clientIp(request.headers);
  let username = '';
  try {
    assertSameOrigin(request);
    const body = (await request.json()) as Record<string, unknown>;
    for (const key of ['password', 'new_password']) {
      if (key in body) return NextResponse.json({ success: false, message: 'password is not accepted' }, { status: 400 });
    }
    username = String(body.username ?? '').trim();
    if (!username) return NextResponse.json({ success: false, message: 'username is required' }, { status: 400 });
    if (typeof body.client_nonce !== 'string') {
      return NextResponse.json({ success: false, message: 'client_nonce is required' }, { status: 400 });
    }

    assertPasswordLoginAllowed(`ip:${ip}`);
    assertPasswordLoginAllowed(`u:${username.toLowerCase()}`);

    // 登录是安全决策点：先强制重读一次配置。内存快照有 30 秒 TTL，多副本下
    // 「刚在另一个副本把账号密码方式取消勾选」的瞬间若用旧快照判定，会把已经该关的入口又放行一次。
    await refreshConfigOverlay();
    const cfg = getConfig();
    // 两类账号各看各的开关：部署管理员看「通道状态」，师生账号看登录方式是否勾选账号密码。
    const bootstrapAllowed = canUsePasswordLogin(cfg);
    const localAllowed = hasPasswordMethod(cfg.auth.loginMethods);
    if (!bootstrapAllowed && !localAllowed) {
      return NextResponse.json(
        { success: false, message: '账号密码登录已关闭' },
        { status: 403 }
      );
    }

    // 部署管理员通道关掉时不能再去试它：否则关掉之后旧口令仍能换到挑战。
    const bootstrap = bootstrapAllowed
      ? await startBootstrapScram({ username, clientNonce: body.client_nonce })
      : null;
    if (bootstrap) return NextResponse.json({ success: true, ...bootstrap });

    if (!localAllowed) {
      // 只剩部署管理员通道且账号不匹配：按「账号或口令不正确」处理，不暴露账号是否存在
      return NextResponse.json({ success: false, message: '账号或口令不正确' }, { status: 401 });
    }

    const data = await startLocalAuth({
      username,
      clientNonce: body.client_nonce,
    });
    return NextResponse.json({ success: true, ...data });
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
        { success: false, message: '账号密码登录服务暂不可用' },
        { status: 502 }
      );
    }
    console.error('[local-login] failed:', error);
    return NextResponse.json({ success: false, message: '登录失败' }, { status: 400 });
  }
}
