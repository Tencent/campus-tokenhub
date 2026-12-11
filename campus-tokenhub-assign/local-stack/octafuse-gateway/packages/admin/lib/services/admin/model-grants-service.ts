/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-10.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 管理端：按模型每日赠送池的发放与查询。
 *
 * 由门户「算力加油包」在用户点击领取时调用：
 * - 业务日与过期时间由网关按 `system_config.BUSINESS_TIMEZONE` 计算，门户不传时间；
 * - `external_ref` 是幂等键，同一天重复提交只落一条；
 * - 非 Postgres 部署直接抛 `ModelGrantUnsupportedError`（路由映射 501）。
 */
import {
	addDaysToBusinessDateKey,
	businessDateKeyOf,
	businessDateKeyStartUtc,
	getBusinessTimezone,
	insertModelDailyGrant,
	listActiveModelGrantsForUser,
	roundGatewayMoney,
	type GatewayRepositories,
	type ModelDailyGrant,
} from '@octafuse/core';

export type ModelDailyGrantRequest = {
	amount?: unknown;
	/** `daily`（当天有效）或 `permanent`（不过期）；缺省 daily */
	kind?: unknown;
	/** 适用模型；缺省 / 空数组 = 不限模型 */
	model_ids?: unknown;
	external_ref?: unknown;
	reason?: unknown;
};

export class ModelGrantValidationError extends Error {
	readonly code = 'invalid_model_grant';

	constructor(message: string) {
		super(message);
		this.name = 'ModelGrantValidationError';
	}
}

function parseModelIds(value: unknown): string[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) {
		throw new ModelGrantValidationError('model_ids must be an array of model ids');
	}
	const ids = value.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
	return [...new Set(ids)];
}

/** 发放一笔当日赠送；重复调用返回 `duplicate`。 */
export async function createAdminModelDailyGrant(
	repos: GatewayRepositories,
	userId: string,
	body: ModelDailyGrantRequest,
	now: Date = new Date(),
	actorId: string | null = null
): Promise<{ status: 'applied' | 'duplicate'; grant: ModelDailyGrant }> {
	const amount = roundGatewayMoney(Number(body.amount));
	if (!Number.isFinite(amount) || amount <= 0) {
		throw new ModelGrantValidationError('amount must be a positive number');
	}
	const kind = body.kind === undefined ? 'daily' : String(body.kind).trim();
	if (kind !== 'daily' && kind !== 'permanent') {
		throw new ModelGrantValidationError('kind must be daily or permanent');
	}
	const modelIds = parseModelIds(body.model_ids);
	const externalRef = typeof body.external_ref === 'string' ? body.external_ref.trim() : '';
	if (!externalRef) {
		throw new ModelGrantValidationError('external_ref is required');
	}
	const reason = typeof body.reason === 'string' ? body.reason : null;

	const timeZone = await getBusinessTimezone(repos);
	const businessDay = businessDateKeyOf(now, timeZone);
	const expiresAt =
		kind === 'permanent'
			? null
			: businessDateKeyStartUtc(addDaysToBusinessDateKey(businessDay, 1), timeZone).toISOString();

	return insertModelDailyGrant(repos, {
		id: crypto.randomUUID(),
		userId,
		kind,
		businessDay,
		modelIds,
		granted: amount,
		expiresAt,
		externalRef,
		reason,
		actorId,
	});
}

/** 该用户当前仍有效的赠送（门户概览与用户详情展示用）。 */
export async function listAdminModelDailyGrants(
	repos: GatewayRepositories,
	userId: string,
	now: Date = new Date()
): Promise<ModelDailyGrant[]> {
	return listActiveModelGrantsForUser(repos, userId, now);
}
