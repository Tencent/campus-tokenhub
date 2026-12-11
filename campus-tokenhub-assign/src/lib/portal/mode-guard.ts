/**
 * 已关闭模式的访问拦截。
 *
 * - 页面：`redirectIfModeDisabled()` 302/307 到当前落地模式的首页（`resolveLandingMode()`）。
 * - 接口：`assertModeEnabled()`（定义在 `lib/api/guard.ts`，此处转出）返回 403 `mode_disabled`。
 *
 * 两个模式都关闭时**不跳转**：配置保存校验已禁止该组合，但手工改库 / 迁移半途仍可能
 * 出现。此时任何「跳转到落地模式首页」都会指向另一个同样关闭的模式，形成死循环，
 * 所以守卫选择原地放行，由页面/接口各自的降级态兜底。
 */

import { redirect } from 'next/navigation';
import { getConfig } from '@/lib/config';
import { assertModeEnabled } from '@/lib/api/guard';
import {
  isModeEnabled,
  modeHome,
  resolveLandingMode,
  type PortalMode,
  type PortalModes,
} from './modes';

export { assertModeEnabled };

/**
 * 已关闭模式的页面回落目标；两个模式都关闭时返回 null（没有合法首页可跳）。
 *
 * 统一走 `resolveLandingMode()`：`mode_default` 与「唯一开启的模式」的优先级只在这一处，
 * 页面守卫与登录落地不会出现两套规则。
 */
export function modeFallbackHome(modes: PortalModes): string | null {
  if (!modes.assignEnabled && !modes.memberEnabled) return null;
  return modeHome(resolveLandingMode({ modes }));
}

/**
 * 目标模式已关闭时跳转到落地模式首页；已开启或两模式都关时不动。
 *
 * `modes` 默认读运行期配置；显式传入用于单测与同一请求内复用快照。
 */
export function redirectIfModeDisabled(
  targetMode: PortalMode,
  modes: PortalModes = getConfig().modes
): void {
  if (isModeEnabled(targetMode, modes)) return;

  const home = modeFallbackHome(modes);
  // 两模式都关（无合法首页）或回落目标就是自己：都不跳，避免自指重定向死循环
  if (!home || home === modeHome(targetMode)) return;

  redirect(home);
}
