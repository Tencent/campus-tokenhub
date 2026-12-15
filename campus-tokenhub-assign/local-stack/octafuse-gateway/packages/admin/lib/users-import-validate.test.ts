/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 导入行静态校验：预览与导入共用同一套规则，这里把每条规则钉住。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ImportRow } from './users-import';
import { toPreviewRows, validateImportRows } from './users-import-validate';

function row(partial: Partial<ImportRow> & { row: number }): ImportRow {
	return {
		username: 'zhangsan',
		name: '',
		email: '',
		department_path: '',
		initial_password: '',
		rpm: '',
		tpm: '',
		...partial,
	};
}

describe('validateImportRows', () => {
	it('身份支持中文、英文和旧模板；非法值阻止导入', () => {
		const { rows } = validateImportRows(['教师', 'Student', '', '其他'].map((user_type, i) =>
			row({ row: i + 2, username: 'user' + i, user_type })));
		assert.deepEqual(toPreviewRows(rows).map(item => item.user_type), ['teacher', 'student', undefined, undefined]);
		assert.equal(rows[3].ok, false);
	});
	it('合法行通过，并把部门路径规范化', () => {
		const { rows, summary } = validateImportRows([
			row({ row: 2, department_path: ' 计算机学院 / 软件系 ' }),
		]);

		assert.equal(summary.total, 1);
		assert.equal(summary.valid, 1);
		assert.equal(rows[0].ok, true);
		assert.equal(rows[0].normalizedUsername, 'zhangsan');
		assert.equal(rows[0].department_path, '计算机学院/软件系');
	});

	it('路径第一级写成学校节点时自动剥掉：部门固定挂在根节点下', () => {
		const aliases = ['学校', '腾讯教育演示校'];
		const { rows } = validateImportRows(
			[
				row({ row: 2, department_path: '腾讯教育演示校/计算机学院' }),
				row({ row: 3, username: 'lisi', department_path: '学校/外国语学院' }),
				// 只写了学校节点 = 直接挂在根节点上
				row({ row: 4, username: 'wangwu', department_path: '学校' }),
			],
			{ rootAliases: aliases }
		);

		assert.equal(rows[0].department_path, '计算机学院');
		assert.equal(rows[1].department_path, '外国语学院');
		assert.equal(rows[2].department_path, '');
		assert.equal(rows[2].ok, true);
	});

	it('账号为空 / 含非法字符时报错，且不进重复判定', () => {
		const { rows, summary } = validateImportRows([
			row({ row: 2, username: '' }),
			row({ row: 3, username: '张三' }),
		]);

		assert.equal(summary.invalid, 2);
		assert.match(rows[0].issues[0].message, /账号/);
		assert.match(rows[1].issues[0].message, /账号/);
	});

	it('文件内账号重复：只有后面的行报错', () => {
		const { rows } = validateImportRows([
			row({ row: 2, username: 'lisi' }),
			row({ row: 5, username: 'LiSi' }),
		]);

		assert.equal(rows[0].ok, true);
		assert.equal(rows[1].ok, false);
		assert.match(rows[1].issues[0].message, /第 2 行重复/);
	});

	it('邮箱格式、部门路径、口令、限流逐项报错', () => {
		const { rows } = validateImportRows([
			row({
				row: 2,
				email: 'not-an-email',
				department_path: 'a\\b',
				initial_password: '123',
				rpm: '-1',
				tpm: '10/min',
			}),
		]);

		const messages = rows[0].issues.map((issue) => issue.message).join('|');
		assert.match(messages, /邮箱格式不正确/);
		assert.match(messages, /半角 \//);
		assert.match(messages, /初始密码长度/);
		assert.match(messages, /RPM 必须是非负整数/);
		assert.match(messages, /TPM 必须是非负整数/);
		assert.equal(rows[0].ok, false);
	});

	it('口令与账号相同会被拦下', () => {
		const { rows } = validateImportRows([
			row({ row: 2, username: 'zhangsan', initial_password: 'ZhangSan' }),
		]);

		assert.equal(rows[0].ok, false);
		assert.match(rows[0].issues[0].message, /不能与账号相同/);
	});

	it('限流留空表示不修改（null），填 0 保留为 0', () => {
		const { rows } = validateImportRows([
			row({ row: 2, rpm: '', tpm: '0' }),
		]);

		assert.equal(rows[0].ok, true);
		assert.equal(rows[0].rpm, null);
		assert.equal(rows[0].tpm, 0);
	});

	it('口令只在内存里，预览行只给 has_password', () => {
		const { rows } = validateImportRows([
			row({ row: 2, initial_password: 'Abc12345' }),
		]);

		assert.equal(rows[0].initial_password, 'Abc12345');
		const preview = toPreviewRows(rows);
		assert.equal(preview[0].has_password, true);
		assert.equal('initial_password' in preview[0], false);
	});

	it('汇总按行统计', () => {
		const { summary } = validateImportRows([
			row({ row: 2 }),
			row({ row: 3, username: 'lisi' }),
			row({ row: 4, username: 'bad name' }),
		]);

		assert.deepEqual(summary, { total: 3, valid: 2, invalid: 1 });
	});
});
