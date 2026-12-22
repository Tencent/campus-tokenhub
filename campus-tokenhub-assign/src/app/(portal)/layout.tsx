import { headers } from 'next/headers';
import { getConfig } from '@/lib/config';
import { resolveBranding } from '@/lib/config/branding';
import { resolvePortalAdmin } from '@/lib/auth/admin';
import { requireCurrentSession } from '@/lib/auth/current';
import { canAccessSetup } from '@/lib/onboarding/access';
import { redirect } from 'next/navigation';
import { isSharedPath } from '@/lib/portal/modes';
import { loadPortalUser, userModes } from '@/lib/portal/user-modes';
import { PortalShell } from '@/components/portal/PortalShell';
import { isActivityEnabled } from '@/lib/activity/enabled';
import { displayUserName } from '@/lib/portal/display-user';
import {
  PORTAL_PATHNAME_HEADER,
  isMemberPath,
  resolveMode,
  stripBasePath,
} from '@/lib/portal/modes';
import { readModePreference } from '@/lib/portal/mode-cookie';
import { redirectIfModeDisabled } from '@/lib/portal/mode-guard';
import { resolveModeAvailability } from '@/lib/members/access';

export const dynamic = 'force-dynamic';

/**
 * 门户唯一壳层：采买页、共享页、成员页共用。
 *
 * 这里只准备「与会话相关、与路径无关」的数据；模式与导航子集由 `PortalShell`
 * 在客户端按当前路径推导。原因见 `components/portal/PortalShell.tsx` 顶部注释：
 * layout 在同一 layout 的子路由之间不会重新渲染，把路径依赖留在服务端会导致
 * 软导航后侧边栏丢失或重复。
 */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const session = await requireCurrentSession();
  const cfg = getConfig();
  const branding = resolveBranding({ sessionSchoolName: session.school_name, config: cfg });
  // 本地引导账号或数据库管理员名单命中（按 external_user_id 判定，不依赖邮箱）
  const isAdmin = await resolvePortalAdmin(session);

  // RSC layout 拿不到 pathname：proxy 把 `request.nextUrl.pathname` 注入请求头。
  // 缺头时回退空串，由 resolveMode 走「未登记路径 → assign」，页面仍可渲染。
  const headerList = await headers();
  // 注入的是带 basePath 的完整路径（/tokenhub/portal/members），先剥前缀再做归属判断
  const pathname = stripBasePath(headerList.get(PORTAL_PATHNAME_HEADER) ?? '');
  const preference = readModePreference(headerList.get('cookie'));
  const account = loadPortalUser(session.octafuse_user_id);
  const modes = await userModes(session, cfg.modes, account);
  if (!modes.assignEnabled && !modes.memberEnabled && !isSharedPath(pathname)) redirect('/unavailable');
  const mode = resolveMode({ pathname, preference, modes });

  // 已关闭模式的页面统一跳回落地模式首页；两模式都关时守卫不跳，避免自指死循环
  redirectIfModeDisabled(mode, modes);

  // 成员账号功能是否可用：两个模式都开启 + 成员侧可用时切换器才渲染
  const { memberReady } = await resolveModeAvailability(modes);

  // 成员页不查网关账户状态：网关抖动时成员页不该被拖慢或降级
  const memberPage = isMemberPath(pathname);

  // 账号密码登录的用户在网关侧有本地凭据，能自助改密；
  // 本地账号的会话 sub 固定是 `school:<用户名>`，SSO 会话是 `school_id:user_id`，
  // 两者前缀不撞车（与改密接口的判定口径一致）。引导管理员 `local:` 的凭据来自 env，不放入口。
  // 入口只给「本次就是账号密码登录」的会话：SSO 用户即使学校也开了账号密码方式，
  // 在门户里没有本地口令可改，给入口只会让人改不成。
  const canChangePassword =
    session.login_method === 'local' && session.sub.startsWith('school:');

  // 初始化入口常驻给管理员：完成后点进去看到的是完成状态
  const [showSetup, accountStatus, activityEnabled] = await Promise.all([
    canAccessSetup(session),
    // 网关不可达时只隐藏状态徽标（loadAccountStatus 内部 try/catch），不影响页面
    memberPage ? Promise.resolve(null) : account.then(user => user?.status ?? null),
    // 设置页「登录数据统计」开关，缺省关闭；关闭时连 VisitTracker 都不挂
    isActivityEnabled(),
  ]);

  return (
    <PortalShell
      modes={modes}
      preference={preference}
      memberReady={memberReady}
      isAdmin={isAdmin}
      showSetup={showSetup}
      // 侧边栏入口只关心「管理台是否配了公网地址」：没配就不显示。
      // 不能用容器内网地址（gateway-admin:8789）兜底——它是 truthy，会让入口显示出来，
      // 点进去却因为 admin-entry 拿不到公网基址而只得到一页 500 说明。
      adminBase={cfg.portal.adminPublicBaseUrl || null}
      // 优先用登录时认证方返回的真实校名；mock / OIDC 没有时回退到配置的校名
      schoolName={branding.schoolName}
      logoUrl={branding.logoUrl}
      userName={displayUserName(session) || '未命名'}
      userSub={session.sub}
      canChangePassword={canChangePassword}
      accountStatus={accountStatus}
      activityEnabled={activityEnabled}
    >
      {children}
    </PortalShell>
  );
}
