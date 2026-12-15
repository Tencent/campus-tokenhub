/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 用户导入表（xlsx）的列约定与模板生成。
 *
 * 导入只认列名，不认列顺序：管理员把列拖乱、多插几列都不影响；
 * 缺 `username` 列才拒绝（整批无法定位）。
 *
 * RPM / TPM 与门户「开户默认限流」同一含义，模板第二行按当前默认值预填。
 * 那一行账号是空的，导入时会被直接跳过——管理员既可以删掉它，也可以在它上面
 * 直接填账号沿用默认值。
 */

import type { ParsedSheet, XlsxSheet } from './xlsx';

export const IMPORT_COLUMNS = [
	'username',
	// 口令紧跟账号：这两列是管理员成对填写的，隔开容易填错行
	'initial_password',
	'name',
	'email',
	'department_path',
	'rpm',
	'tpm',
	'user_type',
] as const;

export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

/**
 * 模板 / 结果文件里的表头文案（中文）。
 *
 * 内部字段名保持英文（`username` 等）；表头单独给一份中文，
 * 是因为「username」这类名字管理员看不出哪列是登录账号。导入时按**列名**映射，
 * 中文表头与旧英文表头都能认（见 `HEADER_ALIASES`），旧模板不用重下。
 */
export const IMPORT_COLUMN_LABELS: Record<ImportColumn, string> = {
	username: '登录账号',
	initial_password: '初始密码',
	name: '姓名',
	email: '邮箱',
	department_path: '部门路径',
	rpm: 'RPM',
	tpm: 'TPM',
	user_type: '用户身份',
};

/** 模板与结果文件的表头（顺序与 `IMPORT_COLUMNS` 一致）。 */
export const IMPORT_HEADERS: readonly string[] = IMPORT_COLUMNS.map(
	(column) => IMPORT_COLUMN_LABELS[column]
);

/** 账号 + 口令以外都是可选的；rpm / tpm 保持原始文本，由校验模块逐行处理。 */
export type ImportRow = {
	/** 原 Excel 行号（1 基）：报错与结果文件都按它定位 */
	row: number;
	username: string;
	name?: string | null;
	email?: string | null;
	department_path?: string | null;
	initial_password?: string | null;
	rpm?: string | null;
	tpm?: string | null;
	user_type?: string | null;
};

/** 列名别名：大小写、空格、下划线都不敏感；中文与旧英文表头都认。 */
const HEADER_ALIASES: Record<string, ImportColumn> = {
	username: 'username',
	user: 'username',
	account: 'username',
	账号: 'username',
	登录账号: 'username',
	用户名: 'username',
	name: 'name',
	姓名: 'name',
	email: 'email',
	mail: 'email',
	邮箱: 'email',
	department_path: 'department_path',
	department: 'department_path',
	dept: 'department_path',
	部门: 'department_path',
	部门路径: 'department_path',
	initial_password: 'initial_password',
	password: 'initial_password',
	口令: 'initial_password',
	初始口令: 'initial_password',
	初始密码: 'initial_password',
	rpm: 'rpm',
	rate_limit_rpm: 'rpm',
	tpm: 'tpm',
	user_type: 'user_type',
	用户身份: 'user_type',
	rate_limit_tpm: 'tpm',
};

function normalizeHeader(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/[\s-]+/g, '_');
}

function columnOf(header: string): ImportColumn | null {
	const normalized = normalizeHeader(header);
	return HEADER_ALIASES[normalized] ?? null;
}

function isEmptyRow(cells: string[]): boolean {
	return cells.every((cell) => !cell.trim());
}

/**
 * 把一张表读成导入行。第一行非空行当表头，其余行逐个映射。
 *
 * 两类行跳过（都不算错误）：
 * - 整行为空；
 * - 账号为空，且姓名/邮箱/部门/口令都没填——模板里预填默认 RPM/TPM 的那一行就是这种，
 *   它只是「默认值提示」，不该被当成填错。
 * 账号为空但填了别的字段，属于真填错，必须留给校验模块报出来。
 */
export function rowsFromSheet(sheet: ParsedSheet): ImportRow[] {
	const rows = sheet.rows.map((cells) => cells.map((cell) => String(cell ?? '').trim()));
	const headerIndex = rows.findIndex((cells) => !isEmptyRow(cells));
	if (headerIndex < 0) throw new Error('表格是空的：请在模板里填写账号后重试');

	const header = rows[headerIndex].map(columnOf);
	if (!header.includes('username')) {
		throw new Error('缺少 username（账号）列：请使用导入模板，或把首行表头改成模板里的列名');
	}

	const result: ImportRow[] = [];
	rows.slice(headerIndex + 1).forEach((cells, offset) => {
		if (isEmptyRow(cells)) return;
		const row: Record<string, string> = {};
		header.forEach((column, index) => {
			if (column) row[column] = cells[index] ?? '';
		});
		const hasContent =
			Boolean(row.user_type) || Boolean(row.name) || Boolean(row.email) || Boolean(row.department_path) || Boolean(row.initial_password);
		if (!row.username && !hasContent) return;
		result.push({
			row: headerIndex + 2 + offset,
			username: row.username ?? '',
			name: row.name ?? '',
			email: row.email ?? '',
			department_path: row.department_path ?? '',
			initial_password: row.initial_password ?? '',
			rpm: row.rpm ?? '',
			tpm: row.tpm ?? '',
			user_type: row.user_type ?? '',
		});
	});
	return result;
}

export type ImportTemplateDefaults = {
	rpm: number | null;
	tpm: number | null;
	/** 开户默认额度（元）；null 表示门户未配置 */
	budgetMax: number | null;
	/** 开户默认额度的重置周期；null 视为不重置 */
	budgetPeriod: 'none' | 'daily' | 'weekly' | 'monthly' | null;
};

const BUDGET_PERIOD_LABEL: Record<'none' | 'daily' | 'weekly' | 'monthly', string> = {
	none: '不重置',
	daily: '每日重置',
	weekly: '每周重置',
	monthly: '每月重置',
};

export const TEMPLATE_SHEET_NAME = '用户导入';
export const TEMPLATE_GUIDE_SHEET_NAME = '填写说明';

/**
 * 生成模板：第一张表是「表头 + 一行预填了默认 RPM/TPM 的空账号行」，
 * 第二张表写清楚每一列的规则，避免管理员拿着模板还要回来翻文档。
 */
export function buildImportTemplateSheets(defaults: ImportTemplateDefaults): XlsxSheet[] {
	const guide: string[][] = [
		['列名', '必填', '说明'],
		['登录账号', '是', '登录用的账号；同一账号重复导入只更新资料与部门，不覆盖口令'],
		['初始密码', '否', '8–128 位、至少两类字符、不能与账号相同；留空则不建本地密码'],
		['姓名', '否', '姓名；导入时仅在库里为空时补写，不覆盖管理员改过的值'],
		['邮箱', '否', '邮箱；留空自动按「账号@school.local」生成'],
		['部门路径', '否', '半角 / 分隔的层级，从学校节点下的第一级开始写，如「计算机学院/软件系」；不必写学校名称（写了会自动忽略），逐级按名称复用或新建，留空则归属学校节点'],
		['RPM', '否', '每分钟请求数上限；填 0 表示禁止调用。留空时新用户沿用门户「开户默认 RPM」，已有用户不修改'],
		['用户身份', '否', '教师或学生（teacher / student）。留空时新增用户默认为学生，已有用户不变。手动设置和登录同步的身份优先。'],
		['TPM', '否', '每分钟 token 吞吐上限；填 0 表示禁止调用。留空时新用户沿用门户「开户默认 TPM」，已有用户不修改'],
		[],
		['说明', '', '账号为空的行会被忽略（本模板第二行就是按门户默认值预填的空账号行，可直接填账号沿用默认值）'],
		['说明', '', '新用户（含导入）的额度取自门户「设置 → 额度与限流」的开户默认额度；已有用户的额度与口令都不受导入影响'],
		['说明', '', '单次最多 500 行；只读取第一个工作表'],
		['说明', '', '旧模板的英文表头（username / initial_password / name / email / department_path）仍然可用'],
		[
			'当前门户默认值',
			'',
			`RPM ${defaults.rpm ?? '（未配置）'} / TPM ${defaults.tpm ?? '（未配置）'} / ` +
				`额度 ${defaults.budgetMax ?? '（未配置）'} 元（${BUDGET_PERIOD_LABEL[defaults.budgetPeriod ?? 'none']}）`,
		],
	];

	return [
		{
			name: TEMPLATE_SHEET_NAME,
			// 前两列是「登录账号 / 初始密码」，一起给足宽度，避免中文表头被截断
			columnWidths: [16, 16, 12, 26, 32, 10, 12, 14],
			validation: { range: 'H2:H501', choices: ['教师', '学生'] },
			rows: [[...IMPORT_HEADERS], ['', '', '', '', '', defaults.rpm, defaults.tpm, '']],
		},
		{ name: TEMPLATE_GUIDE_SHEET_NAME, columnWidths: [16, 8, 80], rows: guide },
	];
}
