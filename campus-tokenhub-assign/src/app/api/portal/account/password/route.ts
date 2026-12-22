import { NextResponse, type NextRequest } from 'next/server';
import { requireSession } from '@/lib/api/guard';
import { changeLocalPassword, finishLocalAuth } from '@/lib/gateway/local-auth';
import { GatewayError } from '@/lib/gateway/client';
import { buildSessionCookie, clearLegacyRootSessionCookie, signSession } from '@/lib/auth/session';
import { revokeSessionsFor } from '@/lib/auth/revocation';

export async function PUT(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    if (!session.sub.startsWith('school:')) {
      return NextResponse.json({ success: false, message: '当前账号不是本地账号' }, { status: 400 });
    }
    if (!session.sid) {
      return NextResponse.json({ success: false, message: '会话缺少改密标识' }, { status: 401 });
    }
    const body = (await request.json()) as {
      state?: unknown;
      client_final?: unknown;
      proof?: unknown;
      verifier?: unknown;
    };
    if (
      typeof body.state !== 'string' ||
      typeof body.client_final !== 'string' ||
      typeof body.proof !== 'string' ||
      !body.verifier ||
      typeof body.verifier !== 'object'
    ) {
      return NextResponse.json({ success: false, message: '改密参数不完整' }, { status: 400 });
    }
    if ('password' in body || 'new_password' in body) {
      return NextResponse.json({ success: false, message: 'password is not accepted' }, { status: 400 });
    }

    const finish = await finishLocalAuth({
      state: body.state,
      clientFinal: body.client_final,
      proof: body.proof,
    });
    if (!finish.changeTicket) {
      return NextResponse.json({ success: false, message: '改密票据缺失' }, { status: 400 });
    }
    const verifier = body.verifier as {
      salt: string;
      iterations: number;
      storedKey: string;
      serverKey: string;
    };
    await changeLocalPassword({
      userId: finish.user.id,
      changeTicket: finish.changeTicket,
      sid: session.sid,
      verifier,
    });

    await revokeSessionsFor(session.sub);
    // 吊销其它设备上的旧会话，但为当前设备重签一份会话保持登录（不再要求重新登录）：
    // 新会话不再带 pwd_change_required，强制改密解除；旧 Cookie 因吊销时间点立即失效。
    const token = await signSession({
      sub: session.sub,
      email: session.email,
      name: session.name,
      ...(session.school_name ? { schoolName: session.school_name } : {}),
      octafuseUserId: session.octafuse_user_id,
      admin: session.admin,
      ...(session.login_method ? { loginMethod: session.login_method } : {}),
      sid: crypto.randomUUID(),
    });
    const cookie = buildSessionCookie(token);
    const response = NextResponse.json({ success: true, next: '/overview' });
    response.cookies.set(cookie.name, cookie.value, cookie.options);
    clearLegacyRootSessionCookie(response, cookie);
    return response;
  } catch (error) {
    if (error instanceof GatewayError) {
      return NextResponse.json(
        { success: false, message: error.status === 401 ? '旧口令不正确' : '改密服务暂不可用' },
        { status: error.status === 401 ? 401 : 502 }
      );
    }
    if (typeof error === 'object' && error !== null && 'status' in error) {
      const status = Number((error as { status?: number }).status) || 400;
      return NextResponse.json(
        { success: false, message: (error as { message?: string }).message ?? '改密失败' },
        { status }
      );
    }
    return NextResponse.json({ success: false, message: '改密失败' }, { status: 400 });
  }
}
