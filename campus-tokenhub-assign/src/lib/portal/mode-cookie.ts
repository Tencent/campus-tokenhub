/**
 * `portal_mode` 偏好 Cookie：只记录「上次所在模式」，不参与鉴权。
 *
 * 读取/写入都在这里收口，保证切换接口（组 3.2）与登录落地（组 7.1）写出的属性一致。
 * 属性沿用会话 Cookie 的习惯：HttpOnly、SameSite=Lax、路径取 `PORTAL_COOKIE_PATH`
 * （线上 `/tokenhub`，与 `portal_session` 共用作用域），Secure 跟随 `COOKIE_SECURE`。
 */

import { getBaseConfig } from '@/lib/config';
import { parseMode, type PortalMode } from './modes';

export const MODE_COOKIE = 'portal_mode';

/** 偏好有效期：半年。到期后退回默认模式，不影响任何登录态。 */
export const MODE_COOKIE_MAX_AGE = 180 * 24 * 60 * 60;

export type ModeCookie = {
  name: string;
  value: PortalMode;
  options: {
    httpOnly: boolean;
    sameSite: 'lax';
    path: string;
    secure: boolean;
    maxAge: number;
  };
};

/** 只读 env 快照（`getBaseConfig`），避免在 proxy 等每请求路径上触发数据库读取。 */
export function buildModeCookie(mode: PortalMode): ModeCookie {
  const cfg = getBaseConfig();
  return {
    name: MODE_COOKIE,
    value: mode,
    options: {
      httpOnly: true,
      sameSite: 'lax',
      path: cfg.portal.cookiePath,
      secure: cfg.auth.cookieSecure,
      maxAge: MODE_COOKIE_MAX_AGE,
    },
  };
}

type CookieWriter = {
  cookies: {
    set(name: string, value: string, options: ModeCookie['options']): unknown;
  };
};

/** 写偏好 Cookie；`NextResponse` 的 `cookies` 满足这个最小接口。 */
export function setModeCookie(response: CookieWriter, mode: PortalMode): void {
  const cookie = buildModeCookie(mode);
  response.cookies.set(cookie.name, cookie.value, cookie.options);
}

/**
 * 从原始 Cookie 头里读偏好。
 *
 * 同名 Cookie 可能并存（新旧 Path 各一个）：按浏览器发送顺序逐个看，返回第一个合法值，
 * 畸形值不会让解析抛错（Cookie 是客户端可控输入）。
 */
export function readModePreference(cookieHeader: string | null): PortalMode | null {
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (name !== MODE_COOKIE) continue;

    let value = part.slice(separator + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // 保留原值，交给 parseMode 判空
    }
    const mode = parseMode(value);
    if (mode) return mode;
  }

  return null;
}
