/**
 * 登录后的公共链路：先开户（可失败），再签发会话。
 *
 * 标准 OAuth2 与 CAS 都走这里，切换 provider 不影响后续逻辑。
 * 开户失败不阻断登录（design D5）：`octafuse_user_id` 留空，算力账户页引导「重试开通」。
 */

import { appPath } from '@/lib/paths';
import { signSession } from './session';
import { claimFirstAdminOnLogin, syncAdminRolesOnLogin, withAdminClaim } from './admin';
import { getConfig } from '@/lib/config';
import type { ModeConfig } from '@/lib/config/fields';
import {
  isSharedPath,
  modeForPath,
  modeHome,
  parseMode,
  resolveLandingMode,
  type PortalMode,
} from '@/lib/portal/modes';
import { readModePreference } from '@/lib/portal/mode-cookie';
import type { Identity } from './providers/types';

export type ProvisionOutcome =
  | { ok: true; octafuseUserId: string; name?: string | null }
  | { ok: false; error?: string };

/** 由网关集成层（任务 3.2 `provisionUser`）注入，避免认证层直接依赖网关实现。 */
export type Provisioner = (identity: Identity) => Promise<ProvisionOutcome>;

/**
 * 开户异常一律降级为「没开通」，不能把一个 5xx 变成登录失败。
 *
 * 失败原因必须留在服务端日志里：降级之后页面上只有一句「账号正在开通中」，
 * 没有这条日志就只能靠反复点「重试开通」猜是集成密钥、网关超时还是配置不对。
 * 错误消息来自 `GatewayClient`，只含状态码与上游文案，不含集成密钥。
 *
 * 引导期管理员（`local:<username>`）也要开户：不接 SSO、也不建本地账号的部署里，
 * 这个账号就是唯一能创建密钥、调用模型的账号；不开户会让首次登录直接落在
 * 「账号正在开通中」，每次重新登录都要手点一次「重试开通」。
 */
export async function provisionSafely(
  identity: Identity,
  provision?: Provisioner
): Promise<{ octafuseUserId: string | null; gatewayName: string | null }> {
  if (!provision) return { octafuseUserId: null, gatewayName: null };
  try {
    const outcome = await provision(identity);
    if (!outcome.ok) {
      console.warn(`[auth] 开户失败 sub=${identity.sub} reason=${outcome.error ?? 'unknown'}`);
      return { octafuseUserId: null, gatewayName: null };
    }
    return { octafuseUserId: outcome.octafuseUserId, gatewayName: outcome.name ?? null };
  } catch (error) {
    console.warn(
      `[auth] 开户异常 sub=${identity.sub} reason=${error instanceof Error ? error.message : String(error)}`
    );
    return { octafuseUserId: null, gatewayName: null };
  }
}

export async function establishSession(
  identity: Identity,
  provision?: Provisioner,
  extra?: { pwdChangeRequired?: boolean; sid?: string; loginMethod?: 'password' | 'local' }
): Promise<string> {
  const { octafuseUserId, gatewayName } = await provisionSafely(identity, provision);
  // 全新部署（名单为空）时，首个合法登录者自动成为管理员。
  // 只在这里写库：读判定（resolvePortalAdmin）保持纯读，避免越权探测产生写副作用。
  await claimFirstAdminOnLogin(identity.sub);
  // 角色命中「自动同步为管理员的角色」时补进名单（只增不删；失败不阻断登录）
  await syncAdminRolesOnLogin(identity);
  // 管理员声明在这里统一打标，管理台据此放行；非管理员不带该 claim
  return signSession(
    await withAdminClaim({
      sub: identity.sub,
      email: identity.email,
      // 网关姓名优先：管理员在管理台改过名字，门户应跟着变；SSO claim 是次优来源
      name: gatewayName || identity.name,
      schoolName: identity.schoolName,
      octafuseUserId,
      pwdChangeRequired: extra?.pwdChangeRequired,
      sid: extra?.sid,
      // 账号密码登录要打标记：入口关闭后旧会话在请求期立即失效（见 isPasswordSessionAllowed）
      ...(extra?.loginMethod ? { loginMethod: extra.loginMethod } : {}),
    })
  );
}

/**
 * 登录成功后的偏好写入决策。
 *
 * - 目标路径能直接确定模式（`/members`、`/overview`）→ 写入该模式；
 * - 共享页（`/settings`）→ 保留既有合法偏好，不覆盖；偏好已失效时才写回落值；
 * - 没有目标路径 → 按 `resolveLandingMode()` 的落地模式写入。
 */
export type LoginModePreference = { mode: PortalMode; persist: boolean };

export function resolveLoginModePreference(input: {
  next?: string | null;
  cookie?: string | null;
  modes?: ModeConfig;
}): LoginModePreference {
  const nextMode = modeForPath(input.next ?? '');
  if (nextMode) return { mode: nextMode, persist: true };

  const preference = parseMode(readModePreference(input.cookie ?? null));
  const mode = resolveLandingMode({ preference, modes: input.modes });

  // 共享页：用户已经明确选过模式时，登录只沿用，不把偏好改写成 mode_default。
  // `mode === preference` 说明偏好仍处于开启状态；偏好失效时 resolveLandingMode 已回落。
  if (isSharedPath(input.next ?? '') && preference && mode === preference) {
    return { mode, persist: false };
  }

  return { mode, persist: true };
}

/** 登录页/站点入口的默认落地首页：只在 `resolveLandingMode()` 一处决定。 */
export function loginLandingHome(input: {
  cookie?: string | null;
  modes?: ModeConfig;
}): string {
  return modeHome(
    resolveLandingMode({
      preference: readModePreference(input.cookie ?? null),
      modes: input.modes,
    })
  );
}

/**
 * 登录后跳转目标只允许站内相对路径，防开放重定向。
 * `//evil.com`、`https://evil.com`、反斜杠变形统一回落到 `fallback`。
 *
 * `fallback` 由调用方传入 `loginLandingHome()` 的结果（落地模式首页）；
 * 显式合法的 `next` 永远优先。
 */
export function sanitizeNextPath(
  raw: string | null | undefined,
  fallback = '/overview'
): string {
  if (!raw) return fallback;
  const value = raw.trim();
  if (!value.startsWith('/')) return fallback;
  if (value.startsWith('//') || value.startsWith('/\\')) return fallback;
  // 去掉换行等控制字符，避免响应头注入
  if (/[\u0000-\u001f]/.test(value)) return fallback;
  return value;
}

/**
 * 已有会话的人访问登录页时的落点。
 *
 * 与登录成功后同一套 `next` 语义，只额外挡掉两类会出问题的目标：
 * - `/login` 自身：跳回去又被「已登录」弹走，形成自环；
 * - `/api/...`：这些是给表单 / fetch 用的接口，直接把页面导航过去只会拿到 405 / 401。
 */
export function loginReuseTarget(
  raw: string | null | undefined,
  fallback: string
): string {
  const target = sanitizeNextPath(raw, fallback);
  // 只取路径部分比较：`/login?next=...`、`/login#x` 同样是登录页
  const pathname = target.split(/[?#]/, 1)[0];
  if (pathname === '/login' || pathname.startsWith('/login/')) return fallback;
  if (pathname === '/api' || pathname.startsWith('/api/')) return fallback;
  return target;
}

/**
 * 管理台深链接的净化规则（与 `sanitizeNextPath` 同一套边界，默认值不同）。
 *
 * 入参是**已解码**的站内相对路径（调用方负责 URL 解码一次，避免二次解码把
 * `%2520` 这类内容悄悄改写成空格）。只允许管理台自己域名下的路径，
 * 因此结果永远以单个 `/` 开头。
 */
export function sanitizeAdminNext(raw: string | null | undefined): string {
  if (!raw) return '/';
  const value = raw.trim();
  if (!value.startsWith('/')) return '/';
  if (value.startsWith('//') || value.startsWith('/\\')) return '/';
  if (/[\u0000-\u001f]/.test(value)) return '/';
  return value;
}

/**
 * 管理台回跳地址。
 *
 * 基址只认配置项 `ADMIN_PUBLIC_BASE_URL`：留空时返回 null 由调用方报错，
 * **不**回落到 `OCTAFUSE_ADMIN_BASE`（那是容器内网地址，浏览器打不开）。
 */
export function adminReturnUrl(raw: string | null | undefined): string | null {
  const base = getConfig().portal.adminPublicBaseUrl;
  if (!base) return null;
  let target = sanitizeAdminNext(raw);
  // 兜底：即使上游把带公网前缀的路径塞进 next（历史 URL / 旧版前端），
  // 也不能拼出 /tokenhub/admin/tokenhub/admin/... 这种被 nginx 剥两次后 404 的地址。
  const basePath = new URL(base).pathname.replace(/\/+$/, '');
  if (basePath && (target === basePath || target.startsWith(`${basePath}/`))) {
    target = target.slice(basePath.length) || '/';
  }
  return `${base.replace(/\/+$/, '')}${target}`;
}

/**
 * 管理台发起的登录目标。`dest=admin` 时 `next` 表示管理台内的深链接，
 * 不再是门户站内路径，因此单独解析，避免两类语义挤在同一个字段。
 */
export type AdminLoginTarget = { dest: 'admin'; adminNext: string };

export function readAdminLoginTarget(params: {
  dest?: string | null;
  next?: string | null;
}): AdminLoginTarget | null {
  if ((params.dest ?? '').trim() !== 'admin') return null;
  return { dest: 'admin', adminNext: sanitizeAdminNext(params.next) };
}

/**
 * 站内绝对 URL。
 *
 * 配了 `PUBLIC_BASE_URL` 就只认它；`Host` / `X-Forwarded-Host` 都能被请求方自带，
 * 用它们拼 Location 等于送一个开放重定向（实测 Host: evil.example 会 302 到站外）。
 * 未配置时（仅本地开发）退回请求自身的 Host，且不再信任 `X-Forwarded-Host`。
 */
export function portalUrl(request: Request, path: string): URL {
  const { portal } = getConfig();
  // `PUBLIC_BASE_URL` 已含部署前缀（如 `https://host/tokenhub/portal`），
  // 而 `new URL('/login', base)` 会把路径里的前缀丢掉，所以先补前缀再拼。
  const target = appPath(path);
  if (portal.publicBaseUrl) return new URL(target, portal.publicBaseUrl);

  const host = request.headers.get('host');
  if (!host) return new URL(target, request.url);
  return new URL(target, `${new URL(request.url).protocol}//${host}`);
}

/**
 * 登录回调路径。
 *
 * 门户自己的回调路由，路径固定，不开放配置：学校 IdP 那边登记的白名单必须与这里一致，
 * 让它在设置页可改只会制造「保存后登录 404 / redirect_uri 不匹配」。
 */
export const AUTH_CALLBACK_PATH = '/api/auth/callback';

/** 当前部署下的登录回调地址：路径写死，只随部署域名（`PUBLIC_BASE_URL`）变化 */
export function authCallbackUrl(request: Request): string {
  return portalUrl(request, AUTH_CALLBACK_PATH).toString();
}
