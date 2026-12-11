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
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { PostgresDatabaseClient } from '../../storage/database-client';
import {
	userAuditLogsTable as pgUserAuditLogsTable,
	userModelGrantsTable,
} from '../../storage/drizzle/schema.pg';
import type { GrantKind, ModelDailyGrant } from '../../services/model-grant';
import { roundGatewayMoney } from '../../lib/money-precision';
import { buildModelGrantAuditRow } from '../model-grant-audit';
import { toUserAuditLogDrizzleInsert } from '../user-audit-drizzle-insert';

export type ModelDailyGrantInsert = {
	id: string;
	userId: string;
	/** daily = 当天有效；permanent = 不过期 */
	kind: GrantKind;
	businessDay: string;
	/** 空数组 = 不限模型 */
	modelIds: readonly string[];
	/** 金额（计费币种），必须为正 */
	granted: number;
	/** daily：业务日次日 00:00（ISO）；permanent：null */
	expiresAt: string | null;
	/** 幂等键，与门户领取的 `external_ref` 一致 */
	externalRef: string;
	reason?: string | null;
	/** 触发方（管理端会话 / 集成密钥），写进审计 `actor_id` */
	actorId?: string | null;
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

type GrantRow = typeof userModelGrantsTable.$inferSelect;

export function toModelDailyGrant(row: GrantRow): ModelDailyGrant {
	const modelIds = Array.isArray(row.modelIds) ? row.modelIds.map(String) : [];
	return {
		id: row.id,
		kind: row.kind === 'permanent' ? 'permanent' : 'daily',
		businessDay: row.businessDay,
		modelIds,
		granted: roundGatewayMoney(Number(row.granted)),
		spent: roundGatewayMoney(Number(row.spent)),
		expiresAt: row.expiresAt ?? null,
		createdAt: row.createdAt,
	};
}

/** 该用户当前有效的全部赠送（每日 + 永久），按创建时间升序。 */
export async function listActiveModelGrantsForUser(
	client: PostgresDatabaseClient,
	userId: string,
	at: Date
): Promise<ModelDailyGrant[]> {
	const rows = await client.drizzle
		.select()
		.from(userModelGrantsTable)
		.where(
			and(
				eq(userModelGrantsTable.userId, userId),
				or(
					isNull(userModelGrantsTable.expiresAt),
					gt(userModelGrantsTable.expiresAt, at.toISOString())
				)
			)
		)
		.orderBy(userModelGrantsTable.createdAt);
	return rows.map(toModelDailyGrant);
}

/**
 * 幂等写入：同 `(user_id, external_ref)` 重放返回 `duplicate`，与钱包加额判重口径一致。
 *
 * 首次写入时在同一事务里补一条 `model_grant` 审计（`dedup_key = external_ref`）：
 * 门户的「已领取 / 近一年累计」只认审计流水，赠送池不写审计会导致领完仍显示可领。
 */
export async function insertModelDailyGrant(
	client: PostgresDatabaseClient,
	input: ModelDailyGrantInsert
): Promise<{ status: 'applied' | 'duplicate'; grant: ModelDailyGrant }> {
	const createdAt = input.createdAt ?? new Date().toISOString();
	const amount = roundGatewayMoney(input.granted);

	return client.drizzle.transaction(async (tx) => {
		const inserted = await tx
			.insert(userModelGrantsTable)
			.values({
				id: input.id,
				userId: input.userId,
				kind: input.kind,
				businessDay: input.businessDay,
				modelIds: [...input.modelIds],
				granted: String(amount),
				spent: '0',
				expiresAt: input.expiresAt,
				externalRef: input.externalRef,
				reason: input.reason ?? null,
				createdAt,
			})
			.onConflictDoNothing({
				target: [userModelGrantsTable.userId, userModelGrantsTable.externalRef],
			})
			.returning();

		if (inserted.length > 0) {
			const audit = buildModelGrantAuditRow({
				grantId: input.id,
				userId: input.userId,
				kind: input.kind,
				amount,
				modelIds: input.modelIds,
				externalRef: input.externalRef,
				reason: input.reason,
				actorId: input.actorId,
			});
			// 与赠送行同事务：审计写不进去就不算发放成功，避免账实不符
			await tx.insert(pgUserAuditLogsTable).values(toUserAuditLogDrizzleInsert(audit, createdAt));
			return { status: 'applied', grant: toModelDailyGrant(inserted[0]) };
		}

		const existing = await tx
			.select()
			.from(userModelGrantsTable)
			.where(
				and(
					eq(userModelGrantsTable.userId, input.userId),
					eq(userModelGrantsTable.externalRef, input.externalRef)
				)
			)
			.limit(1);
		if (existing.length === 0) {
			throw new Error(`model grant insert conflicted but row is missing: ${input.externalRef}`);
		}
		return { status: 'duplicate', grant: toModelDailyGrant(existing[0]) };
	});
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
		.update(userModelGrantsTable)
		.set({ spent: sql`${userModelGrantsTable.spent} + ${String(charged)}` })
		.where(
			and(
				eq(userModelGrantsTable.id, grantId),
				sql`${userModelGrantsTable.spent} + ${String(charged)} <= ${userModelGrantsTable.granted}`
			)
		)
		.returning({ id: userModelGrantsTable.id });
	return rows.length > 0;
}
