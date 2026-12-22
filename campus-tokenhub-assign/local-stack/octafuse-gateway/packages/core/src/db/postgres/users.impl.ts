/**
 * Postgres：`users`。
 */
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, like, lte, or, sql, type SQL } from 'drizzle-orm';
import type { UserRow } from '../../types';
import { parseApiKeyRateLimit } from '../../lib/api-key-rate-limit';
import { roundGatewayMoney } from '../../lib/money-precision';
import { userKeywordPattern } from '../../lib/user-name';
import type { PostgresDatabaseClient } from '../../storage/database-client';
import type { UsersRepository } from '../../storage/gateway-repository-interfaces';
import { usersTable as pgUsersTable } from '../../storage/drizzle/schema.pg';
import type { InsertUserParams, UserMaxBudgetFilter } from '../users-types';
import {
	DEFAULT_USER_LIST_ORDER,
	DEFAULT_USER_LIST_SORT,
	type UserListSortField,
	type UserListSortOrder,
} from '../users-list-sort';
import { parseMoney } from '../../storage/critical-write-paths-utils';
import { parseUserVisibleModels } from '../user-visible-models';

function userListOrderByClauses(sort: UserListSortField, order: UserListSortOrder) {
	const isAsc = order === 'asc';
	const tie = isAsc ? asc(pgUsersTable.createdAt) : desc(pgUsersTable.createdAt);
	if (sort === 'budget_reset_at') {
		const col = pgUsersTable.budgetResetAt;
		const primary = isAsc ? sql`${col} ASC NULLS LAST` : sql`${col} DESC NULLS FIRST`;
		return [primary, tie];
	}
	if (sort === 'budget_max') {
		const col = pgUsersTable.budgetMax;
		const primary = isAsc ? sql`${col} ASC NULLS LAST` : sql`${col} DESC NULLS FIRST`;
		return [primary, tie];
	}
	if (sort === 'budget_spent') {
		return [isAsc ? asc(pgUsersTable.budgetSpent) : desc(pgUsersTable.budgetSpent), tie];
	}
	if (sort === 'budget_base') {
		return [isAsc ? asc(pgUsersTable.budgetBase) : desc(pgUsersTable.budgetBase), tie];
	}
	if (sort === 'wallet_granted') {
		return [isAsc ? asc(pgUsersTable.walletGranted) : desc(pgUsersTable.walletGranted), tie];
	}
	if (sort === 'wallet_spent') {
		return [isAsc ? asc(pgUsersTable.walletSpent) : desc(pgUsersTable.walletSpent), tie];
	}
	return [isAsc ? asc(pgUsersTable.createdAt) : desc(pgUsersTable.createdAt)];
}

function mapPgUserRow(r: {
	id: string;
	email: string | null;
	name: string | null;
	budgetMax: string | null;
	budgetBase: string;
	budgetSpent: string;
	budgetPeriod: string;
	budgetResetAt: string | null;
	walletGranted: string;
	walletSpent: string;
	status: string;
	metadata: string | null;
	rateLimit: string | null;
	chargedCostFactors: string | null;
	externalSystem: string | null;
	externalUserId: string | null;
	userType: string;
	userTypeSource: string;
	visibleModels: string | null;
	createdAt: string;
	updatedAt: string;
}): UserRow {
	return {
		id: r.id,
		email: r.email ?? '',
		name: r.name ?? null,
		budget_max: r.budgetMax == null ? null : parseMoney(r.budgetMax),
		budget_base: parseMoney(r.budgetBase),
		budget_spent: parseMoney(r.budgetSpent),
		budget_period: r.budgetPeriod,
		budget_reset_at: r.budgetResetAt,
		wallet_granted: parseMoney(r.walletGranted),
		wallet_spent: parseMoney(r.walletSpent),
		status: r.status,
		metadata: r.metadata,
		rate_limit: parseApiKeyRateLimit(r.rateLimit),
		charged_cost_factors: r.chargedCostFactors ?? null,
		external_system: r.externalSystem,
		external_user_id: r.externalUserId,
		user_type: r.userType,
		user_type_source: r.userTypeSource,
		visible_models: parseUserVisibleModels(r.visibleModels),
		created_at: r.createdAt,
		updated_at: r.updatedAt,
	};
}

/**
 * 用户列表的关键字条件：**姓名 OR 邮箱**。
 *
 * 必须是 OR 而不是两个独立条件——新开户的占位邮箱是纯 ID（`100094-17908@school.local`），
 * 按姓名搜时 email 一定不命中，AND 会让"输入中文名选人"结果恒为空。
 * 关键字先 `escapeLike` 再拼 `%…%`，避免 `%` / `_` 被当成通配符。
 */
export function buildUsersKeywordWhere(keyword: string) {
	const pattern = userKeywordPattern(keyword);
	return or(like(pgUsersTable.email, pattern), like(pgUsersTable.name, pattern))!;
}

/** 用户列表的过滤输入（`list` 与条件构造共用，避免两处类型漂移）。 */
export type UsersListFilterInput = {
	/** 统一关键字：姓名 OR 邮箱模糊匹配 */
	q?: string;
	/** `q` 的同义别名（旧调用方） */
	email?: string;
	externalSystem?: string;
	externalUserId?: string;
	userType?: string;
	maxBudget?: UserMaxBudgetFilter;
	status?: string;
	/** 仅返回这些用户 ID（部门过滤在 Admin 层先解析成 ID 列表） */
	ids?: string[];
};

/**
 * 把过滤参数编译成 drizzle 条件数组。
 *
 * 独立成纯函数是为了能单测「`q` 与 `email` 同义、且姓名/邮箱是 OR」——
 * 否则 `list()` 必须连真库才能验证，改动退回 AND 也不会被测试发现。
 */
export function buildUsersListConditions(options?: UsersListFilterInput): SQL[] {
	const conditions: SQL[] = [];
	const keyword = ((options?.q || options?.email) ?? '').trim();
	if (keyword) conditions.push(buildUsersKeywordWhere(keyword));
	if (options?.externalSystem) conditions.push(eq(pgUsersTable.externalSystem, options.externalSystem));
	if (options?.userType) conditions.push(eq(pgUsersTable.userType, options.userType));
	if (options?.externalUserId) conditions.push(eq(pgUsersTable.externalUserId, options.externalUserId));
	if (options?.status) conditions.push(eq(pgUsersTable.status, options.status));
	if (options?.ids) conditions.push(inArray(pgUsersTable.id, options.ids));
	if (options?.maxBudget === 'positive') {
		conditions.push(and(isNotNull(pgUsersTable.budgetMax), gt(pgUsersTable.budgetMax, '0'))!);
	} else if (options?.maxBudget === 'zero_or_negative') {
		conditions.push(and(isNotNull(pgUsersTable.budgetMax), lte(pgUsersTable.budgetMax, '0'))!);
	} else if (options?.maxBudget === 'null') {
		conditions.push(isNull(pgUsersTable.budgetMax));
	}
	return conditions;
}

export function createPostgresUsersRepository(db: PostgresDatabaseClient): UsersRepository {
	const drizzle = db.drizzle;
	return {
		async getById(id: string): Promise<UserRow | null> {
			const rows = await drizzle.select().from(pgUsersTable).where(eq(pgUsersTable.id, id)).limit(1);
			return rows[0] ? mapPgUserRow(rows[0]) : null;
		},

		async getByExternalPair(externalSystem: string, externalUserId: string): Promise<UserRow | null> {
			const rows = await drizzle
				.select()
				.from(pgUsersTable)
				.where(and(eq(pgUsersTable.externalSystem, externalSystem), eq(pgUsersTable.externalUserId, externalUserId)))
				.limit(1);
			return rows[0] ? mapPgUserRow(rows[0]) : null;
		},

		async listByEmail(email: string): Promise<UserRow[]> {
			const rows = await drizzle
				.select()
				.from(pgUsersTable)
				.where(eq(pgUsersTable.email, email))
				.orderBy(desc(pgUsersTable.createdAt));
			return rows.map(mapPgUserRow);
		},

		async list(
			options?: UsersListFilterInput & {
				page?: number;
				pageSize?: number;
				sort?: UserListSortField;
				order?: UserListSortOrder;
			}
		): Promise<{ users: UserRow[]; total: number }> {
			const page = options?.page || 1;
			const pageSize = Math.min(options?.pageSize || 20, 100);
			const offset = (page - 1) * pageSize;
			const conditions = buildUsersListConditions(options);
			const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;
			let countQ = drizzle.select({ total: count() }).from(pgUsersTable);
			if (whereExpr) countQ = countQ.where(whereExpr) as typeof countQ;
			const total = Number((await countQ)[0]?.total ?? 0);
			const sort = options?.sort ?? DEFAULT_USER_LIST_SORT;
			const order = options?.order ?? DEFAULT_USER_LIST_ORDER;
			let listQ = drizzle.select().from(pgUsersTable);
			if (whereExpr) listQ = listQ.where(whereExpr) as typeof listQ;
			const rows = await listQ.orderBy(...userListOrderByClauses(sort, order)).limit(pageSize).offset(offset);
			return { users: rows.map(mapPgUserRow), total };
		},

		async createUser(params: InsertUserParams): Promise<void> {
			const now = new Date().toISOString();
			const budgetMax = params.budgetMax != null ? String(roundGatewayMoney(params.budgetMax)) : null;
			const budgetBase = String(params.budgetBase != null ? roundGatewayMoney(params.budgetBase) : 0);
			const budgetSpent = String(params.budgetSpent != null ? roundGatewayMoney(params.budgetSpent) : 0);
			await drizzle.insert(pgUsersTable).values({
				id: params.id,
				email: params.email,
				name: params.name ?? null,
				budgetMax,
				budgetBase,
				budgetSpent,
				budgetPeriod: params.budgetPeriod ?? 'none',
				budgetResetAt: params.budgetResetAt ?? null,
				status: params.status ?? 'active',
				metadata: params.metadata ?? null,
				chargedCostFactors: params.chargedCostFactors ?? null,
				externalSystem: params.externalSystem ?? null,
				externalUserId: params.externalUserId ?? null,
				userType: params.userType ?? 'student',
				userTypeSource: params.userTypeSource ?? 'default',
				createdAt: now,
				updatedAt: now,
			});
		},

		async updateUserPlan(
			id: string,
			budget_max: number | null,
			budget_period: string,
			budget_reset_at: string | null,
			resetBudget: boolean = true,
			metadata?: string | null,
			budget_spent_override?: number | null,
			budget_base?: number | null,
			wallet_granted?: number | null,
			wallet_spent?: number | null
		): Promise<boolean> {
			const now = new Date().toISOString();
			const baseSet: Record<string, unknown> = {
				budgetMax: budget_max != null ? String(roundGatewayMoney(budget_max)) : null,
				budgetPeriod: budget_period,
				budgetResetAt: budget_reset_at,
				updatedAt: now,
			};
			if (budget_base !== undefined) {
				baseSet.budgetBase = String(budget_base != null ? roundGatewayMoney(budget_base) : 0);
			}
			if (wallet_granted !== undefined) {
				baseSet.walletGranted = String(roundGatewayMoney(wallet_granted ?? 0));
			}
			if (wallet_spent !== undefined) {
				baseSet.walletSpent = String(roundGatewayMoney(wallet_spent ?? 0));
			}
			if (budget_spent_override !== undefined) {
				const updated = await drizzle
					.update(pgUsersTable)
					.set({
						...baseSet,
						budgetSpent: String(roundGatewayMoney(budget_spent_override ?? 0)),
						...(metadata !== undefined ? { metadata } : {}),
					})
					.where(eq(pgUsersTable.id, id))
					.returning({ id: pgUsersTable.id });
				return updated.length > 0;
			}
			if (resetBudget) {
				const updated = await drizzle
					.update(pgUsersTable)
					.set({
						...baseSet,
						budgetSpent: '0',
						...(metadata !== undefined ? { metadata } : {}),
					})
					.where(eq(pgUsersTable.id, id))
					.returning({ id: pgUsersTable.id });
				return updated.length > 0;
			}
			const updated = await drizzle
				.update(pgUsersTable)
				.set({
					...baseSet,
					...(metadata !== undefined ? { metadata } : {}),
				})
				.where(eq(pgUsersTable.id, id))
				.returning({ id: pgUsersTable.id });
			return updated.length > 0;
		},

		async updateUserStatus(id: string, status: string): Promise<boolean> {
			const now = new Date().toISOString();
			const updated = await drizzle
				.update(pgUsersTable)
				.set({ status, updatedAt: now })
				.where(eq(pgUsersTable.id, id))
				.returning({ id: pgUsersTable.id });
			return updated.length > 0;
		},

		async updateUserRateLimit(id: string, rateLimitJson: string | null): Promise<boolean> {
			const now = new Date().toISOString();
			const updated = await drizzle
				.update(pgUsersTable)
				.set({ rateLimit: rateLimitJson, updatedAt: now })
				.where(eq(pgUsersTable.id, id))
				.returning({ id: pgUsersTable.id });
			return updated.length > 0;
		},

		async setUserMetadataById(id: string, metadataJson: string | null): Promise<boolean> {
			const now = new Date().toISOString();
			const updated = await drizzle
				.update(pgUsersTable)
				.set({ metadata: metadataJson, updatedAt: now })
				.where(eq(pgUsersTable.id, id))
				.returning({ id: pgUsersTable.id });
			return updated.length > 0;
		},

		async setUserChargedCostFactorsById(id: string, chargedCostFactorsJson: string | null): Promise<boolean> {
			const now = new Date().toISOString();
			const updated = await drizzle
				.update(pgUsersTable)
				.set({ chargedCostFactors: chargedCostFactorsJson, updatedAt: now })
				.where(eq(pgUsersTable.id, id))
				.returning({ id: pgUsersTable.id });
			return updated.length > 0;
		},

		async setUserVisibleModelsById(id: string, visibleModelsJson: string | null): Promise<boolean> {
			const now = new Date().toISOString();
			const updated = await drizzle
				.update(pgUsersTable)
				.set({ visibleModels: visibleModelsJson, updatedAt: now })
				.where(eq(pgUsersTable.id, id))
				.returning({ id: pgUsersTable.id });
			return updated.length > 0;
		},

		async setUserType(id: string, userType: 'student' | 'teacher' | null, source: 'default' | 'manual' | 'login' | 'import'): Promise<void> {
			const allowed = source === 'import' ? ['default', 'import'] : ['default', 'import', 'login'];
			await drizzle.update(pgUsersTable)
				.set({ userType: userType ?? undefined, userTypeSource: source, updatedAt: new Date().toISOString() })
				.where(and(eq(pgUsersTable.id, id), source === 'manual' || source === 'default'
					? undefined : inArray(pgUsersTable.userTypeSource, allowed)));
		},

		async setUserNameById(id: string, name: string | null): Promise<boolean> {
			const now = new Date().toISOString();
			const updated = await drizzle
				.update(pgUsersTable)
				.set({ name, updatedAt: now })
				.where(eq(pgUsersTable.id, id))
				.returning({ id: pgUsersTable.id });
			return updated.length > 0;
		},

		async setUserEmailById(id: string, email: string): Promise<boolean> {
			const now = new Date().toISOString();
			const updated = await drizzle
				.update(pgUsersTable)
				.set({ email, updatedAt: now })
				.where(eq(pgUsersTable.id, id))
				.returning({ id: pgUsersTable.id });
			return updated.length > 0;
		},

		async setUserExternalIdentityById(
			id: string,
			externalSystem: string | null,
			externalUserId: string | null
		): Promise<boolean> {
			const now = new Date().toISOString();
			const updated = await drizzle
				.update(pgUsersTable)
				.set({ externalSystem, externalUserId, updatedAt: now })
				.where(eq(pgUsersTable.id, id))
				.returning({ id: pgUsersTable.id });
			return updated.length > 0;
		},

		async deleteUserHard(id: string): Promise<boolean> {
			const r = await drizzle.delete(pgUsersTable).where(eq(pgUsersTable.id, id)).returning({ id: pgUsersTable.id });
			return r.length > 0;
		},

		async getUsersCount() {
			const row = await drizzle
				.select({
					total: count(),
					active: sql<number>`SUM(CASE WHEN ${pgUsersTable.status} = 'active' THEN 1 ELSE 0 END)`,
				})
				.from(pgUsersTable);
			return {
				total: Number(row[0]?.total ?? 0),
				active: Number(row[0]?.active ?? 0),
			};
		},
	};
}
