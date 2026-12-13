/**
 * 部门树纯逻辑：建树、取子树、改名/移动的路径更新、防环校验。
 *
 * 不访问数据库；Postgres 仓储与后台接口都复用这里的规则。
 */

import {
	childPath,
	isDescendantPath,
	MAX_DEPARTMENT_DEPTH,
	normalizeDepartmentPath,
} from './path';

export type DepartmentRow = {
	id: string;
	parentId: string | null;
	name: string;
	path: string;
	sortOrder: number;
	userCount: number;
};

export type DepartmentTreeNode = DepartmentRow & {
	children: DepartmentTreeNode[];
};

export type DepartmentPatch = {
	id: string;
	name: string;
	path: string;
	parentId: string | null;
};

export type MoveCheck =
	| { ok: true; newPath: string; newParentPath: string }
	| { ok: false; error: string };

export function buildDepartmentTree(rows: readonly DepartmentRow[]): DepartmentTreeNode[] {
	const nodes = new Map<string, DepartmentTreeNode>();
	for (const row of rows) {
		nodes.set(row.id, { ...row, children: [] });
	}
	const roots: DepartmentTreeNode[] = [];
	for (const node of nodes.values()) {
		if (!node.parentId || !nodes.has(node.parentId)) {
			roots.push(node);
			continue;
		}
		nodes.get(node.parentId)!.children.push(node);
	}
	const sort = (list: DepartmentTreeNode[]) => {
		list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN'));
		for (const node of list) sort(node.children);
	};
	sort(roots);
	return roots;
}

/** 迁移脚本建根节点时写的占位名。 */
export const ROOT_PLACEHOLDER_NAME = '学校';

/**
 * 根节点语义上就是「这所学校」：门户配了学校名称时用它替换占位名。
 * 管理员把根节点改成别的名字后不再覆盖（尊重后台维护的名称）。
 */
export function applySchoolRootName(
	tree: DepartmentTreeNode[],
	schoolName: string | null
): DepartmentTreeNode[] {
	const name = schoolName?.trim();
	if (!name) return tree;
	return tree.map((node) =>
		node.id === 'root' && (!node.name.trim() || node.name.trim() === ROOT_PLACEHOLDER_NAME)
			? { ...node, name }
			: node
	);
}

/**
 * 去掉路径第一级里的根节点名：学校节点固定是根节点，不需要用户填写。
 * `aliases` 同时包含库里的根节点名与门户配置的学校名称（见 `readDepartmentRootAliases`）。
 */
export function stripRootSegment(
	segments: readonly string[],
	aliases: readonly string[]
): string[] {
	if (segments.length === 0 || aliases.length === 0) return [...segments];
	const head = segments[0].trim();
	return aliases.includes(head) ? segments.slice(1) : [...segments];
}

export function collectSubtreeRows(
	rows: readonly DepartmentRow[],
	departmentId: string
): DepartmentRow[] {
	const target = rows.find((row) => row.id === departmentId);
	if (!target) return [];
	return rows.filter(
		(row) => row.id === departmentId || isDescendantPath(row.path, target.path)
	);
}

export function canMoveDepartment(
	rows: readonly DepartmentRow[],
	departmentId: string,
	newParentId: string | null
): MoveCheck {
	const node = rows.find((row) => row.id === departmentId);
	if (!node) return { ok: false, error: '部门不存在' };
	if (node.id === 'root' || !node.path) return { ok: false, error: '根节点不能移动' };
	if (!newParentId) return { ok: false, error: '根节点下不能直接挂子部门' };
	if (newParentId === departmentId) return { ok: false, error: '不能移动到自身' };

	const newParent = rows.find((row) => row.id === newParentId);
	if (!newParent) return { ok: false, error: '目标部门不存在' };
	if (isDescendantPath(newParent.path, node.path)) {
		return { ok: false, error: '不能移动到自己的后代节点' };
	}

	const nextPath = childPath(newParent.path, node.name);
	if (normalizeDepartmentPath(nextPath).ok === false) {
		return { ok: false, error: '移动后的路径不合法' };
	}
	if (nextPath.split('/').length > MAX_DEPARTMENT_DEPTH) {
		return { ok: false, error: `移动后超过 ${MAX_DEPARTMENT_DEPTH} 级` };
	}

	const conflict = rows.some(
		(row) =>
			row.id !== node.id &&
			row.parentId === newParentId &&
			row.name.trim() === node.name.trim()
	);
	if (conflict) return { ok: false, error: '目标部门下已有同名部门' };

	return { ok: true, newPath: nextPath, newParentPath: newParent.path };
}

export function computeRenamePatches(
	rows: readonly DepartmentRow[],
	departmentId: string,
	newName: string
): { ok: true; patches: DepartmentPatch[] } | { ok: false; error: string } {
	const node = rows.find((row) => row.id === departmentId);
	if (!node) return { ok: false, error: '部门不存在' };
	const name = newName.trim();
	if (!name) return { ok: false, error: '部门名称不能为空' };

	// 根节点改名只改 name，不动 path
	if (node.id === 'root' || !node.path) {
		return { ok: true, patches: [{ id: node.id, name, path: node.path, parentId: node.parentId }] };
	}

	const nextPath = [...node.path.split('/').slice(0, -1), name].join('/');
	const next = normalizeDepartmentPath(nextPath);
	if (next.ok === false) return { ok: false, error: next.error };

	const conflict = rows.some(
		(row) =>
			row.id !== node.id &&
			row.parentId === node.parentId &&
			row.name.trim() === name
	);
	if (conflict) return { ok: false, error: '同级已存在同名部门' };

	const patches: DepartmentPatch[] = [
		{ id: node.id, name, path: nextPath, parentId: node.parentId },
	];
	for (const row of rows) {
		if (!isDescendantPath(row.path, node.path)) continue;
		patches.push({
			id: row.id,
			name: row.name,
			path: `${nextPath}${row.path.slice(node.path.length)}`,
			parentId: row.parentId,
		});
	}
	return { ok: true, patches };
}

export function computeMovePatches(
	rows: readonly DepartmentRow[],
	departmentId: string,
	newParentId: string | null
): { ok: true; patches: DepartmentPatch[] } | { ok: false; error: string } {
	const check = canMoveDepartment(rows, departmentId, newParentId);
	if (!check.ok) return check;
	const node = rows.find((row) => row.id === departmentId)!;
	const patches: DepartmentPatch[] = [
		{ id: node.id, name: node.name, path: check.newPath, parentId: newParentId },
	];
	for (const row of rows) {
		if (!isDescendantPath(row.path, node.path)) continue;
		patches.push({
			id: row.id,
			name: row.name,
			path: `${check.newPath}${row.path.slice(node.path.length)}`,
			parentId: row.parentId,
		});
	}
	return { ok: true, patches };
}
