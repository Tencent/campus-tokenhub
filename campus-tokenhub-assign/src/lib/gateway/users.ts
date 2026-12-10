/** 用户的 get-or-create / 反查 / 详情。 */

import { getConfig } from '@/lib/config';
import { readDefaultRateLimit, toGatewayRateLimit } from '@/lib/config/quota';
import { getGatewayClient, type GatewayClient } from './client';
import type { GatewayListResponse, GatewayUser } from './types';
import type { Identity } from '@/lib/auth/providers/types';

export type ProvisionResult =
  | { ok: true; octafuseUserId: string; name: string | null }
  | { ok: false; error: string };

/** 外部 ID 归一化成邮箱本地部分：`100051:10131002` → `100051-10131002` */
function idSuffix(identity: Identity): string {
  return identity.sub.replace(/[:@\s]+/g, '-');
}

/**
 * 只有 ID 的占位邮箱（`100051-10131002@school.local`）。
 *
 * 认证方不返回邮箱时，`toIdentity()` 会派生出这个地址占位，它**不代表真实邮箱**。
 * 开户时必须当成「没有邮箱」处理，否则 `gatewayUserEmail()` 走早返回分支，
 * 姓名永远拼不进去（配置化改造把兜底从 provider 挪进 `toIdentity()` 后踩过这个坑）。
 */
function isPlaceholderEmail(identity: Identity): boolean {
  const email = (identity.email ?? '').trim().toLowerCase();
  if (!email) return true;
  return (
    email === `${idSuffix(identity)}@school.local`.toLowerCase() ||
    // 早期兜底用的是带冒号的原始 sub
    email === `${identity.sub}@school.local`.toLowerCase()
  );
}

/**
 * 可用的姓名：`toIdentity()` 会把 name 兜底成 sub，纯 ID 不能当姓名上报。
 *
 * 只做 `trim`——姓名独立成列后不再受邮箱 local part 合法性约束，
 * 内部空格（`张 亮`）与冒号（`张:亮`）都原样上报，清洗统一在网关侧做。
 */
function usableName(identity: Identity): string {
  const name = (identity.name ?? '').trim();
  if (!name || name === identity.sub) return '';
  if (/^[\d:\-_.@\s]+$/.test(name)) return '';
  return name;
}

/**
 * 开户用的邮箱。
 *
 * 姓名已独立成 `users.name`，邮箱只承担「同一 external_system 内唯一标识」的职责：
 * 认证方给了真实邮箱就原样用，否则兜底成纯 ID 的 `{sub}@school.local`。
 * 不再把姓名拼进邮箱——那样既受 local part 合法性约束，也让下游必须反解字符串。
 */
export function gatewayUserEmail(identity: Identity): string {
  const email = identity.email?.trim();
  if (email && !isPlaceholderEmail(identity)) return email;
  // 姓名不再拼进邮箱：`users.name` 已独立成列，邮箱只承担唯一标识
  return `${idSuffix(identity)}@school.local`;
}

/**
 * 按 `(external_system, external_user_id)` 幂等开户。
 *
 * 网关语义：已存在时返回 200 + 已有对象，所以不需要先查后建，也不怕并发。
 * 失败**不抛异常**（design D5），交给调用方决定「账号开通中」的展示。
 */
export async function provisionUser(
  identity: Identity,
  client: GatewayClient = getGatewayClient()
): Promise<ProvisionResult> {
  const cfg = getConfig();
  const rateLimit = toGatewayRateLimit(readDefaultRateLimit(cfg));

  try {
    const response = await client.admin<{
      success?: boolean;
      data?: { id?: string; email?: string | null; name?: string | null };
    }>('/api/admin/users', {
      method: 'POST',
      body: {
        email: gatewayUserEmail(identity),
        // 姓名独立上报；网关侧负责清洗与「已存在且为空才补写」的自愈
        name: usableName(identity) || null,
        external_system: cfg.octafuse.externalSystem,
        external_user_id: identity.sub,
        budget_max: cfg.defaults.budgetMax,
        budget_period: cfg.defaults.budgetPeriod,
        // 只在网关「真正建号」时生效；已存在用户原样返回，不会覆盖管理员后来调过的限流
        ...(identity.department ? { department_path: identity.department, department_match_only: true } : {}),
        ...(rateLimit ? { rate_limit: rateLimit } : {}),
      },
    });

    const id = response?.data?.id;
    if (!id) return { ok: false, error: '网关未返回用户 ID' };

    return { ok: true, octafuseUserId: id, name: response?.data?.name ?? null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '开户失败' };
  }
}

export async function findByExternalId(
  externalUserId: string,
  client: GatewayClient = getGatewayClient()
): Promise<GatewayUser | null> {
  const cfg = getConfig();
  const response = await client.admin<GatewayListResponse<GatewayUser>>('/api/admin/users', {
    query: {
      external_system: cfg.octafuse.externalSystem,
      external_user_id: externalUserId,
      page_size: 1,
    },
  });

  const users = response?.data ?? [];
  const exact = users.find((user) => user.external_user_id === externalUserId);
  return exact ?? users[0] ?? null;
}

export async function getUser(
  userId: string,
  client: GatewayClient = getGatewayClient()
): Promise<GatewayUser> {
  const response = await client.admin<{ data: GatewayUser }>(`/api/admin/users/${encodeURIComponent(userId)}`);
  if (!response?.data) throw new Error('网关未返回用户详情');
  return response.data;
}

/** 候选搜索的默认条数；学校几千、几万人时不拉全量，只按关键字取一小页。 */
const USER_SEARCH_PAGE_SIZE = 20;
/** 名单补姓名的并发上限：名单通常只有几个人，避免一串请求同时打到网关。 */
const USER_LOOKUP_CONCURRENCY = 4;
/** 网关单页硬上限（`users.impl.ts` 里 clamp 到 100）。 */
const USER_MAX_PAGE_SIZE = 100;

export type GatewayUserSearch = {
  users: GatewayUser[];
  /** 网关侧匹配总数，用于提示「还有更多，请补充关键字」 */
  total: number;
};

/**
 * 按 `external_user_id` 批量查用户，用于给管理员名单补姓名。
 *
 * 候选初始只取网关最近一页（`USER_SEARCH_PAGE_SIZE`），名单里的早期账号常常不在其中，
 * 展示名就只剩 `school_id:user_id`。这里对名单逐个精确查（网关 `external_user_id`
 * 精确匹配），命中后调用方可以从兜底邮箱解析出姓名。
 *
 * 名单规模是个位数，代价可控；单个查询失败按未命中处理——补姓名是锦上添花，
 * 不能因为某个账号查不到就拖垮整份名单的展示。
 */
export async function findUsersByExternalIds(
  externalUserIds: readonly string[],
  client: GatewayClient = getGatewayClient()
): Promise<GatewayUser[]> {
  const ids = [...new Set(externalUserIds.map((id) => (id ?? '').trim()).filter(Boolean))];
  if (ids.length === 0) return [];

  const found: GatewayUser[] = [];
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < ids.length) {
      const id = ids[cursor];
      cursor += 1;
      if (!id) continue;
      try {
        const user = await findByExternalId(id, client);
        if (user) found.push(user);
      } catch {
        // 网关抖动/超时：这一项不补姓名，其余照常
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(USER_LOOKUP_CONCURRENCY, ids.length) }, () => worker())
  );
  return found;
}

/**
 * 按关键字搜索网关用户，供「选人」场景使用（管理员名单候选）。
 *
 * 关键字走网关统一过滤参数 `q`（**姓名 OR 邮箱**，已转义通配符）：
 * 新开户的占位邮箱是纯 ID，只按 email 搜中文名会完全搜不到。
 * 关键字是 `school_id:user_id` 时额外按 `external_user_id` 精确查一次——
 * 邮箱用 `-` 连接，只按 `q` 搜 `100051:1012173` 会漏。
 *
 * 关键字为空时返回最近创建的一页，作为「还没输入时」的默认候选。
 * 任何失败由调用方降级：这里不吞错，调用方决定是否空列表。
 */
export async function searchGatewayUsers(
  input: { query?: string; limit?: number } = {},
  client: GatewayClient = getGatewayClient()
): Promise<GatewayUserSearch> {
  const cfg = getConfig();
  const query = input.query?.trim() ?? '';
  const limit = Math.min(Math.max(input.limit ?? USER_SEARCH_PAGE_SIZE, 1), USER_MAX_PAGE_SIZE);

  const fetchPage = (extra: { q?: string; externalUserId?: string }) =>
    client.admin<GatewayListResponse<GatewayUser>>('/api/admin/users', {
      query: {
        external_system: cfg.octafuse.externalSystem,
        ...(extra.q ? { q: extra.q } : {}),
        ...(extra.externalUserId ? { external_user_id: extra.externalUserId } : {}),
        page: 1,
        page_size: limit,
      },
    });

  const tasks = [fetchPage({ q: query || undefined })];
  if (/^[^:\s,]+:[^:\s,]+$/.test(query)) tasks.push(fetchPage({ externalUserId: query }));

  const pages = await Promise.all(tasks);
  const merged = new Map<string, GatewayUser>();
  for (const page of pages) {
    for (const user of page?.data ?? []) merged.set(user.id, user);
  }

  const users = [...merged.values()];
  // total 只表示「本次合并去重后的可见条数」：多路结果取 max 会与真实匹配规模脱节，
  // 让「还有更多，请补充关键字」的提示骗人。上界仍是 limit。
  const total = users.length;

  return { users: users.slice(0, limit), total };
}

/** 当日按模型赠送池（`GET /api/admin/users/:id/model-grants`，时间字段为 ISO 串） */
export type GatewayModelGrant = {
  id: string;
  business_day: string;
  model_ids: string[];
  granted: number;
  spent: number;
  expires_at: string;
};

/**
 * 读用户当前有效的按模型赠送池。
 *
 * 只在 Postgres 部署有数据；其它驱动网关返回空数组。
 * 读取失败由调用方降级（概览隐藏赠送区块，不影响主额度展示）。
 */
export async function listUserModelGrants(
  userId: string,
  client: GatewayClient = getGatewayClient()
): Promise<GatewayModelGrant[]> {
  const response = await client.admin<{ data?: GatewayModelGrant[] }>(
    `/api/admin/users/${encodeURIComponent(userId)}/model-grants`
  );
  return Array.isArray(response?.data) ? response.data : [];
}
