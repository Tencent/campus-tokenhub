import type { GatewayRepositories } from '@octafuse/core';

type LocalAuditEvent =
	| 'local_account_created'
	| 'local_password_reset'
	| 'local_password_changed'
	| 'department_changed';

export async function recordLocalAudit(
	repositories: GatewayRepositories,
	input: {
		userId: string;
		event: LocalAuditEvent;
		actorId: string;
		source: string;
		reasonText?: string;
		payload?: Record<string, unknown>;
	}
): Promise<void> {
	try {
		await repositories.userAuditLogs.insertUserAuditLog({
			id: crypto.randomUUID(),
			userId: input.userId,
			eventType: input.event,
			actorType: 'admin',
			actorId: input.actorId,
			source: input.source,
			reasonCode: input.event,
			reasonText: input.reasonText ?? null,
			changePayload: input.payload ? JSON.stringify(input.payload) : null,
		});
	} catch (error) {
		console.warn('[local-audit] 写审计失败：', error);
	}
}
