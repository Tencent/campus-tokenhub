/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { buildModelGrantAuditRow } from './model-grant-audit';
import { assertAndFinalizeUserAuditInsert } from './user-audit-catalog';

const input = {
	grantId: 'grant-1',
	userId: 'user-1',
	kind: 'daily' as const,
	amount: 5,
	modelIds: ['deepseek-v4.1-flash-1017'],
	externalRef: 'portal-activity/daily-recharge/user-1/2026-12-11',
	reason: '算力加油包：DeepSeek每日加油包',
	actorId: 'admin_key:portal',
};

test('buildModelGrantAuditRow 写 model_grant 审计，dedup_key 用 external_ref', () => {
	const audit = buildModelGrantAuditRow(input);

	assert.equal(audit.eventType, 'model_grant');
	assert.equal(audit.source, 'admin_model_grant');
	assert.equal(audit.dedupKey, input.externalRef);
	assert.equal(audit.reasonCode, 'model_grant_daily');
	assert.equal(audit.actorId, 'admin_key:portal');
	assert.equal(audit.correlationId, 'grant-1');

	const payload = JSON.parse(String(audit.changePayload)) as {
		amount: number;
		kind: string;
		model_ids: string[];
		external_ref: string;
	};
	assert.deepEqual(payload, {
		amount: 5,
		kind: 'daily',
		model_ids: ['deepseek-v4.1-flash-1017'],
		external_ref: input.externalRef,
	});
});

test('model_grant 事件与 admin_model_grant 来源通过插入契约校验', () => {
	const finalized = assertAndFinalizeUserAuditInsert(buildModelGrantAuditRow(input));
	assert.equal(finalized.eventType, 'model_grant');
	assert.equal(finalized.source, 'admin_model_grant');
});

test('未显式传 actorId 时归一化为 master key 身份', () => {
	const finalized = assertAndFinalizeUserAuditInsert(
		buildModelGrantAuditRow({ ...input, actorId: null })
	);
	assert.equal(finalized.actorId, 'admin:gateway_master_key');
});
