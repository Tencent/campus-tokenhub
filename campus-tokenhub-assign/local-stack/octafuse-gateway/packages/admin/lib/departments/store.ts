/**
 * 部门仓储（Postgres-only）。
 *
 * 树规则在 `tree.ts` 的纯函数里；这里只负责事务、advisory lock 与落库。
 * 非 Postgres 驱动直接抛 `feature_unsupported`，与 request-content 的先例一致。
 */

import type { GatewayRepositories } from '@octafuse/core';
import {
	childPath,
	normalizeDepartmentPath,
	type DepartmentPathResult,
} from './path';
import {
	buildDepartmentTree,
	canMoveDepartment,
	computeMovePatches,
	computeRenamePatches,
	stripRootSegment,
	type DepartmentPatch,
	type DepartmentRow,
	type DepartmentTreeNode,
} from './tree';

export type DepartmentSql = {
	unsafe<T = unknown>(query: string, params?: unknown[]): Promise<T>;
	begin<T>(fn: (sql: DepartmentSql) => Promise<T>): Promise<T>;
};

export class DepartmentError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = 'DepartmentError';
		this.code = code;
	}
}

export function departmentSql(repositories: GatewayRepositories): DepartmentSql {
	if (repositories.client.driver !== 'postgres') {
		throw new DepartmentError('feature_unsupported', '当前部署不支持部门管理（仅 Postgres）');
	}
	return repositories.client.raw as unknown as DepartmentSql;
}

function isUniqueViolation(error: unknown): boolean {
	return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
}

function normalizeOrThrow(input: string): string {
	const result: DepartmentPathResult = normalizeDepartmentPath(input);
	if (!result.ok) throw new DepartmentError('invalid_path', result.error);
	return result.path;
}

async function lockDepartments(sql: DepartmentSql): Promise<void> {
	await sql.unsafe('SELECT pg_advisory_xact_lock(hashtext($1))', ['departments:write']);
}

const LIST_SQL = `
  SELECT d.id,
         d.parent_id AS "parentId",
         d.name,
         d.path,
         d.sort_order AS "sortOrder",
         COUNT(ud.user_id)::int AS "userCount"
    FROM departments d
    LEFT JOIN user_departments ud ON ud.department_id = d.id
   GROUP BY d.id, d.parent_id, d.name, d.path, d.sort_order
   ORDER BY d.path
`;

const INSERT_SQL = `
  INSERT INTO departments (id, parent_id, name, path, sort_order)
  VALUES ($1, $2, $3, $4, $5)
  RETURNING id, parent_id AS "parentId", name, path, sort_order AS "sortOrder", 0::int AS "userCount"
`;

const UPDATE_SQL = `
  UPDATE departments
     SET name = $2, parent_id = $3, path = $4, updated_at = NOW()
   WHERE id = $1
`;

export async function listDepartmentRows(sql: DepartmentSql): Promise<DepartmentRow[]> {
	const rows = await sql.unsafe<DepartmentRow[]>(LIST_SQL);
	return rows.map((row) => ({ ...row, userCount: Number(row.userCount ?? 0) }));
}

export async function listDepartmentTree(sql: DepartmentSql): Promise<DepartmentTreeNode[]> {
	return buildDepartmentTree(await listDepartmentRows(sql));
}

function nextSortOrder(rows: readonly DepartmentRow[], parentId: string | null): number {
	const siblings = rows.filter((row) => row.parentId === parentId);
	return siblings.reduce((max, row) => Math.max(max, row.sortOrder), -1) + 1;
}

async function insertAndReturn(
	sql: DepartmentSql,
	rows: DepartmentRow[],
	input: { parentId: string | null; name: string; path: string }
): Promise<DepartmentRow> {
	const row: DepartmentRow = {
		id: globalThis.crypto.randomUUID(),
		parentId: input.parentId,
		name: input.name,
		path: input.path,
		sortOrder: nextSortOrder(rows, input.parentId),
		userCount: 0,
	};
	try {
		const inserted = await sql.unsafe<DepartmentRow[]>(INSERT_SQL, [
			row.id,
			row.parentId,
			row.name,
			row.path,
			row.sortOrder,
		]);
		const result = inserted[0] ?? row;
		const normalized = { ...result, userCount: Number(result.userCount ?? 0) };
		rows.push(normalized);
		return normalized;
	} catch (error) {
		if (isUniqueViolation(error)) {
			throw new DepartmentError('conflict', '同级已存在同名部门');
		}
		throw error;
	}
}

export async function createDepartment(
	sql: DepartmentSql,
	input: { parentId: string | null; name: string }
): Promise<DepartmentRow> {
	const name = input.name.trim();
	if (!name) throw new DepartmentError('invalid_name', '部门名称不能为空');
	return sql.begin(async (tx) => {
		await lockDepartments(tx);
		const rows = await listDepartmentRows(tx);
		const parent = input.parentId
			? rows.find((row) => row.id === input.parentId)
			: rows.find((row) => row.id === 'root');
		if (!parent) throw new DepartmentError('not_found', '父部门不存在');
		const path = normalizeOrThrow(childPath(parent.path, name));
		if (rows.some((row) => row.parentId === parent.id && row.name === name)) {
			throw new DepartmentError('conflict', '同级已存在同名部门');
		}
		return insertAndReturn(tx, rows, { parentId: parent.id, name, path });
	});
}

/**
 * 根节点在界面上可能有两个名字：库里的 `name`（迁移脚本写的占位名）与门户配置的学校名称。
 * 导入部门时用户很容易把其中任意一个当成路径第一级写进去，这里统一当成「根节点」。
 */
export async function readDepartmentRootAliases(sql: DepartmentSql): Promise<string[]> {
	return [...new Set(await listDepartmentRootNames(sql))];
}

async function listDepartmentRootNames(sql: DepartmentSql): Promise<string[]> {
	const aliases: string[] = [];
	try {
		const rows = await sql.unsafe<{ name: string | null }[]>(
			`SELECT name FROM departments WHERE id = 'root'`
		);
		const rootName = typeof rows[0]?.name === 'string' ? rows[0].name.trim() : '';
		if (rootName) aliases.push(rootName);
	} catch {
		// 部门表还没建好时忽略：由调用方后续的建树/建部门逻辑报错
	}
	try {
		const rows = await sql.unsafe<{ school_name: string | null }[]>(
			'SELECT school_name FROM portal.app_config LIMIT 1'
		);
		const schoolName = typeof rows[0]?.school_name === 'string' ? rows[0].school_name.trim() : '';
		if (schoolName) aliases.push(schoolName);
	} catch {
		// 未与门户共库时没有学校名称，只用根节点自己的名字
	}
	return aliases;
}

/**
 * 导入/管理员新增用户时使用：按路径逐级查找，缺级创建。
 * 空路径返回根节点；路径第一级写成学校节点（根节点名 / 门户校名）时自动剥掉，
 * 所有部门都固定挂在根节点下。
 */
export async function resolveOrCreateDepartmentPath(
	sql: DepartmentSql,
	inputPath: string
): Promise<DepartmentRow> {
	const normalized = normalizeDepartmentPath(inputPath);
	if (!normalized.ok) throw new DepartmentError('invalid_path', normalized.error);

	return sql.begin(async (tx) => {
		await lockDepartments(tx);
		const rows = await listDepartmentRows(tx);
		const root = rows.find((row) => row.id === 'root');
		if (!root) throw new DepartmentError('not_found', '学校根部门不存在');
		const segments = stripRootSegment(normalized.segments, await readDepartmentRootAliases(tx));
		if (segments.length === 0) return root;

		let parentId: string | null = root.id;
		let currentPath = '';
		let current: DepartmentRow = root;
		for (const segment of segments) {
			let found = rows.find((row) => row.parentId === parentId && row.name === segment);
			if (!found) {
				found = await insertAndReturn(tx, rows, {
					parentId,
					name: segment,
					path: normalizeOrThrow(childPath(currentPath, segment)),
				});
			}
			current = found;
			parentId = found.id;
			currentPath = found.path;
		}
		return current;
	});
}

/** SSO 登录使用：只匹配现有节点，不自动创建。 */
export async function matchDepartmentPath(
	sql: DepartmentSql,
	inputPath: string
): Promise<DepartmentRow | null> {
	const normalized = normalizeDepartmentPath(inputPath);
	if (!normalized.ok) return null;
	const rows = await listDepartmentRows(sql);
	return rows.find((row) => row.path === normalized.path) ?? null;
}

export async function renameDepartment(
	sql: DepartmentSql,
	departmentId: string,
	newName: string
): Promise<DepartmentRow> {
	return sql.begin(async (tx) => {
		await lockDepartments(tx);
		const rows = await listDepartmentRows(tx);
		const result = computeRenamePatches(rows, departmentId, newName);
		if (!result.ok) throw new DepartmentError('invalid_rename', result.error);
		await applyPatches(tx, result.patches);
		return (await listDepartmentRows(tx)).find((row) => row.id === departmentId)!;
	});
}

export async function moveDepartment(
	sql: DepartmentSql,
	departmentId: string,
	newParentId: string | null
): Promise<DepartmentRow> {
	return sql.begin(async (tx) => {
		await lockDepartments(tx);
		const rows = await listDepartmentRows(tx);
		const check = canMoveDepartment(rows, departmentId, newParentId);
		if (!check.ok) throw new DepartmentError('invalid_move', check.error);
		const result = computeMovePatches(rows, departmentId, newParentId);
		if (!result.ok) throw new DepartmentError('invalid_move', result.error);
		await applyPatches(tx, result.patches);
		return (await listDepartmentRows(tx)).find((row) => row.id === departmentId)!;
	});
}

async function applyPatches(sql: DepartmentSql, patches: readonly DepartmentPatch[]): Promise<void> {
	for (const patch of patches) {
		await sql.unsafe(UPDATE_SQL, [patch.id, patch.name, patch.parentId, patch.path]);
	}
}

export async function deleteDepartment(sql: DepartmentSql, departmentId: string): Promise<void> {
	await sql.begin(async (tx) => {
		await lockDepartments(tx);
		const rows = await listDepartmentRows(tx);
		const node = rows.find((row) => row.id === departmentId);
		if (!node) throw new DepartmentError('not_found', '部门不存在');
		if (node.id === 'root' || !node.path) {
			throw new DepartmentError('root_protected', '根节点不能删除');
		}
		if (rows.some((row) => row.parentId === departmentId)) {
			throw new DepartmentError('has_children', '请先删除子部门');
		}
		if (node.userCount > 0) {
			throw new DepartmentError('has_users', '部门下还有用户，先调整用户部门');
		}
		await tx.unsafe('DELETE FROM departments WHERE id = $1', [departmentId]);
	});
}

export async function assignUserDepartment(
	sql: DepartmentSql,
	input: { userId: string; departmentId: string; source: 'local' | 'sso' | 'admin' }
): Promise<void> {
	const rows = await listDepartmentRows(sql);
	if (!rows.some((row) => row.id === input.departmentId)) {
		throw new DepartmentError('not_found', '部门不存在');
	}
	await sql.unsafe(
		`INSERT INTO user_departments (user_id, department_id, source, updated_at)
		 VALUES ($1, $2, $3, NOW())
		 ON CONFLICT (user_id) DO UPDATE
		   SET department_id = EXCLUDED.department_id,
		       source = EXCLUDED.source,
		       updated_at = NOW()`,
		[input.userId, input.departmentId, input.source]
	);
}

export async function getUserDepartment(
	sql: DepartmentSql,
	userId: string
): Promise<{ departmentId: string; source: string } | null> {
	const rows = await sql.unsafe<{ departmentId: string; source: string }[]>(
		`SELECT department_id AS "departmentId", source
		   FROM user_departments
		  WHERE user_id = $1`,
		[userId]
	);
	return rows[0] ?? null;
}
