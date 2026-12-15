/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 导入结果文件：错误行在前、成功行在后，最后多一列「结果」，口令列留空。
 * 用 `parseXlsx` 读回来断言，等于同时验证「下载得到的就是页面看到的那张表」。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseXlsx } from './xlsx';
import {
	buildImportResultWorkbook,
	importResultFileFallback,
	importResultFileName,
} from './users-import-result';
import { sortResultRows, type ImportJobDetail, type ImportJobResultRow } from './services/admin/import-jobs-store';

function resultRow(partial: Partial<ImportJobResultRow> & { row: number }): ImportJobResultRow {
	return {
		username: `u${partial.row}`,
		name: '',
		email: '',
		department_path: '',
		rpm: null,
		tpm: null,
		status: 'created',
		error: null,
		...partial,
	};
}

function jobOf(rows: ImportJobResultRow[]): ImportJobDetail {
	const successCount = rows.filter((row) => !row.error).length;
	return {
		id: 'job-1',
		fileName: 'users.xlsx',
		actorId: 'console:admin@local',
		actorName: 'admin',
		totalRows: rows.length,
		successCount,
		errorCount: rows.length - successCount,
		status: successCount === rows.length ? 'completed' : 'partial',
		createdAt: '2026-12-11T10:00:00.000000+00',
		rows,
	};
}

describe('sortResultRows', () => {
	it('错误行在前、成功行在后，组内保持行号顺序', () => {
		const sorted = sortResultRows([
			resultRow({ row: 2 }),
			resultRow({ row: 3, status: 'failed', error: 'boom' }),
			resultRow({ row: 4, status: 'failed', error: 'boom2' }),
			resultRow({ row: 5, status: 'existing' }),
		]);

		assert.deepEqual(
			sorted.map((row) => row.row),
			[3, 4, 2, 5]
		);
	});
});

describe('buildImportResultWorkbook', () => {
	it('末列是「结果」，错误行排在前面，口令列留空', async () => {
		const bytes = buildImportResultWorkbook(
			jobOf([
				resultRow({ row: 2, username: 'ok1', department_path: '计算机学院/软件系', rpm: 50, tpm: 1000000 }),
				resultRow({ row: 3, username: 'bad', status: 'failed', error: '账号已存在' }),
				resultRow({ row: 4, username: 'ok2', status: 'existing' }),
			])
		);

		const [sheet] = await parseXlsx(bytes);

		assert.deepEqual(sheet.rows[0], [
			'登录账号',
			'初始密码',
			'姓名',
			'邮箱',
			'部门路径',
			'RPM',
			'TPM',
			'用户身份',
			'结果',
		]);
		// 错误行（原第 3 行）排第一
		assert.equal(sheet.rows[1][0], 'bad');
		assert.equal(sheet.rows[1][8], '失败：账号已存在');
		// 成功后按原行号
		assert.equal(sheet.rows[2][0], 'ok1');
		assert.equal(sheet.rows[2][4], '计算机学院/软件系');
		assert.equal(sheet.rows[2][5], '50');
		assert.equal(sheet.rows[2][8], '创建成功');
		assert.equal(sheet.rows[3][0], 'ok2');
		assert.equal(sheet.rows[3][8], '已存在（仅更新资料与部门）');
		// 口令永不回显（第二列）
		assert.equal(sheet.rows[1][1], '');
		assert.equal(sheet.rows[2][1], '');
	});

	it('第二张表带汇总，方便直接归档', async () => {
		const bytes = buildImportResultWorkbook(
			jobOf([resultRow({ row: 2 }), resultRow({ row: 3, status: 'failed', error: 'x' })])
		);

		const sheets = await parseXlsx(bytes);
		const note = sheets.find((sheet) => sheet.name === '说明');
		assert.ok(note);
		const flat = note!.rows.map((cells) => cells.join('=')).join('\n');
		assert.match(flat, /文件名=users\.xlsx/);
		assert.match(flat, /失败=1/);
		assert.match(flat, /初始密码不会写入数据库/);
	});

	it('结果文件名用中文 + 时间戳，另给 ASCII 兜底名', () => {
		const job = jobOf([resultRow({ row: 2 })]);

		assert.equal(importResultFileName(job), '导入结果-20261211-100000-job-1.xlsx');
		assert.equal(importResultFileFallback(job), 'import-result-job-1.xlsx');
	});
});
