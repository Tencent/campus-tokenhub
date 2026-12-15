/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 用户批量导入任务仓储（Postgres-only）。
 *
 * 一次上传一条任务，逐行结果整块存 JSONB：
 * - 结果下载与「导入记录」回看都读这份快照，不依赖原始上传文件（文件不落盘）；
 * - **口令不落库**，明细里只有 `has_password`，导出结果的口令列固定为空。
 *
 * 与 `departments/store.ts` 同口径：非 Postgres 驱动直接抛 `feature_unsupported`
 * （本地账号导入本身就依赖部门表，本来也只在 Postgres 部署可用）。
 */

import type { GatewayRepositories } from '@octafuse/core';

export type ImportJobsSql = {
	unsafe<T = unknown>(query: string, params?: unknown[]): Promise<T>;
};

export class ImportJobsError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = 'ImportJobsError';
		this.code = code;
	}
}

export function importJobsSql(repositories: GatewayRepositories): ImportJobsSql {
	if (repositories.client.driver !== 'postgres') {
		throw new ImportJobsError('feature_unsupported', '当前部署不支持导入记录（仅 Postgres）');
	}
	return repositories.client.raw as unknown as ImportJobsSql;
}

/** 单行结果：账号等展示字段 + 执行状态；`error` 非空即失败行。 */
export type ImportJobResultRow = {
	/** 原 Excel 行号（1 基），用于告诉管理员去改哪一行 */
	row: number;
	username: string;
	name: string;
	email: string;
	department_path: string;
	rpm: number | null;
	tpm: number | null;
	user_type?: 'student' | 'teacher';
	status: 'created' | 'linked' | 'existing' | 'failed';
	error: string | null;
};

export type ImportJobStatus = 'completed' | 'partial' | 'failed';

export type ImportJobSummary = {
	id: string;
	fileName: string;
	actorId: string;
	actorName: string | null;
	totalRows: number;
	successCount: number;
	errorCount: number;
	status: ImportJobStatus;
	createdAt: string;
};

export type ImportJobDetail = ImportJobSummary & { rows: ImportJobResultRow[] };

const SELECT_FIELDS = `
  id,
  file_name AS "fileName",
  actor_id AS "actorId",
  actor_name AS "actorName",
  total_rows AS "totalRows",
  success_count AS "successCount",
  error_count AS "errorCount",
  status,
  -- 必须是浏览器能 new Date() 的严格 ISO（带 Z）；\`...USOF\` 产出 \`+00\` 会让前端解析失败
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
`;

/** 状态按计数推导，调用方不用自己算，避免两处口径不一致。 */
export function jobStatusOf(successCount: number, errorCount: number): ImportJobStatus {
	if (errorCount === 0) return 'completed';
	if (successCount === 0) return 'failed';
	return 'partial';
}

export async function createImportJob(
	repositories: GatewayRepositories,
	input: {
		fileName: string;
		actorId: string;
		actorName?: string | null;
		rows: ImportJobResultRow[];
	}
): Promise<ImportJobSummary> {
	const sql = importJobsSql(repositories);
	const successCount = input.rows.filter((row) => !row.error).length;
	const errorCount = input.rows.length - successCount;
	const id = globalThis.crypto.randomUUID();

	const inserted = await sql.unsafe<ImportJobSummary[]>(
		`INSERT INTO user_import_jobs
		   (id, file_name, actor_id, actor_name, total_rows, success_count, error_count, status, rows)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
		 RETURNING ${SELECT_FIELDS}`,
		[
			id,
			input.fileName,
			input.actorId,
			input.actorName ?? null,
			input.rows.length,
			successCount,
			errorCount,
			jobStatusOf(successCount, errorCount),
			JSON.stringify(input.rows),
		]
	);
	return inserted[0];
}

export async function listImportJobs(
	repositories: GatewayRepositories,
	options: { page: number; pageSize: number }
): Promise<{ items: ImportJobSummary[]; total: number }> {
	const sql = importJobsSql(repositories);
	const rows = await sql.unsafe<(ImportJobSummary & { total: number | string })[]>(
		`SELECT ${SELECT_FIELDS}, COUNT(*) OVER() AS total
		   FROM user_import_jobs
		  ORDER BY created_at DESC, id DESC
		  LIMIT $1 OFFSET $2`,
		[options.pageSize, (options.page - 1) * options.pageSize]
	);
	const total = rows.length > 0 ? Number(rows[0].total) : 0;
	return {
		items: rows.map(({ total: _total, ...item }) => item),
		total: Number.isFinite(total) ? total : 0,
	};
}

export async function getImportJob(
	repositories: GatewayRepositories,
	id: string
): Promise<ImportJobDetail | null> {
	const sql = importJobsSql(repositories);
	const rows = await sql.unsafe<ImportJobDetail[]>(
		`SELECT ${SELECT_FIELDS}, rows FROM user_import_jobs WHERE id = $1`,
		[id]
	);
	const job = rows[0];
	if (!job) return null;
	return { ...job, rows: Array.isArray(job.rows) ? job.rows : [] };
}

/** 结果文件排序：错误行在前、成功行在后，各自保持原 Excel 行号顺序。 */
export function sortResultRows(rows: readonly ImportJobResultRow[]): ImportJobResultRow[] {
	const failed = rows.filter((row) => Boolean(row.error));
	const succeeded = rows.filter((row) => !row.error);
	const byRow = (a: ImportJobResultRow, b: ImportJobResultRow) => a.row - b.row;
	return [...failed.sort(byRow), ...succeeded.sort(byRow)];
}
