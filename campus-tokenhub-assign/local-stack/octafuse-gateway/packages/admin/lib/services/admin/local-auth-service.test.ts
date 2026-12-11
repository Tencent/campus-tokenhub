import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { GatewayRepositories } from '@octafuse/core';
import {
	buildClientFinalWithoutProof,
	computeClientProof,
	deriveVerifier,
} from '../../local-auth/scram';
import { finishLocalLogin, startLocalLogin } from './local-auth-service';
import type { LocalAuthSql } from '../../local-auth/credentials-store';

class FakeSql implements LocalAuthSql {
	rows: Record<string, unknown>[] = [];

	async unsafe<T = unknown>(query: string, params: unknown[] = []): Promise<T> {
		const q = query.replace(/\s+/g, ' ').trim();
		if (q.includes('FROM local_user_credentials c')) {
			const [username] = params as [string];
			return this.rows.filter((row) => row.username === username) as T;
		}
		if (q.startsWith('UPDATE local_user_credentials')) {
			const [userId, , , , , , expected] = params;
			const row = this.rows.find((item) => item.userId === userId);
			if (!row) return [] as T;
			if (expected && row.passwordUpdatedAt !== expected) return [] as T;
			row.passwordUpdatedAt = '2026-12-11T00:00:00.000Z';
			row.mustChangePassword = false;
			return [{ passwordUpdatedAt: row.passwordUpdatedAt }] as T;
		}
		throw new Error(`unexpected query: ${q}`);
	}

	async begin<T>(fn: (sql: LocalAuthSql) => Promise<T>): Promise<T> {
		return fn(this);
	}
}

const previous = process.env.PORTAL_SESSION_SECRET;

before(() => {
	process.env.PORTAL_SESSION_SECRET = 'test-secret-0123456789abcdef0123456789';
});

after(() => {
	if (previous === undefined) delete process.env.PORTAL_SESSION_SECRET;
	else process.env.PORTAL_SESSION_SECRET = previous;
});

function repos(sql: FakeSql): GatewayRepositories {
	return { client: { driver: 'postgres', raw: sql } } as unknown as GatewayRepositories;
}

describe('本地账号 SCRAM 登录服务', () => {
	it('已知账号完成 start / finish', async () => {
		const password = 'pencil';
		const verifier = await deriveVerifier({ password, iterations: 4096 });
		const sql = new FakeSql();
		sql.rows.push({
			userId: 'u1',
			username: 'student01',
			salt: verifier.salt,
			iterations: verifier.iterations,
			storedKey: verifier.storedKey,
			serverKey: verifier.serverKey,
			mustChangePassword: true,
			passwordUpdatedAt: '2026-12-10T00:00:00.000Z',
			name: '张三',
			email: 'student01@school.local',
			status: 'active',
			departmentId: 'cs',
		});

		const start = await startLocalLogin(repos(sql), {
			username: 'Student01',
			client_nonce: 'client-nonce-123',
		});
		const nonce = /r=([^,]+)/.exec(start.serverFirst)?.[1];
		assert.ok(nonce);
		const clientFirstBare = 'n=student01,r=client-nonce-123';
		const clientFinalWithoutProof = buildClientFinalWithoutProof(nonce);
		const proof = await computeClientProof({
			password,
			salt: start.salt,
			iterations: start.iterations,
			clientFirstBare,
			serverFirst: start.serverFirst,
			clientFinalWithoutProof,
		});
		const finish = await finishLocalLogin(repos(sql), {
			state: start.state,
			client_final: clientFinalWithoutProof,
			proof,
		});
		assert.equal(finish.user.id, 'u1');
		assert.equal(finish.user.departmentId, 'cs');
		assert.ok(finish.serverSignature);
	});

	it('未知账号返回确定性伪盐，finish 统一失败', async () => {
		const sql = new FakeSql();
		const first = await startLocalLogin(repos(sql), {
			username: 'nobody',
			client_nonce: 'client-nonce-123',
		});
		const second = await startLocalLogin(repos(sql), {
			username: 'nobody',
			client_nonce: 'client-nonce-456',
		});
		assert.equal(first.salt, second.salt);
		const nonce = /r=([^,]+)/.exec(first.serverFirst)?.[1];
		assert.ok(nonce);
		const clientFinalWithoutProof = buildClientFinalWithoutProof(nonce);
		await assert.rejects(
			() =>
				finishLocalLogin(repos(sql), {
					state: first.state,
					client_final: clientFinalWithoutProof,
					proof: 'AAAA',
				}),
			(error: unknown) => (error as { status?: number }).status === 401
		);
	});

	it('改密 purpose 返回 change_ticket', async () => {
		const password = 'pencil';
		const verifier = await deriveVerifier({ password, iterations: 4096 });
		const sql = new FakeSql();
		sql.rows.push({
			userId: 'u1',
			username: 'student01',
			salt: verifier.salt,
			iterations: verifier.iterations,
			storedKey: verifier.storedKey,
			serverKey: verifier.serverKey,
			mustChangePassword: false,
			passwordUpdatedAt: '2026-12-10T00:00:00.000Z',
			name: null,
			email: null,
			status: 'active',
			departmentId: null,
		});
		const start = await startLocalLogin(repos(sql), {
			username: 'student01',
			client_nonce: 'client-nonce-123',
			purpose: 'change',
			sid: 'sid-1',
		});
		const nonce = /r=([^,]+)/.exec(start.serverFirst)?.[1];
		assert.ok(nonce);
		const clientFirstBare = 'n=student01,r=client-nonce-123';
		const clientFinalWithoutProof = buildClientFinalWithoutProof(nonce);
		const proof = await computeClientProof({
			password,
			salt: start.salt,
			iterations: start.iterations,
			clientFirstBare,
			serverFirst: start.serverFirst,
			clientFinalWithoutProof,
		});
		const finish = await finishLocalLogin(repos(sql), {
			state: start.state,
			client_final: clientFinalWithoutProof,
			proof,
		});
		assert.ok(finish.changeTicket);
	});
});
