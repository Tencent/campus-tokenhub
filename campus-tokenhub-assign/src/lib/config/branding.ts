/**
 * 品牌与文案解析。
 *
 * 学校能改的东西（校名、登录页文案、页脚联系窗口、主题色、Logo）统一从这里取，
 * 页面不再写死字面量。取值优先级：**运行期配置 > 登录身份带回的校名 > 默认值**。
 *
 * 为什么配置优先：设置页的「学校名称」就是管理员给这所学校定的展示名，
 * 改完必须立刻在登录页、侧边栏、管理台标题上一致生效；登录方（IdP）返回的校名
 * 只作兜底（学校还没配名字时用），否则管理员改完看起来像「没保存成功」。
 *
 * 非法值（例如主题色写成 `red`）不抛错：回落到默认值并记进 `invalidKeys`，
 * 由设置页提示「这一项填写不合法」，而不是让登录页白屏。
 */

import { getConfig, type AppConfig } from '@/lib/config';
import type { ConfigField } from './fields';
import { brandLogoUrl } from './logo-url';
import {
  DEFAULT_BRAND_COLOR,
  DEFAULT_LOGIN_TITLE,
  DEFAULT_SCHOOL_NAME,
  HEX_COLOR,
} from './branding-defaults';

export { DEFAULT_BRAND_COLOR, DEFAULT_LOGIN_TITLE, DEFAULT_SCHOOL_NAME };

export type Branding = {
  schoolName: string;
  loginTitle: string;
  loginSubtitle: string;
  footerContact: string;
  brandColor: string;
  /** 为空表示未配置 Logo，页面用内置字标 */
  logoUrl: string;
  /** 配置存在但不合法的字段，供设置页提示 */
  invalidKeys: ConfigField[];
};

export type ResolveBrandingInput = {
  /** 登录时认证方返回的校名 */
  sessionSchoolName?: string | null;
  /** 测试注入；缺省读 `getConfig()` */
  config?: AppConfig;
};

function text(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function resolveBranding(input: ResolveBrandingInput = {}): Branding {
  const config = input.config ?? getConfig();
  const portal = config.portal;
  const invalidKeys: ConfigField[] = [];

  const sessionSchoolName = text(input.sessionSchoolName);
  const configuredSchoolName = text(portal.schoolName);
  // 「学校」是未配置时的占位值（见 branding-defaults），按没配处理，才能让登录方校名兜底
  const schoolNameConfigured =
    configuredSchoolName.length > 0 && configuredSchoolName !== DEFAULT_SCHOOL_NAME;

  let brandColor = text(portal.brandColor);
  if (!brandColor) {
    brandColor = DEFAULT_BRAND_COLOR;
  } else if (!HEX_COLOR.test(brandColor)) {
    invalidKeys.push('brandColor');
    brandColor = DEFAULT_BRAND_COLOR;
  }

  const logo = text(portal.logo);
  if (logo && !logo.startsWith('data:image/')) {
    invalidKeys.push('logo');
  }

  return {
    // 配置优先：管理员改完立即生效；没配（含占位「学校」）才用登录方返回的校名
    schoolName: schoolNameConfigured
      ? configuredSchoolName
      : sessionSchoolName || DEFAULT_SCHOOL_NAME,
    loginTitle: text(portal.loginTitle) || DEFAULT_LOGIN_TITLE,
    loginSubtitle: text(portal.loginSubtitle),
    footerContact: text(portal.footerContact),
    brandColor,
    logoUrl: brandLogoUrl(logo),
    invalidKeys,
  };
}
