/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * `lib/xlsx.ts` 的读写契约。
 *
 * 两个方向都要成立：模板能写出来给 Excel 打开，Excel/WPS 存回来的文件能读回同样的文本。
 * 后者用一份「Excel 真实产出形状」的样本固定住：sharedStrings + 空单元格 + 数字。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildXlsx, buildZipArchive, parseXlsx } from './xlsx';

const utf8 = new TextEncoder();

function entry(name: string, xml: string) {
	return { name, data: utf8.encode(xml) };
}

describe('buildXlsx / parseXlsx', () => {
	it('写出去的文件能原样读回来（多表、数字、中文）', async () => {
		const bytes = buildXlsx([
			{
				name: '用户导入',
				columnWidths: [18, 14],
				rows: [
					['username', 'rpm', 'tpm'],
					['张三', 50, 1000000],
					['', '', ''],
				],
			},
			{ name: '填写说明', rows: [['说明', '账号为空的行会被忽略']] },
		]);

		const sheets = await parseXlsx(bytes);

		assert.equal(sheets.length, 2);
		assert.equal(sheets[0].name, '用户导入');
		// 全空行在 xlsx 里就是一个没有单元格的 <row/>，读回来是空数组；行号不丢
		assert.deepEqual(sheets[0].rows, [
			['username', 'rpm', 'tpm'],
			['张三', '50', '1000000'],
			[],
		]);
		assert.equal(sheets[1].name, '填写说明');
		assert.deepEqual(sheets[1].rows, [['说明', '账号为空的行会被忽略']]);
	});

	it('读得懂 Excel 真实产出的 sharedStrings + 稀疏单元格', async () => {
		const workbook =
			'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
			'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
			'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
			'<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>';
		const rels =
			'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
			'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
			'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
			'</Relationships>';
		const sharedStrings =
			'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
			'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
			'<si><t>username</t></si><si><t>部门 A &amp; B</t></si></sst>';
		const worksheet =
			'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
			'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
			'<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
			'<row r="2"><c r="A2" t="inlineStr"><is><t>lisi</t></is></c><c r="B2"><v>42</v></c></row>' +
			'<row r="4"><c r="A4" t="s"><v>0</v></c></row>' +
			'</sheetData></worksheet>';

		const bytes = buildZipArchive([
			entry('xl/workbook.xml', workbook),
			entry('xl/_rels/workbook.xml.rels', rels),
			entry('xl/sharedStrings.xml', sharedStrings),
			entry('xl/worksheets/sheet1.xml', worksheet),
		]);

		const sheets = await parseXlsx(bytes);

		assert.deepEqual(sheets[0].rows, [
			['username', '', '部门 A & B'],
			['lisi', '42'],
			[],
			['username'],
		]);
	});

	it('不是 xlsx 时给出可读错误（不抛底层异常）', async () => {
		await assert.rejects(() => parseXlsx(utf8.encode('not a zip')), /ZIP/);
	});
});
