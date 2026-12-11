/**
 * 部门用量每日任务：02:00 计算前一天，启动补算最近 7 天；今日手动异步刷新。
 *
 * 所有执行都按天抢 advisory lock，多副本只有一个进程真正计算。
 */

import type { GatewayRepositories } from '@octafuse/core';
import {
	addDaysToBusinessDateKey,
	businessDateKeyOf,
	getBusinessTimezone,
} from '@octafuse/core/lib/business-timezone';
import { departmentSql } from '../../departments/store';
import { AdminServiceError, badRequest } from './errors';
import {
	aggregateDepartmentUsageDayTx,
	type DepartmentUsageDailyRow,
} from './department-usage-daily-service';

const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;
const FIRST_DELAY_MS = 15 * 1000;

let started = false;

export type DepartmentUsageRun = {
	day: string;
	status: 'running' | 'success' | 'failed';
	triggerSource: 'schedule' | 'manual';
	requestedBy: string | null;
	startedAt: string;
	finishedAt: string | null;
	error: string | null;
	attempts: number;
};

function isDisabled(): boolean {
	return (process.env.DEPARTMENT_USAGE_WORKER ?? '').trim().toLowerCase() === 'off';
}

export function intervalMs(): number {
	const raw = process.env.DEPARTMENT_USAGE_INTERVAL_MS?.trim();
	const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
	return Number.isFinite(parsed) && parsed >= 10_000 ? parsed : DEFAULT_INTERVAL_MS;
}

async function readRun(repositories: GatewayRepositories, day: string): Promise<DepartmentUsageRun | null> {
	const sql = departmentSql(repositories);
	const rows = await sql.unsafe<DepartmentUsageRun[]>(
		`SELECT day::text AS day, status, trigger_source AS "triggerSource",
		        requested_by AS "requestedBy", started_at AS "startedAt",
		        finished_at AS "finishedAt", error, attempts
		   FROM department_usage_runs WHERE day = $1::date`,
		[day]
	);
	return rows[0] ?? null;
}

async function markFailed(repositories: GatewayRepositories, day: string, error: unknown, requestedBy: string | null): Promise<void> {
	const sql = departmentSql(repositories);
	const message = error instanceof Error ? error.message : String(error);
	try {
		await sql.unsafe(
			`INSERT INTO department_usage_runs
			   (day, status, trigger_source, requested_by, started_at, finished_at, error, attempts)
			 VALUES ($1::date, 'failed', 'manual', $2, NOW(), NOW(), $3, 1)
			 ON CONFLICT (day) DO UPDATE
			   SET status = 'failed', finished_at = NOW(), error = EXCLUDED.error,
			       attempts = department_usage_runs.attempts + 1`,
			[day, requestedBy, message.slice(0, 500)]
		);
	} catch (writeError) {
		console.error('[department-usage] 写入失败状态失败：', writeError);
	}
}

export async function runDepartmentUsageDay(
	repositories: GatewayRepositories,
	day: string,
	triggerSource: 'schedule' | 'manual',
	requestedBy: string | null,
	now = new Date()
): Promise<{ day: string; status: 'success' | 'locked'; rows: number }> {
	const sql = departmentSql(repositories);
	try {
		return await sql.begin(async (tx) => {
			const lock = await tx.unsafe<{ locked: boolean }[]>(
				'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked',
				[`department_usage_daily:${day}`]
			);
			if (!lock[0]?.locked) return { day, status: 'locked' as const, rows: 0 };

			await tx.unsafe(
				`INSERT INTO department_usage_runs
				   (day, status, trigger_source, requested_by, started_at, attempts)
				 VALUES ($1::date, 'running', $2, $3, NOW(), 1)
				 ON CONFLICT (day) DO UPDATE
				   SET status = 'running', trigger_source = EXCLUDED.trigger_source,
				       requested_by = EXCLUDED.requested_by, started_at = NOW(),
				       finished_at = NULL, error = NULL,
				       attempts = department_usage_runs.attempts + 1`,
				[day, triggerSource, requestedBy]
			);
			const result = await aggregateDepartmentUsageDayTx(tx, repositories, day, now);
			await tx.unsafe(
				`UPDATE department_usage_runs
				    SET status = 'success', finished_at = NOW(), error = NULL
				  WHERE day = $1::date`,
				[day]
			);
			return { day, status: 'success' as const, rows: result.rows };
		});
	} catch (error) {
		await markFailed(repositories, day, error, requestedBy);
		throw error;
	}
}

export async function refreshDepartmentUsageToday(
	repositories: GatewayRepositories,
	requestedBy: string
): Promise<{ day: string; status: 'running' }> {
	const tz = await getBusinessTimezone(repositories);
	const day = businessDateKeyOf(new Date(), tz);
	const current = await readRun(repositories, day);
	if (current?.status === 'running') {
		throw new AdminServiceError(409, 'refresh_in_progress');
	}
	// 异步执行；接口立即返回 202
	void runDepartmentUsageDay(repositories, day, 'manual', requestedBy).catch((error) => {
		console.error('[department-usage] 今日刷新失败：', error);
	});
	return { day, status: 'running' };
}

export async function getDepartmentUsageRefreshStatus(
	repositories: GatewayRepositories,
	day?: string
): Promise<DepartmentUsageRun | null> {
	const tz = await getBusinessTimezone(repositories);
	return readRun(repositories, day ?? businessDateKeyOf(new Date(), tz));
}

export async function rebuildDepartmentUsageRange(
	repositories: GatewayRepositories,
	input: { startDay: string; endDay: string; requestedBy: string }
): Promise<{ days: string[] }> {
	const start = new Date(`${input.startDay}T00:00:00Z`);
	const end = new Date(`${input.endDay}T00:00:00Z`);
	if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
		throw badRequest('start_date / end_date is invalid');
	}
	const days: string[] = [];
	for (let cursor = input.startDay; cursor <= input.endDay; ) {
		days.push(cursor);
		if (days.length > 31) throw badRequest('单次最多重算 31 天');
		cursor = addDaysToBusinessDateKey(cursor, 1);
	}
	void (async () => {
		for (const day of days) {
			try {
				await runDepartmentUsageDay(repositories, day, 'manual', input.requestedBy);
			} catch (error) {
				console.error(`[department-usage] 重算 ${day} 失败：`, error);
			}
		}
	})();
	return { days };
}

async function tick(): Promise<void> {
	let repositories: GatewayRepositories;
	try {
		const { resolveAdminStorageContext } = await import('@/lib/storage-context');
		repositories = (await resolveAdminStorageContext()).repositories;
	} catch (error) {
		console.error('[department-usage] 初始化存储失败：', error);
		return;
	}

	const tz = await getBusinessTimezone(repositories);
	const now = new Date();
	const today = businessDateKeyOf(now, tz);
	const localHour = Number(
		new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', hour12: false }).format(now)
	);
	if (localHour < 2) return;

	const yesterday = addDaysToBusinessDateKey(today, -1);
	const current = await readRun(repositories, yesterday);
	if (current?.status !== 'success') {
		try {
			await runDepartmentUsageDay(repositories, yesterday, 'schedule', null, now);
		} catch (error) {
			console.error('[department-usage] 昨日汇总失败：', error);
		}
	}

	// 补算最近 7 天中缺失的日期
	for (let offset = 2; offset <= 7; offset += 1) {
		const day = addDaysToBusinessDateKey(today, -offset);
		const run = await readRun(repositories, day);
		if (run?.status === 'success') continue;
		try {
			await runDepartmentUsageDay(repositories, day, 'schedule', null, now);
		} catch (error) {
			console.error(`[department-usage] 补算 ${day} 失败：`, error);
		}
	}
}

export function maybeStartDepartmentUsageWorker(): void {
	if (started || isDisabled()) return;
	started = true;
	const first = setTimeout(() => void tick(), FIRST_DELAY_MS);
	first.unref?.();
	const timer = setInterval(() => void tick(), intervalMs());
	timer.unref?.();
	console.log('[department-usage] 每日汇总任务已启动');
}

// 类型引用，避免 noUnusedLocals
export type { DepartmentUsageDailyRow };
