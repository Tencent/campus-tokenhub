/**
 * 成员账号功能的访问控制与前置条件。
 *
 * 管理员名单的唯一来源是 `portal.admins`（见 `lib/admin/roster.ts`），
 * 由 `/admins` 页面维护。判定链只有两条：`本地引导账号 → 共享名单`，
 * 名单为空时由首登认领写入（不回落 onboarding owner，也没有邮箱白名单）
 * （最后一步发生在登录签发路径上，见 `auth/admin.ts` 的 `claimFirstAdminOnLogin`）。
 *
 * 名单是单一角色——全局管理员：能审核成员、进设置，以及维护名单本身。
 * 因此本文件只暴露 **一个** 判定函数 `isMemberAdmin` 与它的断言版，不按层级拆多个同义函数。
 */

import { cache } from 'react';
import { ApiError } from '@/lib/api/guard';
import { getConfig } from '@/lib/config';
import { resolvePortalAdmin } from '@/lib/auth/admin';
import type { SessionPayload } from '@/lib/auth/session';
import type { PortalModes } from '@/lib/portal/modes';

/**
 * 是否管理员——**成员站唯一的权限判定入口**。
 *
 * 名单是单一角色（全局管理员）：能审核成员、进设置、维护名单本身。所以这里不按
 * 「审核员 / 只读管理员」这类层级拆函数——名字里带语义层级、实现却完全相同，
 * 将来引入角色分级时最容易改漏其中一个（曾经并存过 `isPortalAdmin` /
 * `canManageMemberAdmins` 两个同义函数，现已合并到这里）。
 *
 * 判定口径完全交给 `resolvePortalAdmin`：本地引导账号 → 共享名单 → 邮箱白名单，
 * 名单为空时由登录签发路径上的 `claimFirstAdminOnLogin` 完成首登认领。
 */
export async function isMemberAdmin(session: SessionPayload): Promise<boolean> {
  return resolvePortalAdmin(session);
}

/** 断言版：接口层用，非管理员一律 403（不做「部分放行」）。 */
export async function requireMemberAdmin(session: SessionPayload): Promise<void> {
  if (!(await isMemberAdmin(session))) {
    throw new ApiError(403, '成员账号审核仅对管理员开放', 'not_member_admin');
  }
}

/** 探测结论有效期：超过 24 小时的失败按「未知」处理，避免一次瞬时超时永久隐藏入口 */
const PROBE_TTL_MS = 24 * 60 * 60 * 1000;

/** 最近一次探测是否已经过期（没有时间戳时视为过期，按未知处理） */
export function isProbeStale(verifiedAt: string | null, now = Date.now()): boolean {
  if (!verifiedAt) return true;
  const timestamp = Date.parse(verifiedAt);
  if (!Number.isFinite(timestamp)) return true;
  return now - timestamp > PROBE_TTL_MS;
}

/**
 * 成员组织是否可用：CAM 凭据齐全，且最近一次探测没有失败。
 *
 * 成员链路只对接真实腾讯云 organization 接口（没有 mock provider 可切换），
 * 因此「能不能用」完全由凭据决定：没配 SecretId/SecretKey 就整体不可用，采买侧不受影响。
 *
 * 探测失败仍然放着可用，等于让老师提交后才在腾讯云那边报错——这里直接按「未配置」处理；
 * 但失败结论超过 24 小时就视为未知（只影响设置页提示，不隐藏入口）。
 */
export const isMemberAccountConfigured = cache(async (): Promise<boolean> => {
  const cfg = getConfig();
  if (!cfg.tencentCloud.secretId || !cfg.tencentCloud.secretKey) return false;

  const [{ readStoredConfig }, { fieldsForProbe }] = await Promise.all([
    import('@/lib/config/store'),
    import('@/lib/config/fields'),
  ]);
  const stored = await readStoredConfig();
  // 解不开 / 解析失败的凭据不是「探测结论」，不能套用 24 小时有效期：直接按未配置处理
  if (fieldsForProbe('tencent').some((field) => stored.brokenFields.includes(field))) {
    return false;
  }
  if (stored.verify.tencent.status !== 'failed') return true;
  return isProbeStale(stored.verify.tencent.verifiedAt);
});

/**
 * 模式可用性汇总：页面布局与切换器共用同一份判定，避免两边各算一套。
 *
 * - `memberReady`：成员模式已开启且成员账号功能可用；布局用它决定成员入口是否渲染。
 * - `switcherVisible`：两个模式都开启且成员可用；只有这时切换才有意义。
 *
 * 成员模式关闭时不再探测凭据：关闭模式下不产生额外读库，也不因缺 provider 影响采买侧。
 */
export type ModeAvailability = {
  memberReady: boolean;
  switcherVisible: boolean;
};

export async function resolveModeAvailability(modes: PortalModes): Promise<ModeAvailability> {
  const memberEnabled = modes.memberEnabled;
  const memberReady = memberEnabled ? await isMemberAccountConfigured() : false;
  return {
    memberReady,
    switcherVisible: modes.assignEnabled && memberEnabled && memberReady,
  };
}

export async function assertMemberReady(): Promise<void> {
  const cfg = getConfig();
  if (!cfg.portal.publicBaseUrl) {
    throw new ApiError(503, '门户对外地址未配置，暂时无法提交', 'not_configured');
  }
  if (!(await isMemberAccountConfigured())) {
    throw new ApiError(503, '成员账号申请暂未开放，请联系管理员', 'not_configured');
  }
}
