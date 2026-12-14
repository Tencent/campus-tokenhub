import { NextResponse, type NextRequest } from 'next/server';
import { requireSession } from '@/lib/api/guard';
import { changeLocalPassword, finishLocalAuth } from '@/lib/gateway/local-auth';
import { GatewayError } from '@/lib/gateway/client';
import { clearLegacyRootSessionCookie, clearSessionCookie } from '@/lib/auth/session';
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
    // 改密后强制重新登录：旧会话立即作废，Cookie 一并清掉。
    // 只重签当前会话会让人以为「改完就完事」，但其它设备已经掉线，本机却还留着旧会话，
    // 状态不一致；统一退出，用新密码重新登录一次最不容易出错。
    const cookie = clearSessionCookie();
    const response = NextResponse.json({ success: true });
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
