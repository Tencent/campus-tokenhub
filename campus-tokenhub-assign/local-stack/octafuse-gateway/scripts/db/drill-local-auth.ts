/**
 * 本地账号 + 部门用量真实 Postgres 集成自测。
 *
 * 用法：
 *   DATABASE_URL=postgres://postgres@127.0.0.1:55432/campus_e2e \
 *   PORTAL_SESSION_SECRET=... npx tsx scripts/db/drill-local-auth.ts
 *
 * 前置：空库；脚本会建最小 users / api_key_request_logs 并执行 0040 迁移。
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import postgres from 'postgres';
import type { GatewayRepositories } from '@octafuse/core';
import {
	buildClientFinalWithoutProof,
	computeClientProof,
	deriveVerifier,
} from '../../packages/admin/lib/local-auth/scram';
import {
	changePasswordWithTicket,
	finishLocalLogin,
	startLocalLogin,
} from '../../packages/admin/lib/services/admin/local-auth-service';
import {
	aggregateDepartmentUsageDay,
	readDepartmentUsageDaily,
} from '../../packages/admin/lib/services/admin/department-usage-daily-service';
import { getDepartmentAnalytics } from '../../packages/admin/lib/services/admin/department-analytics-service';

const url = process.env.DATABASE_URL?.trim();
if (!url) throw new Error('DATABASE_URL is required');
process.env.PORTAL_SESSION_SECRET ??= 'e2e-secret-0123456789abcdef0123456789';

const sql = postgres(url, { max: 1 });
const repositories = {
	client: { driver: 'postgres', raw: sql },
	systemConfig: { getConfig: async () => null },
} as unknown as GatewayRepositories;

const migrationPath = join(
	process.cwd(),
	'packages',
	'core',
	'migrations-postgres',
	'0040_departments_and_local_accounts.sql'
);

async function seedSchema(): Promise<void> {
	await sql.unsafe(`
		CREATE TABLE IF NOT EXISTS users (
			id text PRIMARY KEY,
			email text NOT NULL,
			name text,
			status text NOT NULL DEFAULT 'active'
		);
		CREATE TABLE IF NOT EXISTS api_key_request_logs (
			id text PRIMARY KEY,
			user_id text,
			input_tokens integer NOT NULL DEFAULT 0,
			output_tokens integer NOT NULL DEFAULT 0,
			charged_cost numeric(18,6) NOT NULL DEFAULT 0,
			status text NOT NULL DEFAULT 'success',
			created_at timestamptz NOT NULL DEFAULT now()
		);
	`);
	await sql.unsafe(await readFile(migrationPath, 'utf8'));
}

async function login(password: string, purpose: 'login' | 'change' = 'login') {
	const username = 'e2e-user';
	const clientNonce = `client-${Date.now()}`;
	const start = await startLocalLogin(repositories, {
		username,
		client_nonce: clientNonce,
		...(purpose === 'change' ? { purpose, sid: 'e2e-sid' } : {}),
	});
	const nonce = /r=([^,]+)/.exec(start.serverFirst)?.[1];
	assert.ok(nonce, 'serverFirst 缺少 nonce');
	const clientFirstBare = `n=${username},r=${clientNonce}`;
	const clientFinal = buildClientFinalWithoutProof(nonce);
	const proof = await computeClientProof({
		password,
		salt: start.salt,
		iterations: start.iterations,
		clientFirstBare,
		serverFirst: start.serverFirst,
		clientFinalWithoutProof: clientFinal,
	});
	const finish = await finishLocalLogin(repositories, {
		state: start.state,
		client_final: clientFinal,
		proof,
	});
	return finish;
}

async function main(): Promise<void> {
	await seedSchema();
	const day = new Date().toISOString().slice(0, 10);
	const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

	await sql`INSERT INTO users (id, email, name) VALUES ('e2e-u1', 'e2e@school.local', 'E2E 用户')
		ON CONFLICT (id) DO NOTHING`;
	const verifier = await deriveVerifier({ password: 'Pencil-123' });
	await sql`INSERT INTO local_user_credentials
		(user_id, username, scram_salt, scram_iterations, scram_stored_key, scram_server_key, must_change_password)
		VALUES ('e2e-u1', 'e2e-user', ${verifier.salt}, ${verifier.iterations}, ${verifier.storedKey}, ${verifier.serverKey}, true)
		ON CONFLICT (user_id) DO UPDATE SET scram_salt = EXCLUDED.scram_salt,
			scram_iterations = EXCLUDED.scram_iterations,
			scram_stored_key = EXCLUDED.scram_stored_key,
			scram_server_key = EXCLUDED.scram_server_key,
			must_change_password = true`;

	const firstLogin = await login('Pencil-123');
	assert.equal(firstLogin.user.id, 'e2e-u1');
	assert.equal(firstLogin.user.mustChangePassword, true);
	console.log('[drill-local-auth] 初始口令登录 OK');

	const changeStart = await login('Pencil-123', 'change');
	assert.ok(changeStart.changeTicket, '改密未返回 change_ticket');
	const newVerifier = await deriveVerifier({ password: 'Pencil-456' });
	await changePasswordWithTicket(repositories, {
		userId: 'e2e-u1',
		changeTicket: changeStart.changeTicket,
		verifier: newVerifier,
		currentSid: 'e2e-sid',
	});
	const secondLogin = await login('Pencil-456');
	assert.equal(secondLogin.user.id, 'e2e-u1');
	assert.equal(secondLogin.user.mustChangePassword, false, '自助改密后 must_change_password 应为 false');
	console.log('[drill-local-auth] 改密后新口令登录 OK');

	// 部门与用量：父部门含子树
	await sql`INSERT INTO departments (id, parent_id, name, path) VALUES
		('e2e-cs', 'root', '计算机学院', '计算机学院'),
		('e2e-se', 'e2e-cs', '软件工程系', '计算机学院/软件工程系')
		ON CONFLICT (id) DO NOTHING`;
	await sql`INSERT INTO user_departments (user_id, department_id, source)
		VALUES ('e2e-u1', 'e2e-se', 'admin')
		ON CONFLICT (user_id) DO UPDATE SET department_id = EXCLUDED.department_id`;
	await sql`INSERT INTO api_key_request_logs
		(id, user_id, input_tokens, output_tokens, charged_cost, status, created_at)
		VALUES
		('e2e-log-1', 'e2e-u1', 100, 50, 0.5, 'success', ${`${day}T01:00:00Z`}::timestamptz),
		('e2e-log-2', 'e2e-u1', 20, 10, 0.1, 'error', ${`${day}T02:00:00Z`}::timestamptz),
		('e2e-log-3', 'e2e-u1', 7, 3, 0.2, 'success', ${`${yesterday}T03:00:00Z`}::timestamptz)
		ON CONFLICT (id) DO NOTHING`;

	await aggregateDepartmentUsageDay(repositories, day, new Date(`${day}T12:00:00Z`));
	const daily = await readDepartmentUsageDaily(repositories, day, day);
	assert.equal(daily.length, 1, '当天应只有一个部门汇总行');
	assert.equal(Number(daily[0].requests), 2);
	assert.equal(Number(daily[0].inputTokens), 120);

	const analytics = await getDepartmentAnalytics(repositories, {
		startDay: day,
		endDay: day,
	});
	const root = analytics.rows.find((row) => row.id === 'root');
	const cs = analytics.rows.find((row) => row.id === 'e2e-cs');
	const se = analytics.rows.find((row) => row.id === 'e2e-se');
	assert.equal(se?.subtree.requests, 2);
	assert.equal(cs?.subtree.requests, 2);
	assert.equal(root?.subtree.requests, 2);
	assert.equal(se?.direct.requests, 2);
	assert.equal(se?.subtree.successRate, 0.5);
	console.log('[drill-local-auth] 部门汇总 / 子树 / 成功率 OK');
}

main()
	.catch((error) => {
		console.error('[drill-local-auth] FAILED', error);
		process.exitCode = 1;
	})
	.finally(async () => {
		await sql.end({ timeout: 5 });
	});
