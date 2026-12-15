/**
 * 部门用量每日汇总（Postgres-only）。
 *
 * 每天 02:00 计算前一天；今天由管理员手动异步刷新。
 * 同一天重跑使用“先删当天、再写入”的事务，保证幂等。
 */

import type { GatewayRepositories } from '@octafuse/core';
import {
	addDaysToBusinessDateKey,
	businessDateKeyOf,
	businessDateKeyStartUtc,
	getBusinessTimezone,
} from '@octafuse/core/lib/business-timezone';
import { departmentSql, type DepartmentSql } from '../../departments/store';

export type DepartmentUsageDailyRow = {
	day: string;
	departmentId: string;
	departmentPath: string;
	requests: number;
	inputTokens: number;
	outputTokens: number;
	chargedCost: number;
	successCount: number;
	totalCount: number;
	activeUsers: number;
	computedUntil: string;
};

const SELECT_SQL = `
  SELECT day::text AS day,
         department_id AS "departmentId",
         department_path AS "departmentPath",
         requests,
         input_tokens AS "inputTokens",
         output_tokens AS "outputTokens",
         charged_cost AS "chargedCost",
         success_count AS "successCount",
         total_count AS "totalCount",
         active_users AS "activeUsers",
         computed_until AS "computedUntil"
    FROM department_usage_daily
   WHERE day >= $1::date AND day <= $2::date
   ORDER BY day, department_path
`;

// 同一人在不同业务日可能归属不同部门。只把去重后的 ID 交给服务端做集合合并。
const USERS_SQL = `
  SELECT department_id AS "departmentId",
         array_agg(DISTINCT user_id) AS users,
         COUNT(*)::int AS "userDays"
    FROM department_usage_daily_users
   WHERE day >= $1::date AND day <= $2::date
   GROUP BY department_id
`;

const DELETE_USERS_SQL = 'DELETE FROM department_usage_daily_users WHERE day = $1::date';

const INSERT_USERS_SQL = `
  INSERT INTO department_usage_daily_users (day, department_id, user_id)
  SELECT DISTINCT $1::date,
         COALESCE(ud.department_id, '__unassigned__'),
         l.user_id
    FROM api_key_request_logs l
    LEFT JOIN user_departments ud ON ud.user_id = l.user_id
   WHERE l.created_at >= $2::timestamptz AND l.created_at < $3::timestamptz
     AND l.user_id IS NOT NULL
`;

const INSERT_SQL = `
  INSERT INTO department_usage_daily
    (day, department_id, department_path, requests, input_tokens, output_tokens,
     charged_cost, success_count, total_count, active_users, computed_until)
  SELECT $1::date,
         COALESCE(ud.department_id, '__unassigned__'),
         COALESCE(d.path, ''),
         COUNT(*),
         COALESCE(SUM(l.input_tokens), 0),
         COALESCE(SUM(l.output_tokens), 0),
         COALESCE(SUM(l.charged_cost), 0),
         COUNT(*) FILTER (WHERE l.status = 'success'),
         COUNT(*),
         COUNT(DISTINCT l.user_id),
         $4::timestamptz
    FROM api_key_request_logs l
    LEFT JOIN user_departments ud ON ud.user_id = l.user_id
    LEFT JOIN departments d ON d.id = ud.department_id
   WHERE l.created_at >= $2::timestamptz AND l.created_at < $3::timestamptz
   GROUP BY ud.department_id, d.path
`;

function normalizeRow(row: DepartmentUsageDailyRow): DepartmentUsageDailyRow {
	return {
		...row,
		requests: Number(row.requests),
		inputTokens: Number(row.inputTokens),
		outputTokens: Number(row.outputTokens),
		chargedCost: Number(row.chargedCost),
		successCount: Number(row.successCount),
		totalCount: Number(row.totalCount),
		activeUsers: Number(row.activeUsers),
	};
}

export async function readDepartmentUsageDaily(
	repositories: GatewayRepositories,
	startDay: string,
	endDay: string
): Promise<DepartmentUsageDailyRow[]> {
	const sql = departmentSql(repositories);
	const rows = await sql.unsafe<DepartmentUsageDailyRow[]>(SELECT_SQL, [startDay, endDay]);
	return rows.map(normalizeRow);
}

type ActiveRow = { departmentId: string; users: string[]; userDays: number };

export async function readDepartmentActiveUsers(
	repositories: GatewayRepositories,
	startDay: string,
	endDay: string
): Promise<Map<string, ActiveRow>> {
	const sql = departmentSql(repositories);
	const rows = await sql.unsafe<ActiveRow[]>(USERS_SQL, [startDay, endDay]);
	return new Map(rows.map((row) => [row.departmentId, row]));
}

export async function aggregateDepartmentUsageDayTx(
	tx: DepartmentSql,
	repositories: GatewayRepositories,
	day: string,
	now = new Date()
): Promise<{ day: string; rows: number; computedUntil: string }> {
	const tz = await getBusinessTimezone(repositories);
	const today = businessDateKeyOf(now, tz);
	const start = businessDateKeyStartUtc(day, tz);
	const end = day === today ? now : businessDateKeyStartUtc(addDaysToBusinessDateKey(day, 1), tz);
	const computedUntil = (day === today ? now : end).toISOString();

	await tx.unsafe('DELETE FROM department_usage_daily WHERE day = $1::date', [day]);
	await tx.unsafe(DELETE_USERS_SQL, [day]);
	await tx.unsafe(INSERT_SQL, [day, start.toISOString(), end.toISOString(), computedUntil]);
	// 活跃用户明细与日表同事务先删后写，区间去重才有据可查
	await tx.unsafe(INSERT_USERS_SQL, [day, start.toISOString(), end.toISOString()]);
	const count = await tx.unsafe<{ count: string }[]>(
		'SELECT COUNT(*)::text AS count FROM department_usage_daily WHERE day = $1::date',
		[day]
	);
	return { day, rows: Number(count[0]?.count ?? 0), computedUntil };
}

export async function aggregateDepartmentUsageDay(
	repositories: GatewayRepositories,
	day: string,
	now = new Date()
): Promise<{ day: string; rows: number; computedUntil: string }> {
	const sql: DepartmentSql = departmentSql(repositories);
	return sql.begin((tx) => aggregateDepartmentUsageDayTx(tx, repositories, day, now));
}
