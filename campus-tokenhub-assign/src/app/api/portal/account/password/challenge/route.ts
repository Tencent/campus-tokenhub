import { NextResponse, type NextRequest } from 'next/server';
import { requireSession } from '@/lib/api/guard';
import { startLocalAuth } from '@/lib/gateway/local-auth';
import { GatewayError } from '@/lib/gateway/client';

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await requireSession(request);
    if (!session.sub.startsWith('school:')) {
      return NextResponse.json(
        { success: false, message: '当前账号不是本地账号，无法在此修改口令' },
        { status: 400 }
      );
    }
    if (!session.sid) {
      return NextResponse.json({ success: false, message: '会话缺少改密标识，请重新登录' }, { status: 401 });
    }
    const body = (await request.json()) as { client_nonce?: unknown };
    if (typeof body.client_nonce !== 'string') {
      return NextResponse.json({ success: false, message: 'client_nonce is required' }, { status: 400 });
    }
    const data = await startLocalAuth({
      username: session.sub.slice('school:'.length),
      clientNonce: body.client_nonce,
      purpose: 'change',
      sid: session.sid,
    });
    return NextResponse.json({
      success: true,
      username: session.sub.slice('school:'.length),
      ...data,
    });
  } catch (error) {
    if (error instanceof GatewayError) {
      return NextResponse.json({ success: false, message: '改密服务暂不可用' }, { status: 502 });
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
