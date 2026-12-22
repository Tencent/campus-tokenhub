/**
 * 用户可见模型过滤。
 *
 * 口径来自网关 `users.visible_models`：为空（null / 空数组 / 未配置）表示**不过滤**；
 * 配置了 ID 列表时，门户的模型集市、接入指南、模型详情与调试台只展示这些模型。
 *
 * 进程级全量目录缓存（`getCatalog()`）保持共享，过滤只发生在页面/加载层，
 * 不能把某个用户的结果写回缓存，否则会串到其他用户。
 */

import { cache } from 'react';
import { loadPortalUser } from './user-modes';

/** `null` = 不过滤；非空集合 = 仅这些模型 ID 可见 */
export type VisibleModelFilter = ReadonlySet<string> | null;

function normalizeVisibleModels(raw: unknown): ReadonlySet<string> | null {
  if (!Array.isArray(raw)) return null;
  const ids = raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
  if (ids.length === 0) return null;
  return new Set(ids);
}

/**
 * 按网关用户 ID 读取可见模型过滤集合。
 *
 * 复用 `loadPortalUser()`（React `cache`，同一请求内只打一次网关）；
 * 读取失败或字段缺失时返回 `null`（不过滤，fail-open，避免网关抖动让整页空白）。
 */
export const loadVisibleModelFilter = cache(
  async (userId: string | null | undefined): Promise<VisibleModelFilter> => {
    if (!userId) return null;
    try {
      const user = await loadPortalUser(userId);
      return normalizeVisibleModels(user?.visible_models);
    } catch {
      return null;
    }
  }
);

/** 是否启用过滤（仅当用户确实配置了非空列表）。 */
export function hasVisibleModelFilter(filter: VisibleModelFilter): filter is ReadonlySet<string> {
  return filter !== null && filter.size > 0;
}

export function isModelVisible(id: string, filter: VisibleModelFilter): boolean {
  return !hasVisibleModelFilter(filter) || filter.has(id);
}

export function filterModelsByVisible<T extends { id: string }>(
  models: readonly T[],
  filter: VisibleModelFilter
): T[] {
  if (!hasVisibleModelFilter(filter)) return [...models];
  return models.filter((model) => filter.has(model.id));
}

/**
 * 给模型追加 `available` 标记：模型广场展示全量目录，但不可见模型需要打「未开通」标识。
 * 未配置过滤时所有模型均为可用。
 */
export function annotateModelsWithVisibility<T extends { id: string }>(
  models: readonly T[],
  filter: VisibleModelFilter
): Array<T & { available: boolean }> {
  return models.map((model) => ({ ...model, available: isModelVisible(model.id, filter) }));
}

/** 已开通（available）的模型排在前面，同状态内保持原有顺序。 */
export function sortModelsAvailableFirst<T extends { available: boolean }>(
  models: readonly T[]
): T[] {
  return [...models].sort((a, b) => Number(b.available) - Number(a.available));
}
