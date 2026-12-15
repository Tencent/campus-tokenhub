import { cache } from 'react';
import { redirect } from 'next/navigation';
import { ApiError } from '@/lib/api/guard';
import type { SessionPayload } from '@/lib/auth/session';
import { getConfig } from '@/lib/config';
import { getUser } from '@/lib/gateway/users';
import type { PortalModes } from './modes';

// 只在当前渲染请求内复用，不将权限固化到登录令牌。
export const loadPortalUser = cache(async (id?: string | null) => {
  if (!id) return null;
  try {
    return await getUser(id);
  } catch {
    return null;
  }
});

export async function userModes(
  session: SessionPayload,
  modes: PortalModes = getConfig().modes,
  account?: ReturnType<typeof loadPortalUser>
) {
  if (!modes.memberEnabled) return modes;
  const user = await (account ?? loadPortalUser(session.octafuse_user_id));
  return user?.user_type === 'teacher' ? modes : { ...modes, memberEnabled: false };
}

export async function guardMemberPage(session: SessionPayload) {
  const modes = await userModes(session);
  if (!modes.memberEnabled) redirect(modes.assignEnabled ? '/overview' : '/unavailable');
}

export async function assertTeacher(session: SessionPayload) {
  if (!(await userModes(session)).memberEnabled) {
    throw new ApiError(403, '个人自费仅对教师开放', 'teacher_required');
  }
}
