/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 按模型赠送池的审计行构造。
 *
 * 门户的活动领取记录只读 `user_audit_logs`（`wallet_credit` / `model_grant`），
 * 赠送池如果不写审计，学生领过之后卡片仍显示可领，刷新还会被网关唯一键判重
 * （门户看不到「已领取」）。这里与钱包加额保持同一口径：
 * `dedup_key = external_ref`，重放由唯一约束挡住，不会落两条。
 */
import { roundGatewayMoney } from '../lib/money-precision';
import type { GrantKind } from '../services/model-grant';
import type { InsertUserAuditLogParams } from './user-audit-logs-types';

export type ModelGrantAuditInput = {
	/** 赠送行 ID，写进 `correlation_id` 便于与 `user_model_grants` 对账 */
	grantId: string;
	userId: string;
	kind: GrantKind;
	amount: number;
	modelIds: readonly string[];
	externalRef: string;
	reason?: string | null;
	/** 触发方（管理端会话 / 集成密钥），缺省由归一化补 master key */
	actorId?: string | null;
};

export function buildModelGrantAuditRow(input: ModelGrantAuditInput): InsertUserAuditLogParams {
	return {
		id: crypto.randomUUID(),
		userId: input.userId,
		eventType: 'model_grant',
		actorType: 'admin',
		actorId: input.actorId ?? null,
		source: 'admin_model_grant',
		reasonCode: `model_grant_${input.kind}`,
		reasonText: input.reason?.trim() || `Model grant (${input.kind})`,
		changePayload: JSON.stringify({
			amount: roundGatewayMoney(input.amount),
			kind: input.kind,
			model_ids: [...input.modelIds],
			external_ref: input.externalRef,
		}),
		correlationId: input.grantId,
		dedupKey: input.externalRef,
	};
}
