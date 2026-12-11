import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { POSTGRES_ONLY_TABLES } from './migration-tables';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MIGRATION = join(
	ROOT,
	'packages',
	'core',
	'migrations-postgres',
	'0040_departments_and_local_accounts.sql'
);

function read(): string {
	return readFileSync(MIGRATION, 'utf8').replace(/--[^\n]*/g, '');
}

function hasCreate(sql: string, table: string): boolean {
	return new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?"?${table}"?\\s*\\(`, 'i').test(sql);
}

describe('0040 部门与本地账号迁移', () => {
	it('创建五张表', () => {
		const sql = read();
		for (const table of [
			'departments',
			'local_user_credentials',
			'user_departments',
			'department_usage_daily',
			'department_usage_runs',
		]) {
			assert.ok(hasCreate(sql, table), `缺少建表：${table}`);
		}
	});

	it('部门树有唯一 path 与同级唯一索引', () => {
		const sql = read();
		assert.match(sql, /path\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i);
		assert.match(
			sql,
			/CREATE\s+UNIQUE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?uq_departments_parent_name[\s\S]*?COALESCE\s*\(\s*parent_id\s*,\s*''\s*\)/i
		);
	});

	it('本地凭据只存 SCRAM verifier 字段', () => {
		const sql = read();
		for (const column of [
			'scram_salt',
			'scram_iterations',
			'scram_stored_key',
			'scram_server_key',
			'must_change_password',
			'password_updated_at',
		]) {
			assert.match(sql, new RegExp(`\\b${column}\\b`, 'i'), `缺少列：${column}`);
		}
		assert.doesNotMatch(sql, /\bpassword\s+TEXT\b/i, '不得出现明文口令列');
		assert.match(sql, /password_updated_at\s+TIMESTAMPTZ\s+NOT\s+NULL/i);
	});

	it('部门用量按天与部门唯一，并带路径快照', () => {
		const sql = read();
		assert.match(sql, /PRIMARY\s+KEY\s*\(\s*day\s*,\s*department_id\s*\)/i);
		for (const column of [
			'department_path',
			'requests',
			'input_tokens',
			'output_tokens',
			'charged_cost',
			'success_count',
			'total_count',
			'active_users',
			'computed_until',
		]) {
			assert.match(sql, new RegExp(`\\b${column}\\b`, 'i'), `缺少列：${column}`);
		}
		assert.match(sql, /CREATE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?idx_department_usage_daily_dept_day/i);
	});

	it('运行表限制状态与触发来源', () => {
		const sql = read();
		assert.match(sql, /status\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(\s*status\s+IN\s*\(\s*'running'\s*,\s*'success'\s*,\s*'failed'\s*\)/i);
		assert.match(
			sql,
			/trigger_source\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(\s*trigger_source\s+IN\s*\(\s*'schedule'\s*,\s*'manual'\s*\)/i
		);
	});

	it('写入根节点并回填存量用户', () => {
		const sql = read();
		assert.match(sql, /INSERT\s+INTO\s+departments[\s\S]*?'root'[\s\S]*?ON\s+CONFLICT\s*\(\s*id\s*\)\s*DO\s+NOTHING/i);
		assert.match(
			sql,
			/INSERT\s+INTO\s+user_departments[\s\S]*?SELECT\s+id\s*,\s*'root'\s*,\s*'admin'\s+FROM\s+users[\s\S]*?ON\s+CONFLICT\s*\(\s*user_id\s*\)\s*DO\s+NOTHING/i
		);
	});

	it('登记为 Postgres-only 表，不进入 D1/MySQL 迁移链', () => {
		for (const table of [
			'departments',
			'local_user_credentials',
			'user_departments',
			'department_usage_daily',
			'department_usage_runs',
		]) {
			assert.ok(POSTGRES_ONLY_TABLES.has(table), `${table} 未登记为 Postgres-only`);
		}
	});
});
