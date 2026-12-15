/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 导入行的静态校验（不碰数据库，纯函数）。
 *
 * 预览、导入、结果文件三条路径共用这里，保证「预览说没问题」=「导入时不会再因为格式被拒」。
 * 只在写入阶段才会失败的情况（并发抢同一个账号、建部门时的唯一键冲突）不在这里判，
 * 由导入结果逐行回报。
 *
 * 部门路径走部门模块的同一套规则：半角 `/` 分层，逐级按名称复用或新建
 * （`resolveOrCreateDepartmentPath`），这里只做规范化与合法性检查。
 */

import { normalizeDepartmentPath } from './departments/path';
import { stripRootSegment } from './departments/tree';
import { normalizeUsername } from './local-auth/credentials-store';
import { validateInitialPassword } from './services/admin/local-users-service';
import type { ImportRow } from './users-import';

/** 单次导入上限：超过就请分批，避免一次请求把连接占满 */
export const MAX_IMPORT_ROWS = 500;

export type ImportIssueField =
	| 'username'
	| 'duplicate'
	| 'email'
	| 'department_path'
	| 'initial_password'
	| 'rpm'
	| 'user_type'
	| 'tpm';

export type ImportRowIssue = {
	field: ImportIssueField;
	message: string;
};

export type ValidatedImportRow = {
	/** 原 Excel 行号（1 基） */
	row: number;
	/** 原样账号（trim 后），用于报错与结果文件展示 */
	username: string;
	/** 归一后的账号（小写）；账号非法时为空串 */
	normalizedUsername: string;
	name: string;
	email: string;
	/** 规范化后的部门路径（半角斜线、去空白）；非法时为原值 */
	department_path: string;
	hasPassword: boolean;
	/** 仅内存流转，**不落库**（见 import-jobs-store 的口令约束） */
	initial_password?: string;
	rpm: number | null;
	tpm: number | null;
	user_type?: 'student' | 'teacher';
	issues: ImportRowIssue[];
	ok: boolean;
};

export type ImportValidationSummary = {
	total: number;
	valid: number;
	invalid: number;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 限流单元格：空 = 不改（`null`），非负整数照写，其余报错。 */
function readLimit(value: string | null | undefined, label: 'RPM' | 'TPM'): {
	value: number | null;
	issue?: ImportRowIssue;
} {
	const text = String(value ?? '').trim();
	if (!text) return { value: null };
	if (!/^\d+$/.test(text)) {
		return {
			value: null,
			issue: { field: label === 'RPM' ? 'rpm' : 'tpm', message: `${label} 必须是非负整数（留空表示不修改）` },
		};
	}
	const parsed = Number(text);
	if (!Number.isSafeInteger(parsed)) {
		return {
			value: null,
			issue: { field: label === 'RPM' ? 'rpm' : 'tpm', message: `${label} 超出可表示范围` },
		};
	}
	return { value: parsed };
}

export type ImportValidationOptions = {
	/**
	 * 学校根节点的别名（库里的根节点名、门户配置的学校名称）。
	 * 路径第一级写成学校节点时自动剥掉：部门固定挂在学校节点下面，这一级不需要用户填写。
	 */
	rootAliases?: readonly string[];
};

/**
 * 逐行校验。返回的行顺序与输入一致（结果文件的排序由 `sortResultRows` 负责）。
 */
export function validateImportRows(
	rows: readonly ImportRow[],
	options: ImportValidationOptions = {}
): {
	rows: ValidatedImportRow[];
	summary: ImportValidationSummary;
} {
	const rootAliases = options.rootAliases ?? [];
	const seen = new Map<string, number>();
	const validated = rows.map((row) => {
		const issues: ImportRowIssue[] = [];
		const username = String(row.username ?? '').trim();
		let normalizedUsername = '';
		if (!username) {
			// 空账号单独给一句话：落到字符集校验的「只能包含…」会让人以为是写错了字符
			issues.push({ field: 'username', message: '账号不能为空' });
		} else {
			try {
				normalizedUsername = normalizeUsername(username);
			} catch (error) {
				issues.push({
					field: 'username',
					message: error instanceof Error ? error.message : '账号不合法',
				});
			}
		}

		if (normalizedUsername) {
			const previous = seen.get(normalizedUsername);
			if (previous !== undefined) {
				issues.push({ field: 'duplicate', message: `账号与第 ${previous} 行重复` });
			} else {
				seen.set(normalizedUsername, row.row);
			}
		}

		const email = String(row.email ?? '').trim();
		if (email && !EMAIL_PATTERN.test(email)) {
			issues.push({ field: 'email', message: '邮箱格式不正确' });
		}

		const rawDepartment = String(row.department_path ?? '').trim();
		let departmentPath = rawDepartment;
		if (rawDepartment) {
			const normalized = normalizeDepartmentPath(rawDepartment);
			if (normalized.ok) {
				// 学校节点固定是根节点：用户顺手写进第一级时按根处理，不创建同名子部门
				const segments = stripRootSegment(normalized.segments, rootAliases);
				departmentPath = segments.join('/');
			} else {
				issues.push({ field: 'department_path', message: normalized.error });
			}
		}

		const password = String(row.initial_password ?? '');
		const hasPassword = password.length > 0;
		if (hasPassword) {
			try {
				validateInitialPassword(password, normalizedUsername || username);
			} catch (error) {
				issues.push({
					field: 'initial_password',
					message: error instanceof Error ? error.message : '初始密码不合法',
				});
			}
		}

		const rpm = readLimit(row.rpm, 'RPM');
		if (rpm.issue) issues.push(rpm.issue);
		const value = String(row.user_type ?? '').trim().toLowerCase();
		const userType = value === '教师' || value === 'teacher' ? 'teacher'
			: value === '学生' || value === 'student' ? 'student' : undefined;
		if (value && !userType) issues.push({ field: 'user_type', message: '用户身份必须是教师或学生' });
		const tpm = readLimit(row.tpm, 'TPM');
		if (tpm.issue) issues.push(tpm.issue);

		return {
			row: row.row,
			username,
			normalizedUsername,
			name: String(row.name ?? '').trim(),
			email,
			department_path: departmentPath,
			hasPassword,
			initial_password: hasPassword ? password : undefined,
			rpm: rpm.value,
			tpm: tpm.value,
			user_type: userType,
			issues,
			ok: issues.length === 0,
		} satisfies ValidatedImportRow;
	});

	const valid = validated.filter((row) => row.ok).length;
	return {
		rows: validated,
		summary: { total: validated.length, valid, invalid: validated.length - valid },
	};
}

/** 预览行：直接给管理台表格渲染，`issues` 已是可以展示的文案。 */
export type ImportPreviewRow = {
	row: number;
	username: string;
	name: string;
	email: string;
	department_path: string;
	has_password: boolean;
	rpm: number | null;
	tpm: number | null;
	user_type?: 'student' | 'teacher';
	ok: boolean;
	issues: string[];
};

export function toPreviewRows(rows: readonly ValidatedImportRow[]): ImportPreviewRow[] {
	return rows.map((row) => ({
		row: row.row,
		username: row.username,
		name: row.name,
		email: row.email,
		department_path: row.department_path,
		has_password: row.hasPassword,
		rpm: row.rpm,
		tpm: row.tpm,
		user_type: row.user_type,
		ok: row.ok,
		issues: row.issues.map((issue) => issue.message),
	}));
}
