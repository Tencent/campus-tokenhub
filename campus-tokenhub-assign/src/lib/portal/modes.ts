/**
 * 门户的两种使用模式。
 *
 * - `assign`：学校统一采买 token 资源，再按学期分给师生。
 * - `member`：师生申请成为学校腾讯云集团账号的成员账号，享集团折扣、自付费购买。
 *
 * **当前模式由路径决定**，不由 Cookie 决定：这样导航与页面永远一致，直达链接、刷新、
 * 前进后退都不会出现「侧边栏是 A 模式、正文是 B 模式」。Cookie 只记录「上次所在模式」，
 * 在站点入口与共享页（`/settings`）决定按哪套导航渲染。
 *
 * 本模块只做纯计算，不读数据库：模式开关由调用方传入 `modes` 配置对象，
 * 便于单测，也避免在 `proxy.ts` 这类每请求都跑的位置触发读库。
 *
 * ⚠️ 新增页面必须登记到 `MODE_ROUTES`，否则会被回退成 `assign`。
 */

import type { ModeConfig } from '@/lib/config/fields';

/** 模式值；与 `config/fields.ts` 的 `PortalMode` 同构（此处独立声明，避免客户端包引入配置模块）。 */
export type PortalMode = 'assign' | 'member';

/** 解析所需的模式开关；与 `AppConfig.modes` 结构相同，调用方直接传入即可。 */
export type PortalModes = ModeConfig;

const FALLBACK_MODES: PortalModes = {
  assignEnabled: true,
  memberEnabled: true,
  defaultMode: 'assign',
};

/** proxy 注入的当前站内路径头：RSC layout 读它得到 pathname。 */
export const PORTAL_PATHNAME_HEADER = 'x-portal-pathname';

/** 路径归属表：按「段」匹配，`/members` 只命中自己与 `/members/...`。 */
export const MODE_ROUTES: Readonly<Record<PortalMode, readonly string[]>> = {
  assign: [
    '/overview',
    '/models',
    '/playground',
    '/dashboard',
    '/guide',
    '/activities',
    '/setup',
  ],
  member: ['/members'],
};

/**
 * 与模式无关的共享页面：正文两个模式共用，侧边栏跟随「上次所在模式」，
 * 而不是把统一采买的管理员踢到成员自购里去。
 *
 * 必须显式登记：否则将来共享页若位于某个模式路径下，会被该模式的前缀吃掉。
 */
export const SHARED_ROUTES: readonly string[] = ['/settings', '/settings/admins'];

export type PortalModeMeta = {
  /** 完整名称，用于说明性文案 */
  label: string;
  /** 双段切换控件上的短文案 */
  short: string;
  /** 该模式的首页（切换模式与默认落地都去这里） */
  home: string;
};

export const PORTAL_MODE_META: Readonly<Record<PortalMode, PortalModeMeta>> = {
  assign: { label: '使用学校统一分配的 AI 模型额度', short: '学校配额', home: '/overview' },
  member: { label: '申请加入学校腾讯云组织，享受专属折扣，费用由个人承担', short: '个人自费', home: '/members' },
};

/**
 * 统一的路径段匹配：`/models` 命中 `/models` 与 `/models/xxx`，
 * 但不命中 `/models-archive`、`/membership` 这类同前缀路径。
 */
function matchesPathPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** 去掉 query / hash 与尾部斜杠，保证归属表与浏览器路径可比。 */
function normalizePath(pathname: string): string {
  const raw = (pathname || '/').split('?')[0].split('#')[0].trim();
  if (!raw) return '/';
  const withSlash = raw.startsWith('/') ? raw : `/${raw}`;
  const trimmed = withSlash.replace(/\/+$/, '');
  return trimmed === '' ? '/' : stripBasePath(trimmed);
}

/**
 * 去掉部署前缀（线上 `/tokenhub/portal`）。
 *
 * **服务端拿到的 pathname 带 basePath**（proxy 注入的是 `request.nextUrl.pathname`），
 * 而 `MODE_ROUTES` 登记的是站内路径（`/members`）。不剥前缀会让所有服务端模式判定
 * 退化成 `assign`——表现为外层 layout 与成员子布局同时渲染壳层（两个侧边栏/两个切换器）。
 */
export function stripBasePath(pathname: string): string {
  const base = (process.env.NEXT_PUBLIC_PORTAL_BASE_PATH ?? process.env.PORTAL_BASE_PATH ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (!base) return pathname;
  if (pathname === base) return '/';
  if (pathname.startsWith(`${base}/`)) return pathname.slice(base.length) || '/';
  return pathname;
}

/** Cookie 值 → 模式；缺失、空白、大小写不符、未知值都返回 null。 */
export function parseMode(value: string | null | undefined): PortalMode | null {
  const mode = value?.trim();
  if (mode === 'assign' || mode === 'member') return mode;
  return null;
}

export function isSharedPath(pathname: string): boolean {
  const path = normalizePath(pathname);
  return SHARED_ROUTES.some((prefix) => matchesPathPrefix(path, prefix));
}

/** 是否落在成员子树（`/members` 及其子路径）；壳层据此跳过网关账户状态查询。 */
export function isMemberPath(pathname: string): boolean {
  return MODE_ROUTES.member.some((prefix) => matchesPathPrefix(normalizePath(pathname), prefix));
}

/**
 * 路径能直接确定的模式；共享页与未登记路径返回 null，由调用方决定兜底。
 *
 * 共享页优先于模式前缀，保证「共享页永远不归某一模式」的约束不会被未来新增的路径打破。
 */
export function modeForPath(pathname: string): PortalMode | null {
  const path = normalizePath(pathname);
  if (isSharedPath(path)) return null;

  for (const mode of ['assign', 'member'] as const) {
    if (MODE_ROUTES[mode].some((prefix) => matchesPathPrefix(path, prefix))) return mode;
  }
  return null;
}

export function isModeEnabled(mode: PortalMode, modes: PortalModes): boolean {
  return mode === 'assign' ? modes.assignEnabled : modes.memberEnabled;
}

/**
 * 落地模式：`portal_mode` Cookie（且该模式已开启）→ `modeDefault` → 唯一开启的模式。
 *
 * `modeDefault` 的合法性由配置保存校验保证；这里仍按「开关优先」兜底，
 * 避免手工改库或配置迁移半途时解析出一个已关闭的模式。
 */
export function resolveLandingMode(input: {
  preference?: string | null;
  modes?: PortalModes;
}): PortalMode {
  const modes = input.modes ?? FALLBACK_MODES;
  const preferred = parseMode(input.preference);
  if (preferred && isModeEnabled(preferred, modes)) return preferred;

  if (isModeEnabled(modes.defaultMode, modes)) return modes.defaultMode;

  return modes.memberEnabled ? 'member' : 'assign';
}

/**
 * 统一模式解析：路径能确定模式时以路径为准；共享页跟随偏好；未登记路径回退 `assign`。
 */
export function resolveMode(input: {
  pathname: string;
  preference?: string | null;
  modes?: PortalModes;
}): PortalMode {
  const pathMode = modeForPath(input.pathname);
  if (pathMode) return pathMode;
  if (isSharedPath(input.pathname)) {
    return resolveLandingMode({ preference: input.preference, modes: input.modes });
  }
  return 'assign';
}

export function modeHome(mode: PortalMode): string {
  return PORTAL_MODE_META[mode].home;
}
