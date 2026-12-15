/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 导入结果文件（xlsx）：原表列 + 最后一列「结果」。
 *
 * 排序规则见 `sortResultRows`：**错误行在最前**、成功行在后，各自保持原 Excel 行号顺序，
 * 管理员打开就能先处理失败的那几行。
 *
 * 口令列固定留空：`user_import_jobs.rows` 本来就不存口令（见迁移 0044），
 * 结果文件也不回显，避免把明文口令再导出一份。
 */

import { buildXlsx, type XlsxSheet } from './xlsx';
import { IMPORT_HEADERS } from './users-import';
import {
	sortResultRows,
	type ImportJobDetail,
	type ImportJobResultRow,
} from './services/admin/import-jobs-store';

export const RESULT_COLUMN_LABEL = '结果';

const STATUS_LABEL: Record<ImportJobResultRow['status'], string> = {
	created: '创建成功',
	linked: '已关联（补建本地账号）',
	existing: '已存在（仅更新资料与部门）',
	failed: '失败',
};

/** 结果列文案：失败行带原因，成功行带完成状态。 */
export function resultCellText(row: ImportJobResultRow): string {
	if (row.error) return `失败：${row.error}`;
	return STATUS_LABEL[row.status] ?? row.status;
}

export function buildImportResultWorkbook(job: ImportJobDetail): Uint8Array {
	const ordered = sortResultRows(job.rows);
	const rows: (string | number | null)[][] = [
		[...IMPORT_HEADERS, RESULT_COLUMN_LABEL],
		...ordered.map((row) => [
			row.username,
			// 口令不落库、不回显
			'',
			row.name,
			row.email,
			row.department_path,
			row.rpm,
			row.tpm,
			row.user_type === 'teacher' ? '教师' : row.user_type === 'student' ? '学生' : '',
			resultCellText(row),
		]),
	];

	const note: string[][] = [
		['文件名', job.fileName || '（未命名）'],
		['导入时间', job.createdAt],
		['操作人', job.actorName || job.actorId],
		['总行数', String(job.totalRows)],
		['成功', String(job.successCount)],
		['失败', String(job.errorCount)],
		[],
		['说明', '错误行排在成功行之前，行号按原表中该行的位置计算（表头为第 1 行）'],
		['说明', '初始密码不会写入数据库，也不会回显到本文件；重导时请重新填写'],
	];

	const sheets: XlsxSheet[] = [
		{
			name: '导入结果',
			columnWidths: [18, 14, 26, 30, 18, 10, 12, 40],
			rows,
		},
		{ name: '说明', columnWidths: [12, 60], rows: note },
	];

	return buildXlsx(sheets);
}

/** 结果文件名：中文名便于直接归档，时间戳 + 任务 id 前 8 位足够区分。 */
export function importResultFileName(job: ImportJobDetail): string {
	const stamp = job.createdAt.replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
	return `导入结果-${stamp}-${job.id.slice(0, 8)}.xlsx`;
}

/** 给 `filename=` 的 ASCII 兜底名（RFC 5987 的 `filename*` 放中文名）。 */
export function importResultFileFallback(job: ImportJobDetail): string {
	return `import-result-${job.id}.xlsx`;
}
