/**
 * 切换门户模式：写 `portal_mode` 偏好 Cookie，再 303 到目标模式首页。
 *
 * 当前模式由路径决定（见 `lib/portal/modes.ts`），本接口只改「下次从哪里落地」的偏好；
 * 失败分支一律不写 Cookie，避免出现「已经跳到成员模式但偏好仍是统一采买」的半成功状态。
 */

import { NextResponse } from 'next/server';
import { getConfig } from '@/lib/config';
import {
  ApiError,
  assertMethod,
  assertSameOrigin,
  jsonError,
  requireSession,
} from '@/lib/api/guard';
import { portalUrl } from '@/lib/auth/login';
import { isModeEnabled, modeHome, parseMode, type PortalMode } from '@/lib/portal/modes';
import { setModeCookie } from '@/lib/portal/mode-cookie';

export const dynamic = 'force-dynamic';

/**
 * 从请求里取目标模式：JSON 为主（切换器用 fetch），同时兼容原生表单提交。
 * 任何 `next` 参数都被忽略：接口固定跳目标模式首页，不为「回到原页」维护开放重定向支路。
 */
async function readRequestedMode(request: Request): Promise<PortalMode | null> {
  const contentType = request.headers.get('content-type') ?? '';

  try {
    if (contentType.includes('application/json')) {
      const body: unknown = await request.json();
      const mode = (body as { mode?: unknown } | null)?.mode;
      return typeof mode === 'string' ? parseMode(mode) : null;
    }

    const form = await request.formData();
    const mode = form.get('mode');
    return typeof mode === 'string' ? parseMode(mode) : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    assertMethod(request, ['POST']);
    // 同源校验先于读会话：跨站请求不解析 body、不读库
    assertSameOrigin(request);
    await requireSession(request);

    const mode = await readRequestedMode(request);
    if (!mode) throw new ApiError(400, '模式参数无效', 'invalid_mode');

    // 已关闭的模式不能成为偏好（页面隐藏切换器只是 UI，服务端仍要兜住直接 POST）
    if (!isModeEnabled(mode, getConfig().modes)) {
      throw new ApiError(400, '该模式当前未开启', 'mode_disabled');
    }

    const response = NextResponse.redirect(portalUrl(request, modeHome(mode)), 303);
    setModeCookie(response, mode);
    response.headers.set('cache-control', 'no-store');
    return response;
  } catch (error) {
    return jsonError(error);
  }
}
