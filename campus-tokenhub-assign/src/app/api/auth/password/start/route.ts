import { NextResponse, type NextRequest } from 'next/server';
import { assertSameOrigin } from '@/lib/api/guard';
import { GatewayError } from '@/lib/gateway/client';
import { startLocalAuth } from '@/lib/gateway/local-auth';
import { startBootstrapScram } from '@/lib/auth/bootstrap-scram';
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

    const bootstrap = await startBootstrapScram({
      username,
      clientNonce: body.client_nonce,
    });
    if (bootstrap) return NextResponse.json({ success: true, ...bootstrap });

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
