/**
 * 把「开户默认额度 + 开户默认限流」补写到**存量用户**（由设置页显式动作触发）。
 *
 * 语义（与 design 对齐）：
 * - 默认只补空缺：限额 / 限流已非空的用户跳过，不覆盖管理员调过的值；
 * - `overwrite: true` 时把 `rpm` / `tpm` **刷新**成本次的默认值（显式选择才生效）；
 *   设置页勾选「同时刷新已开户用户」后，由保存接口在配置落库之后调用，
 *   保证批量写读到的是刚保存的新默认值；
 * - 额度只改上限与周期，**不动已消费金额**（`reset_budget: false`）：
 *   否则一次「刷新」等于给所有人白送一份新额度，账就对不上了；
 * - 失败逐条吞掉并计数，不因为一个用户失败就中断整批。
 *
 * 图片 / 语音两维（`imageConcurrency` / `audioConcurrency`）的合并写入：
 * - **未配置 `maxConcurrency` 的存量用户不被自动回填**：这类用户今天的图片 / 语音并发是
 *   「不限」（网关回落规则的兜底形态），自动写入默认值等于把并发强度静默收紧。
 *   只有显式 `applyToUnlimited`（设置页二次确认，文案写明「将从不限变为 N」）才写；
 * - 已配置 `maxConcurrency` 且新维度未设 → 两维初值取 `maxConcurrency`
 *   （否则改造后图片 / 语音会从「受限」静默变成「不限」）；
 * - 已显式配置过新维度的用户不被覆盖（`0` 是有效值，照搬）；
 * - `overwrite` 只刷新 `rpm` / `tpm`，**不丢掉** `maxConcurrency` 与已设的两维。
 *
 * key 侧本期不回填（R2-7）：门户没有 key 限流读写通道，靠网关侧回落规则兜底，
 * 设置页与 `CHANGELOG.md` 显式提示手工补维。
 *
 * 开户路径本身不依赖这里：新用户由 `provisionUser` 在创建时就带上这两项，
 * 网关只在「真正建号」时写入。
 *
 * 扫描**所有用户**，不按 `external_system` 过滤：管理员点「刷新」的意图是「这个网关上的
 * 人都按新默认值走」，导入的、脚本建的、别的系统建的都算在内，漏掉一部分反而更难解释。
 */

import { readDefaultBudget, readDefaultRateLimit, type DefaultRateLimit } from '@/lib/config/quota';
import { GatewayError, getGatewayClient, type GatewayClient } from './client';
import type { GatewayListResponse, GatewayUser } from './types';

/** 单页大小上限（网关 `page_size` 上限 100）。 */
const PAGE_SIZE = 100;

/** 回填 PATCH 的并发路数：5–10 路之间取 8，够快又不把网关打满。 */
const BACKFILL_CONCURRENCY = 8;

/** 失败原因最多留这么多条，避免把响应体撑大。 */
const MAX_FAILURE_REASONS = 5;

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
   * 是否连「已有自己的额度 / 限流配置」的用户一起刷新 `rpm` / `tpm`。默认 `false`：只补空缺。
   * 打开后每一笔都会把该用户的额度与 `rpm` / `tpm` 换成当前默认值
   * （`maxConcurrency` 与已显式设过的图片 / 语音并发保持不变）。
   */
  overwrite?: boolean;
  /**
   * 是否把默认图片 / 语音并发应用到「当前为不限」的存量用户（未配置 `maxConcurrency`
   * 且两个新维度都未设）。默认 `false`：保持「不限」。
   *
   * 这是**收紧**动作（从不限变为 N），设置页 MUST 二次确认后才传 `true`。
   */
  applyToUnlimited?: boolean;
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
  /** 扫描到「图片 / 语音当前为不限」的用户数（设置页据此提示并提供显式应用动作） */
  unlimited: number;
  /** 其中因网关整单 `400`（未知维度 / 版本不匹配）被拒的条数 */
  gatewayRejected: number;
  /** 失败原因（去重、截断），供设置页区分「网关版本不匹配」与网络抖动 */
  failureReasons: string[];
};

export class DefaultQuotaMissingError extends Error {
  constructor() {
    super('未配置开户默认额度与默认限流：请先在设置页填写');
    this.name = 'DefaultQuotaMissingError';
  }
}

/** 本次要写进每个用户的两组默认值；某一组缺失表示「这次不写这一组」。 */
type DefaultsPatch = { rateLimit?: Record<string, number>; budget?: Record<string, unknown> };

/** 网关 `rate_limit` 的可写形状：只保留数值维度，别的（脏数据 / 未来维度）不往回发。 */
type RateLimitObject = Record<string, number>;

function toFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * 防御式解析网关返回的 `rate_limit`（TEXT JSON，可能是对象、字符串或 null）。
 * 解析不出对象时按「未配置」处理，绝不抛错中断整批。
 */
function parseRateLimit(raw: unknown): RateLimitObject | null {
  let source: unknown = raw;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      return null;
    }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;

  const out: RateLimitObject = {};
  for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
    const numeric = toFiniteNumber(value);
    if (numeric !== null) out[key] = numeric;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** 该用户今天的图片 / 语音并发是否为「不限」：两个新维度与 `maxConcurrency` 都没配。 */
function isUnlimited(existing: RateLimitObject | null): boolean {
  if (!existing) return true;
  return (
    existing.maxConcurrency === undefined &&
    existing.imageConcurrency === undefined &&
    existing.audioConcurrency === undefined
  );
}

/**
 * 合并出这一笔要写的 `rate_limit`；返回 `undefined` 表示「不需要写」。
 *
 * - `existing == null`：写默认 `rpm` / `tpm`（补空缺；`overwrite` 时同值）；
 * - `existing != null`：`rpm` / `tpm` 只在 `overwrite` 时刷新，否则保留管理员调过的值；
 * - 两个新维度：已显式设过 → 保留（`0` 照搬）；未设且有 `maxConcurrency` → 取 `maxConcurrency`；
 *   未设且无 `maxConcurrency` → 只有 `applyToUnlimited` 才写默认值，否则保持「不限」。
 */
function mergedRateLimit(
  existing: RateLimitObject | null,
  defaults: DefaultRateLimit,
  overwrite: boolean,
  applyToUnlimited: boolean
): RateLimitObject | undefined {
  const next: RateLimitObject = existing ? { ...existing } : {};

  if (existing === null || overwrite) {
    if (defaults.rpm != null) next.rpm = defaults.rpm;
    if (defaults.tpm != null) next.tpm = defaults.tpm;
  }

  const maxConcurrency = existing?.maxConcurrency;
  for (const [key, fallback] of [
    ['imageConcurrency', defaults.imageConcurrency],
    ['audioConcurrency', defaults.audioConcurrency],
  ] as const) {
    if (existing && existing[key] !== undefined) continue;
    if (maxConcurrency !== undefined) {
      next[key] = maxConcurrency;
      continue;
    }
    if (applyToUnlimited && fallback != null) next[key] = fallback;
  }

  if (existing === null) return Object.keys(next).length > 0 ? next : undefined;
  const changed = Object.keys(next).some((key) => next[key] !== existing[key]);
  return changed ? next : undefined;
}

/**
 * 按用户当前配置决定这一笔写什么：`overwrite` 关闭时只补空缺，绝不覆盖管理员调过的值。
 */
function defaultsPatchFor(
  user: GatewayUser,
  overwrite: boolean,
  applyToUnlimited: boolean,
  defaults: DefaultRateLimit,
  budgetMax: number,
  budgetPeriod: GatewayBudgetPeriod
): DefaultsPatch {
  const patch: DefaultsPatch = {};
  const rateLimit = mergedRateLimit(
    parseRateLimit(user.rate_limit),
    defaults,
    overwrite,
    applyToUnlimited
  );
  if (rateLimit) patch.rateLimit = rateLimit;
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

function pushFailureReason(result: ApplyUserDefaultsResult, message: string): void {
  const reason = message.slice(0, 200);
  if (result.failureReasons.includes(reason)) return;
  if (result.failureReasons.length >= MAX_FAILURE_REASONS) return;
  result.failureReasons.push(reason);
}

/** 逐页扫 `GET /api/admin/users`，回调每一行的用户（只读）。 */
async function scanUsers(
  client: GatewayClient,
  onUser: (user: GatewayUser) => void
): Promise<void> {
  // 固定首批总数，避免刷新期间新增用户导致扫描无止境。
  let pageLimit = 1;
  let scanned = 0;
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
      scanned += 1;
      onUser(user);
    }
    const total = typeof listed?.total === 'number' ? listed.total : scanned;
    if (scanned >= total) break;
  }
}

/** 只读统计：扫一遍用户，给出「N 个用户当前为不限」，供设置页展示与二次确认。 */
export async function countUnlimitedConcurrencyUsers(
  client: GatewayClient = getGatewayClient()
): Promise<{ scanned: number; unlimited: number }> {
  let scanned = 0;
  let unlimited = 0;
  await scanUsers(client, (user) => {
    scanned += 1;
    if (isUnlimited(parseRateLimit(user.rate_limit))) unlimited += 1;
  });
  return { scanned, unlimited };
}

/**
 * 「把默认并发应用到这些用户」的二次确认文案。
 *
 * 实现放在纯模块 `unlimited-confirm.ts`（设置页客户端组件也要用），这里只做转出。
 */
export { unlimitedApplyConfirmText } from './unlimited-confirm';

/**
 * 逐页扫 `GET /api/admin/users`，把默认额度与限流 PATCH 回存量用户。
 * 不按 `external_system` 过滤：导入的、脚本建的、别的系统建的用户都在这批刷新范围内。
 *
 * 以有限并发（`BACKFILL_CONCURRENCY` 路）执行，**同步等待全量完成后**才返回：
 * 五项计数只有跑完才有意义，`failed` / `gatewayRejected` 正是「门户先发、网关整单 400」
 * 的唯一暴露信号 —— 先返回再后台继续会让「网关版本不匹配」提示永不出现。
 */
export async function applyUserDefaultsToUsers(
  options: ApplyUserDefaultsOptions = {},
  client: GatewayClient = getGatewayClient()
): Promise<ApplyUserDefaultsResult> {
  const defaults = readDefaultRateLimit();
  const budget = readDefaultBudget();
  const budgetMax = Number(budget.budgetMax);
  const hasRateLimit =
    defaults.rpm != null ||
    defaults.tpm != null ||
    defaults.imageConcurrency != null ||
    defaults.audioConcurrency != null;
  if (!hasRateLimit && !Number.isFinite(budgetMax)) throw new DefaultQuotaMissingError();
  const budgetPeriod = toGatewayBudgetPeriod(budget.budgetPeriod);

  const overwrite = options.overwrite === true;
  const applyToUnlimited = options.applyToUnlimited === true;
  const result: ApplyUserDefaultsResult = {
    scanned: 0,
    updated: 0,
    overwritten: 0,
    skipped: 0,
    failed: 0,
    overwrite,
    unlimited: 0,
    gatewayRejected: 0,
    failureReasons: [],
  };

  const writeOne = async (user: GatewayUser): Promise<void> => {
    result.scanned += 1;
    if (isUnlimited(parseRateLimit(user.rate_limit))) result.unlimited += 1;

    const hadConfig = user.rate_limit != null || user.budget_max != null;
    const patch = defaultsPatchFor(
      user,
      overwrite,
      applyToUnlimited,
      defaults,
      budgetMax,
      budgetPeriod
    );
    const hasRateLimitPatch = patch.rateLimit !== undefined;
    const hasBudget = patch.budget !== undefined;
    if (!hasRateLimitPatch && !hasBudget) {
      result.skipped += 1;
      return;
    }
    try {
      await client.admin(`/api/admin/users/${encodeURIComponent(user.id)}`, {
        method: 'PATCH',
        body: {
          ...(hasRateLimitPatch ? { rate_limit: patch.rateLimit } : {}),
          ...(hasBudget ? patch.budget : {}),
          reason: overwrite ? 'portal:default_user_quota_refresh' : 'portal:default_user_quota',
        },
      });
      result.updated += 1;
      if (hadConfig && overwrite) result.overwritten += 1;
    } catch (error) {
      result.failed += 1;
      // 网关整单 400 = 不认识的维度（门户先发、网关未发）：必须能区分出来提示运维
      if (error instanceof GatewayError && error.status === 400) result.gatewayRejected += 1;
      pushFailureReason(result, error instanceof Error ? error.message : String(error));
    }
  };

  // 分页串行（网关 offset 分页），页内有限并发；整批 await 完才返回
  let pageLimit = 1;
  let scanned = 0;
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

    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < rows.length) {
        const user = rows[cursor];
        cursor += 1;
        if (user) await writeOne(user);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(BACKFILL_CONCURRENCY, rows.length) }, () => worker())
    );

    scanned += rows.length;
    const total = typeof listed?.total === 'number' ? listed.total : scanned;
    if (scanned >= total) break;
  }

  return result;
}
