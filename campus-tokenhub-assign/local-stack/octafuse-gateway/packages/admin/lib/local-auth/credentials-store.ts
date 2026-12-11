/**
 * 本地账号凭据仓储（Postgres-only）。
 *
 * 只处理 `local_user_credentials` 与用户的联表读取；口令派生在 `scram.ts`。
 */

import type { GatewayRepositories } from '@octafuse/core';
import type { ScramVerifier } from './scram';

export type LocalAuthSql = {
	unsafe<T = unknown>(query: string, params?: unknown[]): Promise<T>;
	begin<T>(fn: (sql: LocalAuthSql) => Promise<T>): Promise<T>;
};

export type LocalCredentialRow = {
	userId: string;
	username: string;
	salt: string;
	iterations: number;
	storedKey: string;
	serverKey: string;
	mustChangePassword: boolean;
	passwordUpdatedAt: string;
	name: string | null;
	email: string | null;
	status: string;
	departmentId: string | null;
};

export class LocalAuthStoreError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = 'LocalAuthStoreError';
		this.code = code;
	}
}

export function localAuthSql(repositories: GatewayRepositories): LocalAuthSql {
	if (repositories.client.driver !== 'postgres') {
		throw new LocalAuthStoreError('feature_unsupported', '当前部署不支持本地账号（仅 Postgres）');
	}
	return repositories.client.raw as unknown as LocalAuthSql;
}

const SELECT_BY_USERNAME = `
  SELECT c.user_id AS "userId",
         c.username,
         c.scram_salt AS "salt",
         c.scram_iterations AS "iterations",
         c.scram_stored_key AS "storedKey",
         c.scram_server_key AS "serverKey",
         c.must_change_password AS "mustChangePassword",
         to_char(c.password_updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.USOF') AS "passwordUpdatedAt",
         u.name,
         u.email,
         u.status,
         ud.department_id AS "departmentId"
    FROM local_user_credentials c
    JOIN users u ON u.id = c.user_id
    LEFT JOIN user_departments ud ON ud.user_id = c.user_id
   WHERE c.username = $1
   LIMIT 1
`;

export function normalizeUsername(input: string): string {
	const value = input.trim().toLowerCase();
	if (!/^[a-z0-9._@-]{1,64}$/.test(value)) {
		throw new LocalAuthStoreError('invalid_username', '账号只能包含字母、数字、点、下划线、@ 和短横线，长度 1–64');
	}
	return value;
}

export async function findCredentialsByUsername(
	sql: LocalAuthSql,
	username: string
): Promise<LocalCredentialRow | null> {
	const rows = await sql.unsafe<LocalCredentialRow[]>(SELECT_BY_USERNAME, [normalizeUsername(username)]);
	const row = rows[0];
	if (!row) return null;
	return {
		...row,
		iterations: Number(row.iterations),
		mustChangePassword: Boolean(row.mustChangePassword),
	};
}

export async function createCredentials(
	sql: LocalAuthSql,
	input: { userId: string; username: string; verifier: ScramVerifier; mustChangePassword: boolean }
): Promise<void> {
	try {
		await sql.unsafe(
			`INSERT INTO local_user_credentials
			   (user_id, username, scram_salt, scram_iterations, scram_stored_key, scram_server_key,
			    must_change_password, password_updated_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`,
			[
				input.userId,
				normalizeUsername(input.username),
				input.verifier.salt,
				input.verifier.iterations,
				input.verifier.storedKey,
				input.verifier.serverKey,
				input.mustChangePassword,
			]
		);
	} catch (error) {
		if (typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505') {
			throw new LocalAuthStoreError('conflict', '账号已存在');
		}
		throw error;
	}
}

export async function replaceVerifier(
	sql: LocalAuthSql,
	input: { userId: string; verifier: ScramVerifier; mustChangePassword: boolean; expectedUpdatedAt?: string }
): Promise<string> {
	const rows = await sql.unsafe<{ passwordUpdatedAt: string }[]>(
		`UPDATE local_user_credentials
		    SET scram_salt = $2,
		        scram_iterations = $3,
		        scram_stored_key = $4,
		        scram_server_key = $5,
		        must_change_password = $6,
		        password_updated_at = NOW(),
		        updated_at = NOW()
		  WHERE user_id = $1
		    AND ($7::text IS NULL OR to_char(password_updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.USOF') = $7::text)
		  RETURNING to_char(password_updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.USOF') AS "passwordUpdatedAt"`,
		[
			input.userId,
			input.verifier.salt,
			input.verifier.iterations,
			input.verifier.storedKey,
			input.verifier.serverKey,
			input.mustChangePassword,
			input.expectedUpdatedAt ? String(input.expectedUpdatedAt) : null,
		]
	);
	const row = rows[0];
	if (!row) {
		if (input.expectedUpdatedAt) {
			throw new LocalAuthStoreError('ticket_used', '改密票据已使用或已过期');
		}
		throw new LocalAuthStoreError('not_found', '本地账号不存在');
	}
	return row.passwordUpdatedAt;
}

export async function markPasswordChanged(
	sql: LocalAuthSql,
	userId: string
): Promise<string> {
	const rows = await sql.unsafe<{ passwordUpdatedAt: string }[]>(
		`UPDATE local_user_credentials
		    SET must_change_password = FALSE,
		        password_updated_at = NOW(),
		        updated_at = NOW()
		  WHERE user_id = $1
		  RETURNING to_char(password_updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.USOF') AS "passwordUpdatedAt"`,
		[userId]
	);
	if (!rows[0]) throw new LocalAuthStoreError('not_found', '本地账号不存在');
	return rows[0].passwordUpdatedAt;
}

export async function deleteCredentials(sql: LocalAuthSql, userId: string): Promise<void> {
	await sql.unsafe('DELETE FROM local_user_credentials WHERE user_id = $1', [userId]);
}

export async function findCredentialsByUserId(
	sql: LocalAuthSql,
	userId: string
): Promise<LocalCredentialRow | null> {
	const rows = await sql.unsafe<LocalCredentialRow[]>(
		SELECT_BY_USERNAME.replace('WHERE c.username = $1', 'WHERE c.user_id = $1'),
		[userId]
	);
	const row = rows[0];
	if (!row) return null;
	return {
		...row,
		iterations: Number(row.iterations),
		mustChangePassword: Boolean(row.mustChangePassword),
	};
}
