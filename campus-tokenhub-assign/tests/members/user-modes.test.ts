import { describe, expect, it, vi } from 'vitest';
import { guardMemberPage, userModes } from '@/lib/portal/user-modes';
import { resolveLandingMode } from '@/lib/portal/modes';
import type { SessionPayload } from '@/lib/auth/session';

const state = vi.hoisted(() => ({
  getUser: vi.fn(),
  modes: { assignEnabled: true, memberEnabled: true, defaultMode: 'member' as const },
}));
vi.mock('@/lib/config', () => ({ getConfig: () => ({ modes: state.modes }) }));
vi.mock('@/lib/gateway/users', () => ({ getUser: state.getUser }));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(path); } }));
const session = { octafuse_user_id: 'u1' } as SessionPayload;

describe('个人自费权限', () => {
  it('同一会话改为学生后忽略历史自费偏好，直达自费页回学校配额', async () => {
    state.getUser.mockResolvedValueOnce({ user_type: 'teacher' }).mockResolvedValue({ user_type: 'student' });
    expect((await userModes(session)).memberEnabled).toBe(true);
    expect(resolveLandingMode({ modes: await userModes(session), preference: 'member' })).toBe('assign');
    await expect(guardMemberPage(session)).rejects.toThrow('/overview');
  });
  it('身份不可读时不放行，学校只开自费时没有跳转循环', async () => {
    state.getUser.mockRejectedValue(new Error('offline'));
    state.modes.assignEnabled = false;
    try {
      await expect(guardMemberPage(session)).rejects.toThrow('/unavailable');
    } finally {
      state.modes.assignEnabled = true;
    }
  });
});
