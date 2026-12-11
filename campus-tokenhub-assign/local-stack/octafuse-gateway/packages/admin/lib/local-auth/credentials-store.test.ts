import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	LocalAuthStoreError,
	createCredentials,
	deleteCredentials,
	findCredentialsByUsername,
	localAuthSql,
	markPasswordChanged,
	normalizeUsername,
	replaceVerifier,
	type LocalAuthSql,
} from './credentials-store';

class FakeSql implements LocalAuthSql {
	rows: Record<string, unknown>[] = [];
	lastUpdate: { expected?: string | null } = {};

	async unsafe<T = unknown>(query: string, params: unknown[] = []): Promise<T> {
		const q = query.replace(/\s+/g, ' ').trim();
		if (q.includes('FROM local_user_credentials c')) {
			const [username] = params as [string];
			return this.rows.filter((row) => row.username === username) as T;
		}
		if (q.startsWith('INSERT INTO local_user_credentials')) {
			const [userId, username, salt, iterations, storedKey, serverKey, mustChange] = params;
			if (this.rows.some((row) => row.username === username)) {
				throw Object.assign(new Error('duplicate'), { code: '23505' });
			}
			this.rows.push({
				userId,
				username,
				salt,
				iterations,
				storedKey,
				serverKey,
				mustChangePassword: mustChange,
				passwordUpdatedAt: '2026-12-10T00:00:00.000Z',
				name: null,
				email: null,
				status: 'active',
				departmentId: null,
			});
			return [] as T;
		}
		if (q.startsWith('UPDATE local_user_credentials') && q.includes('SET scram_salt')) {
			const [userId, , , , , , expected] = params;
			this.lastUpdate.expected = expected as string | null;
			const row = this.rows.find((item) => item.userId === userId);
			if (!row) return [] as T;
			if (expected && row.passwordUpdatedAt !== expected) return [] as T;
			row.passwordUpdatedAt = '2026-12-11T00:00:00.000Z';
			return [{ passwordUpdatedAt: row.passwordUpdatedAt }] as T;
		}
		if (q.startsWith('UPDATE local_user_credentials') && q.includes('must_change_password = FALSE')) {
			const [userId] = params as [string];
			const row = this.rows.find((item) => item.userId === userId);
			if (!row) return [] as T;
			row.mustChangePassword = false;
			return [{ passwordUpdatedAt: '2026-12-11T00:00:00.000Z' }] as T;
		}
		if (q.startsWith('DELETE FROM local_user_credentials')) {
			const [userId] = params as [string];
			this.rows = this.rows.filter((row) => row.userId !== userId);
			return [] as T;
		}
		throw new Error(`unexpected query: ${q}`);
	}

	async begin<T>(fn: (sql: LocalAuthSql) => Promise<T>): Promise<T> {
		return fn(this);
	}
}

const verifier = {
	salt: 'c2FsdA==',
	iterations: 210000,
	storedKey: 'c3RvcmVk',
	serverKey: 'c2VydmVy',
};

function seed(sql: FakeSql): void {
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
}

describe('本地凭据仓储', () => {
	it('规范化账号', () => {
		assert.equal(normalizeUsername('  Student01 '), 'student01');
		assert.throws(
			() => normalizeUsername('bad name'),
			(error: unknown) => error instanceof LocalAuthStoreError && error.code === 'invalid_username'
		);
	});

	it('按账号读取凭据与用户信息', async () => {
		const sql = new FakeSql();
		seed(sql);
		const row = await findCredentialsByUsername(sql, 'student01');
		assert.equal(row?.userId, 'u1');
		assert.equal(row?.mustChangePassword, true);
		assert.equal(row?.departmentId, 'cs');
	});

	it('创建凭据并拒绝重复账号', async () => {
		const sql = new FakeSql();
		await createCredentials(sql, {
			userId: 'u1',
			username: 'student01',
			verifier,
			mustChangePassword: true,
		});
		assert.equal(sql.rows.length, 1);
		await assert.rejects(
			() => createCredentials(sql, { userId: 'u2', username: 'student01', verifier, mustChangePassword: true }),
			(error: unknown) => error instanceof LocalAuthStoreError && error.code === 'conflict'
		);
	});

	it('替换 verifier 支持版本校验', async () => {
		const sql = new FakeSql();
		seed(sql);
		const updated = await replaceVerifier(sql, {
			userId: 'u1',
			verifier,
			mustChangePassword: false,
			expectedUpdatedAt: '2026-12-10T00:00:00.000Z',
		});
		assert.equal(updated, '2026-12-11T00:00:00.000Z');
		await assert.rejects(
			() =>
				replaceVerifier(sql, {
					userId: 'u1',
					verifier,
					mustChangePassword: false,
					expectedUpdatedAt: '2026-12-09T00:00:00.000Z',
				}),
			(error: unknown) => error instanceof LocalAuthStoreError && error.code === 'ticket_used'
		);
	});

	it('标记已改密与删除凭据', async () => {
		const sql = new FakeSql();
		seed(sql);
		await markPasswordChanged(sql, 'u1');
		assert.equal(sql.rows[0].mustChangePassword, false);
		await deleteCredentials(sql, 'u1');
		assert.equal(sql.rows.length, 0);
	});

	it('非 Postgres 驱动拒绝', () => {
		assert.throws(
			() => localAuthSql({ client: { driver: 'd1' } } as never),
			(error: unknown) => error instanceof LocalAuthStoreError && error.code === 'feature_unsupported'
		);
	});
});
