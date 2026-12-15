/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 导入表列约定：只认列名不认顺序、空账号行跳过、缺 username 列整批拒绝。
 * 模板本身也要能被同一套 `rowsFromSheet` 读回来（第二行只有默认 RPM/TPM）。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildImportTemplateSheets, rowsFromSheet, TEMPLATE_SHEET_NAME } from './users-import';

describe('rowsFromSheet', () => {
	it('按列名映射，列顺序打乱也认', () => {
		const rows = rowsFromSheet({
			name: 't',
			rows: [
				['tpm', 'username', 'rpm'],
				['1000000', 'zhangsan', '50'],
			],
		});

		assert.deepEqual(rows, [
			{
				row: 2,
				username: 'zhangsan',
				name: '',
				email: '',
				department_path: '',
				initial_password: '',
				rpm: '50',
				tpm: '1000000',
				user_type: '',
			},
		]);
	});

	it('账号为空且只有默认 RPM/TPM 的行跳过（模板预填行）', () => {
		const rows = rowsFromSheet({
			name: 't',
			rows: [
				['username', 'rpm', 'tpm'],
				['', '50', '1000000'],
				['lisi', '10', ''],
			],
		});

		assert.equal(rows.length, 1);
		assert.deepEqual(rows[0], {
			row: 3,
			username: 'lisi',
			name: '',
			email: '',
			department_path: '',
			initial_password: '',
			rpm: '10',
			tpm: '',
			user_type: '',
		});
	});

	it('账号为空但填了别的字段时保留该行（交给校验报「账号不能为空」）', () => {
		const rows = rowsFromSheet({
			name: 't',
			rows: [
				['username', 'name', 'rpm'],
				['', '张三', '50'],
			],
		});

		assert.equal(rows.length, 1);
		assert.equal(rows[0].username, '');
		assert.equal(rows[0].name, '张三');
		assert.equal(rows[0].row, 2);
	});

	it('行号按 Excel 里的实际位置算（含表头前的空行）', () => {
		const rows = rowsFromSheet({
			name: 't',
			rows: [[], [], ['username'], ['a'], ['b']],
		});

		assert.deepEqual(
			rows.map((row) => row.row),
			[4, 5]
		);
	});

	it('识别中文表头与大小写/空格变体', () => {
		const rows = rowsFromSheet({
			name: 't',
			rows: [
				[' 用户名 ', '姓名', 'RPM'],
				['wangwu', '王五', '20'],
			],
		});

		assert.equal(rows[0].username, 'wangwu');
		assert.equal(rows[0].name, '王五');
		assert.equal(rows[0].rpm, '20');
	});

	it('新模板的中文表头（登录账号）与旧英文表头都能认', () => {
		const cn = rowsFromSheet({
			name: 't',
			rows: [
				['登录账号', '姓名', '部门路径', 'RPM'],
				['cn1', '张三', '信息学院/软件系', '10'],
			],
		});
		assert.equal(cn[0].username, 'cn1');
		assert.equal(cn[0].department_path, '信息学院/软件系');
		assert.equal(cn[0].rpm, '10');

		const en = rowsFromSheet({
			name: 't',
			rows: [
				['username', 'department_path'],
				['en1', '信息学院'],
			],
		});
		assert.equal(en[0].username, 'en1');

		// 改文案前的中文表头（初始口令）仍要能读，老文件不用重填
		const legacyCn = rowsFromSheet({
			name: 't',
			rows: [
				['登录账号', '初始口令'],
				['old1', 'Abc12345'],
			],
		});
		assert.equal(legacyCn[0].initial_password, 'Abc12345');
	});

	it('缺 username 列时整批拒绝（不猜哪一列是账号）', () => {
		assert.throws(
			() => rowsFromSheet({ name: 't', rows: [['name', 'email'], ['张三', 'a@b.c']] }),
			/缺少 username/,
		);
	});

	it('空表给出可读错误', () => {
		assert.throws(() => rowsFromSheet({ name: 't', rows: [] }), /表格是空的/);
	});
});

describe('buildImportTemplateSheets', () => {
	it('第一张表是中文表头 + 一行预填默认 RPM/TPM 的空账号行', () => {
		const [sheet] = buildImportTemplateSheets({ rpm: 50, tpm: 1000000, budgetMax: 100, budgetPeriod: 'monthly' });

		assert.equal(sheet.name, TEMPLATE_SHEET_NAME);
		assert.deepEqual(sheet.rows[0], ['登录账号', '初始密码', '姓名', '邮箱', '部门路径', 'RPM', 'TPM', '用户身份']);
		assert.deepEqual(sheet.rows[1], ['', '', '', '', '', 50, 1000000, '']);
	});

	it('门户没配默认值时留空格子，而不是写 0', () => {
		const [sheet] = buildImportTemplateSheets({ rpm: null, tpm: null, budgetMax: null, budgetPeriod: null });
		assert.deepEqual(sheet.rows[1], ['', '', '', '', '', null, null, '']);
	});

	it('模板自身能被 rowsFromSheet 读回（预填行不产生导入行）', () => {
		const [sheet] = buildImportTemplateSheets({ rpm: 50, tpm: 1000000, budgetMax: 100, budgetPeriod: 'monthly' });
		const rows = rowsFromSheet({ name: sheet.name, rows: sheet.rows as string[][] });

		assert.deepEqual(rows, []);
	});
});
