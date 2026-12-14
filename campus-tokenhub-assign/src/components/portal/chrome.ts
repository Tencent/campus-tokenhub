/**
 * 门户壳层参数（侧边栏 + 顶栏）的唯一计算入口。
 *
 * 采买侧与成员子树各自独立布局，但两侧的壳层参数必须同源：否则一个入口在
 * 某侧被漏传（例如 `memberReady`），会出现「采买侧藏了成员入口、成员侧还显示」
 * 这类只在一侧复现的差异。这里只做纯数据拼装，不读数据库、不判环境。
 */

import type { PortalMode, PortalModes } from '@/lib/portal/modes';

export type PortalChromeInput = {
  mode: PortalMode;
  modes: PortalModes;
  /** 成员账号功能是否可用（布局按 `resolveModeAvailability()` 传入） */
  memberReady: boolean;
  isAdmin: boolean;
  /** 初始化入口是否展示（`canAccessSetup()`）；成员侧没有该入口，传 false */
  showSetup: boolean;
  /** 网关管理后台公网地址；为空时不渲染外链 */
  adminBase: string | null;
  schoolName: string;
  logoUrl?: string;
  userName: string;
  userSub: string;
  /** 「修改密码」入口是否展示（账号密码登录的本地账号） */
  canChangePassword: boolean;
  /** 网关账户状态；成员侧不查网关，传 null 时徽标不渲染 */
  accountStatus: string | null;
};

export type PortalSidebarChrome = {
  adminBase: string | null;
  mode: PortalMode;
  memberReady: boolean;
  isAdmin: boolean;
  showSetup: boolean;
  showSettings: boolean;
  schoolName: string;
  logoUrl: string;
  userName: string;
  userSub: string;
  canChangePassword: boolean;
};

export type PortalTopBarChrome = {
  accountStatus: string | null;
  currentMode: PortalMode;
  modes: PortalModes;
  memberReady: boolean;
};

export type PortalChrome = {
  sidebar: PortalSidebarChrome;
  topBar: PortalTopBarChrome;
};

export function buildPortalChrome(input: PortalChromeInput): PortalChrome {
  return {
    sidebar: {
      adminBase: input.adminBase,
      mode: input.mode,
      memberReady: input.memberReady,
      isAdmin: input.isAdmin,
      showSetup: input.showSetup,
      // 设置入口只跟管理员身份走，和当前模式无关
      showSettings: input.isAdmin,
      schoolName: input.schoolName,
      logoUrl: input.logoUrl ?? '',
      userName: input.userName,
      userSub: input.userSub,
      canChangePassword: input.canChangePassword,
    },
    topBar: {
      accountStatus: input.accountStatus,
      currentMode: input.mode,
      modes: input.modes,
      memberReady: input.memberReady,
    },
  };
}
