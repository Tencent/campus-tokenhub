/**
 * 把「开户默认额度 + 开户默认限流」补写到**存量用户**（由设置页显式动作触发）。
 *
 * 语义（与 design 对齐）：
 * - 默认只补空缺：限额 / 限流已非空的用户跳过，不覆盖管理员调过的值；
 * - `overwrite: true` 时把两项都**刷新**成本次的默认值（显式选择才生效）；
 *   设置页勾选「同时刷新已开户用户」后，由保存接口在配置落库之后调用，
 *   保证批量写读到的是刚保存的新默认值；
 * - 额度只改上限与周期，**不动已消费金额**（`reset_budget: false`）：
 *   否则一次「刷新」等于给所有人白送一份新额度，账就对不上了；
 * - 失败逐条吞掉并计数，不因为一个用户失败就中断整批。
 *
 * 开户路径本身不依赖这里：新用户由 `provisionUser` 在创建时就带上这两项，
 * 网关只在「真正建号」时写入。
 *
 * 扫描**所有用户**，不按 `external_system` 过滤：管理员点「刷新」的意图是「这个网关上的
 * 人都按新默认值走」，导入的、脚本建的、别的系统建的都算在内，漏掉一部分反而更难解释。
 */

import { readDefaultBudget, readDefaultRateLimit, toGatewayRateLimit } from '@/lib/config/quota';
import { getGatewayClient, type GatewayClient } from './client';
import type { GatewayListResponse, GatewayUser } from './types';

/** 单页大小上限（网关 `page_size` 上限 100）。 */
const PAGE_SIZE = 100;

/** 网关 `budget_period` 的合法值；门户只暴露 daily / monthly / none，其余按月度兜底。 */
const GATEWAY_BUDGET_PERIODS = ['none', 'daily', 'weekly', 'monthly'] as const;
type GatewayBudgetPeriod = (typeof GATEWAY_BUDGET_PERIODS)[number];

function toGatewayBudgetPeriod(period: string): GatewayBudgetPeriod {
  return GATEWAY_BUDGET_PERIODS.includes(period as GatewayBudgetPeriod)
    ? (period as GatewayBudgetPeriod)
    : 'monthly';
}

export type ApplyUserDefaultsOptions = {
  /**
   * 是否连「已有自己的额度 / 限流配置」的用户一起刷新。默认 `false`：只补空缺，不覆盖。
   * 打开后每一笔都会把该用户的额度与限流换成当前默认值。
   */
  overwrite?: boolean;
};

export type ApplyUserDefaultsResult = {
  /** 扫过的用户数 */
  scanned: number;
  /** 本次写入成功的用户数（含覆盖） */
  updated: number;
  /** 其中原本就有配置、被本次覆盖的数量 */
  overwritten: number;
  /** 已有配置、按规则跳过（仅 overwrite=false 时可能非 0） */
  skipped: number;
  /** 写入失败 */
  failed: number;
  /** 本次是否处于覆盖模式 */
  overwrite: boolean;
};

export class DefaultQuotaMissingError extends Error {
  constructor() {
    super('未配置开户默认额度与默认限流：请先在设置页填写');
    this.name = 'DefaultQuotaMissingError';
  }
}

/** 本次要写进每个用户的两组默认值；某一组缺失表示「这次不写这一组」。 */
type DefaultsPatch = { rateLimit?: unknown; budget?: Record<string, unknown> };

/**
 * 按用户当前配置决定这一笔写什么：`overwrite` 关闭时只补空缺，绝不覆盖管理员调过的值。
 * 限流两维都没配 = 不写这一项，避免把用户清成「不限」。
 */
function defaultsPatchFor(
  user: GatewayUser,
  overwrite: boolean,
  rateLimit: unknown,
  budgetMax: number,
  budgetPeriod: GatewayBudgetPeriod
): DefaultsPatch {
  const patch: DefaultsPatch = {};
  if (rateLimit && (overwrite || user.rate_limit == null)) patch.rateLimit = rateLimit;
  if (overwrite || user.budget_max == null) {
    patch.budget = {
      budget_max: budgetMax,
      budget_base: budgetMax,
      budget_period: budgetPeriod,
      // 保留本周期已消费金额，只调整上限
      reset_budget: false,
    };
  }
  return patch;
}

/**
 * 逐页扫 `GET /api/admin/users`，把默认额度与限流 PATCH 回存量用户。
 * 不按 `external_system` 过滤：导入的、脚本建的、别的系统建的用户都在这批刷新范围内。
 */
export async function applyUserDefaultsToUsers(
  options: ApplyUserDefaultsOptions = {},
  client: GatewayClient = getGatewayClient()
): Promise<ApplyUserDefaultsResult> {
  const rateLimit = toGatewayRateLimit(readDefaultRateLimit());
  const budget = readDefaultBudget();
  const budgetMax = Number(budget.budgetMax);
  if (!rateLimit && !Number.isFinite(budgetMax)) throw new DefaultQuotaMissingError();
  const budgetPeriod = toGatewayBudgetPeriod(budget.budgetPeriod);

  const overwrite = options.overwrite === true;
  const result: ApplyUserDefaultsResult = {
    scanned: 0,
    updated: 0,
    overwritten: 0,
    skipped: 0,
    failed: 0,
    overwrite,
  };

  // 固定首批总数，避免刷新期间新增用户导致扫描无止境。
  let pageLimit = 1;
  for (let page = 1; page <= pageLimit; page += 1) {
    const listed = await client.admin<GatewayListResponse<GatewayUser>>('/api/admin/users', {
      query: {
        page,
        page_size: PAGE_SIZE,
      },
    });
    const rows = listed?.data ?? [];
    if (rows.length === 0) break;
    if (page === 1 && typeof listed.total === 'number' && Number.isSafeInteger(listed.total)) {
      pageLimit = Math.ceil(listed.total / rows.length);
    }

    for (const user of rows) {
      result.scanned += 1;
      const hadConfig = user.rate_limit != null || user.budget_max != null;
      const patch = defaultsPatchFor(user, overwrite, rateLimit, budgetMax, budgetPeriod);
      const hasRateLimit = patch.rateLimit !== undefined;
      const hasBudget = patch.budget !== undefined;
      if (!hasRateLimit && !hasBudget) {
        result.skipped += 1;
        continue;
      }
      try {
        await client.admin(`/api/admin/users/${encodeURIComponent(user.id)}`, {
          method: 'PATCH',
          body: {
            ...(hasRateLimit ? { rate_limit: patch.rateLimit } : {}),
            ...(hasBudget ? patch.budget : {}),
            reason: overwrite ? 'portal:default_user_quota_refresh' : 'portal:default_user_quota',
          },
        });
        result.updated += 1;
        if (hadConfig && overwrite) result.overwritten += 1;
      } catch {
        result.failed += 1;
      }
    }

    const total = typeof listed?.total === 'number' ? listed.total : result.scanned;
    if (result.scanned >= total) break;
  }

  return result;
}
