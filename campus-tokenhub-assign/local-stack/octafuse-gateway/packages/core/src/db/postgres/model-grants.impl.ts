/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-10.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * Postgres：按模型每日赠送池（`user_model_daily_grants`）。
 *
 * 只在 Postgres 部署启用；MySQL / D1 的表不存在，调用方（`critical-write-paths`）
 * 会在非 PG 驱动上跳过赠送逻辑，因此这里不做多驱动抽象。
 */
import { and, eq, gt, sql } from 'drizzle-orm';
import type { PostgresDatabaseClient } from '../../storage/database-client';
import { userModelDailyGrantsTable } from '../../storage/drizzle/schema.pg';
import type { ModelDailyGrant } from '../../services/model-grant';
import { roundGatewayMoney } from '../../lib/money-precision';

export type ModelDailyGrantInsert = {
	id: string;
	userId: string;
	businessDay: string;
	modelIds: readonly string[];
	/** 金额（计费币种），必须为正 */
	granted: number;
	/** 绝对时间（业务日次日 00:00），ISO 字符串 */
	expiresAt: string;
	/** 幂等键，与门户领取的 `external_ref` 一致 */
	externalRef: string;
	reason?: string | null;
	createdAt?: string | null;
};

/** 非 Postgres 部署不支持赠送池；由管理端路由映射为 501。 */
export class ModelGrantUnsupportedError extends Error {
	readonly code = 'model_grant_unsupported';

	constructor() {
		super('Model daily grant is only supported on the Postgres driver');
		this.name = 'ModelGrantUnsupportedError';
	}
}

type GrantRow = typeof userModelDailyGrantsTable.$inferSelect;

export function toModelDailyGrant(row: GrantRow): ModelDailyGrant {
	const modelIds = Array.isArray(row.modelIds) ? row.modelIds.map(String) : [];
	return {
		id: row.id,
		businessDay: row.businessDay,
		modelIds,
		granted: roundGatewayMoney(Number(row.granted)),
		spent: roundGatewayMoney(Number(row.spent)),
		expiresAt: row.expiresAt,
		createdAt: row.createdAt,
	};
}

/**
 * 取某业务日仍有效的赠送。
 *
 * `expiresAt` 用调用方传入的**请求发起时刻**过滤，不用数据库 `NOW()`：
 * 23:59 发起、00:00 后记账的请求，仍然应该能吃到当天的赠送。
 */
export async function listActiveModelGrants(
	client: PostgresDatabaseClient,
	userId: string,
	businessDay: string,
	at: Date
): Promise<ModelDailyGrant[]> {
	const rows = await client.drizzle
		.select()
		.from(userModelDailyGrantsTable)
		.where(
			and(
				eq(userModelDailyGrantsTable.userId, userId),
				eq(userModelDailyGrantsTable.businessDay, businessDay),
				gt(userModelDailyGrantsTable.expiresAt, at.toISOString())
			)
		)
		.orderBy(userModelDailyGrantsTable.createdAt);
	return rows.map(toModelDailyGrant);
}

/** 该用户所有业务日的有效赠送（鉴权阶段还没有模型信息时统计总额用）。 */
export async function listActiveModelGrantsForUser(
	client: PostgresDatabaseClient,
	userId: string,
	at: Date
): Promise<ModelDailyGrant[]> {
	const rows = await client.drizzle
		.select()
		.from(userModelDailyGrantsTable)
		.where(
			and(
				eq(userModelDailyGrantsTable.userId, userId),
				gt(userModelDailyGrantsTable.expiresAt, at.toISOString())
			)
		)
		.orderBy(userModelDailyGrantsTable.createdAt);
	return rows.map(toModelDailyGrant);
}

/**
 * 幂等写入：同 `(user_id, external_ref)` 重放返回 `duplicate`，与钱包加额判重口径一致。
 */
export async function insertModelDailyGrant(
	client: PostgresDatabaseClient,
	input: ModelDailyGrantInsert
): Promise<{ status: 'applied' | 'duplicate'; grant: ModelDailyGrant }> {
	const createdAt = input.createdAt ?? new Date().toISOString();
	const inserted = await client.drizzle
		.insert(userModelDailyGrantsTable)
		.values({
			id: input.id,
			userId: input.userId,
			businessDay: input.businessDay,
			modelIds: [...input.modelIds],
			granted: String(roundGatewayMoney(input.granted)),
			spent: '0',
			expiresAt: input.expiresAt,
			externalRef: input.externalRef,
			reason: input.reason ?? null,
			createdAt,
		})
		.onConflictDoNothing({
			target: [userModelDailyGrantsTable.userId, userModelDailyGrantsTable.externalRef],
		})
		.returning();

	if (inserted.length > 0) {
		return { status: 'applied', grant: toModelDailyGrant(inserted[0]) };
	}

	const existing = await client.drizzle
		.select()
		.from(userModelDailyGrantsTable)
		.where(
			and(
				eq(userModelDailyGrantsTable.userId, input.userId),
				eq(userModelDailyGrantsTable.externalRef, input.externalRef)
			)
		)
		.limit(1);
	if (existing.length === 0) {
		throw new Error(`model grant insert conflicted but row is missing: ${input.externalRef}`);
	}
	return { status: 'duplicate', grant: toModelDailyGrant(existing[0]) };
}

/** 事务句柄：与 `client.drizzle.transaction(cb)` 的 cb 参数同型。 */
type PgTransactionLike = Parameters<Parameters<PostgresDatabaseClient['drizzle']['transaction']>[0]>[0];

/**
 * 条件扣减：`spent + amount <= granted` 才更新，返回是否扣成功。
 *
 * 必须由调用方在事务内执行；`false` 表示并发下已被别的请求吃掉，应回落到下一池。
 */
export async function consumeModelGrant(
	tx: PgTransactionLike,
	grantId: string,
	amount: number
): Promise<boolean> {
	const charged = roundGatewayMoney(amount);
	if (charged <= 0) return true;
	const rows = await tx
		.update(userModelDailyGrantsTable)
		.set({ spent: sql`${userModelDailyGrantsTable.spent} + ${String(charged)}` })
		.where(
			and(
				eq(userModelDailyGrantsTable.id, grantId),
				sql`${userModelDailyGrantsTable.spent} + ${String(charged)} <= ${userModelDailyGrantsTable.granted}`
			)
		)
		.returning({ id: userModelDailyGrantsTable.id });
	return rows.length > 0;
}
