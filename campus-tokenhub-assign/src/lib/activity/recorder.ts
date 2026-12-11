/**
 * 活动记录器实例（单一门户）。
 *
 * `site` 列保留 `assign` / `member` 两值，但语义是**当前模式**而不是「两座站点」：
 * - 页面访问按路径所属模式写入（`activitySiteForPath`）；
 * - 登录事件按登录落地模式写入（调用方显式传 `site`）。
 *
 * 底层仍是一个只接受固定 `site` 的 recorder，这里按模式建两个实例并在入口分派，
 * 把「动态取值」收敛在本文件，调用方不再各自拼 `site` 字符串。
 *
 * 数据库惰性注入：本地纯前端调试可以不配 `PORTAL_DATABASE_URL`，
 * 此时 `db()` 抛错会被 recorder 内部捕获并按「未配置」静默，不影响登录。
 */

import {
  createActivityRecorder,
  normalizeVisitPath,
  type ActivityRecorder,
  type ActivitySite,
  type LoginEventInput,
} from '@campus/portal-activity';
import { getDb, isPortalDbConfigured } from '@/lib/db/portal-db';
import { modeForPath, type PortalMode } from '@/lib/portal/modes';
import { isActivityEnabled } from './enabled';

/** 路径访问的模式：成员路径归 member，其余（共享页 / 未登记路径）回退 assign。 */
export function activitySiteForPath(pathname: string): ActivitySite {
  return modeForPath(pathname) ?? 'assign';
}

/** 登录落地模式即写入维度；保留函数是为了让登录与页面访问共用同一命名口径。 */
export function activitySiteForMode(mode: PortalMode): ActivitySite {
  return mode;
}

/** 登录事件额外允许显式指定落地模式；缺省 assign 兼容旧调用。 */
export type LoginActivityInput = LoginEventInput & { site?: ActivitySite };

function createDb(): ReturnType<typeof getDb> {
  if (!isPortalDbConfigured()) throw new Error('PORTAL_DATABASE_URL 未配置');
  return getDb();
}

const sharedOptions = {
  db: createDb,
  // 设置页开关关闭时，recorder 内部直接短路，不产生任何 SQL
  isEnabled: isActivityEnabled,
};

const recorders: Record<ActivitySite, ActivityRecorder> = {
  assign: createActivityRecorder({ ...sharedOptions, site: 'assign' }),
  member: createActivityRecorder({ ...sharedOptions, site: 'member' }),
};

export const activityRecorder = {
  recordLogin(input: LoginActivityInput): Promise<void> {
    const { site, ...event } = input;
    return recorders[site ?? 'assign'].recordLogin(event);
  },

  recordPageView(sub: string, rawPath: unknown): Promise<void> {
    const path = normalizeVisitPath(rawPath);
    // 非法路径交给底层按原值处理：它同样不会写库，只是保持单点校验
    if (!path) return recorders.assign.recordPageView(sub, rawPath);
    return recorders[activitySiteForPath(path)].recordPageView(sub, path);
  },

  // 清理按表执行，不区分模式；只跑一个实例，避免同一批数据被删两次
  pruneIfDue(): Promise<void> {
    return recorders.assign.pruneIfDue();
  },
};
