/**
 * 部门路径纯函数。
 *
 * 路径格式：`学院/系/教研室`，根节点用空串表示。
 * 这里只做字符串层面的校验与拼接，不访问数据库；服务端仓储负责落库。
 */

export const MAX_DEPARTMENT_DEPTH = 8;
export const MAX_DEPARTMENT_SEGMENT_LENGTH = 32;

export type DepartmentPathResult =
	| { ok: true; segments: string[]; path: string }
	| { ok: false; error: string };

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const FORBIDDEN_CHARS = /[\\／]/;

function normalizeSegment(raw: string): string {
	return raw.normalize('NFKC').trim();
}

export function normalizeDepartmentPath(input: string): DepartmentPathResult {
	const raw = String(input ?? '').trim();
	if (!raw) return { ok: true, segments: [], path: '' };

	// 只接受 ASCII `/` 作为分隔符；全角斜杠与反斜杠按非法字符处理
	if (FORBIDDEN_CHARS.test(raw)) {
		return { ok: false, error: '部门路径只能使用半角 / 作为分隔符' };
	}
	if (CONTROL_CHARS.test(raw)) {
		return { ok: false, error: '部门路径不能包含控制字符' };
	}

	const withoutEdges = raw
		.replace(/^\/+|\/+$/g, '')
		.replace(/\/+/g, '/');
	if (!withoutEdges) return { ok: true, segments: [], path: '' };

	const parts = withoutEdges.split('/');
	if (parts.some((part) => part.trim() === '')) {
		return { ok: false, error: '部门路径不能包含空层级' };
	}
	if (parts.length > MAX_DEPARTMENT_DEPTH) {
		return { ok: false, error: `部门层级不能超过 ${MAX_DEPARTMENT_DEPTH} 级` };
	}

	const segments: string[] = [];
	for (const part of parts) {
		const segment = normalizeSegment(part);
		if (segment === '.' || segment === '..') {
			return { ok: false, error: '部门名称不能是 . 或 ..' };
		}
		if (Array.from(segment).length > MAX_DEPARTMENT_SEGMENT_LENGTH) {
			return {
				ok: false,
				error: `部门名称不能超过 ${MAX_DEPARTMENT_SEGMENT_LENGTH} 个字符`,
			};
		}
		segments.push(segment);
	}

	return { ok: true, segments, path: segments.join('/') };
}

/** 拼接父子路径；父路径为空时直接返回子名称。 */
export function childPath(parentPath: string, name: string): string {
	const parent = parentPath.replace(/\/+$/, '');
	return parent ? `${parent}/${name}` : name;
}

/** 改名只替换最后一段；根节点改名不改变 path。 */
export function renameDepartmentPath(nodePath: string, newName: string): string {
	if (!nodePath) return '';
	const segments = nodePath.split('/');
	segments[segments.length - 1] = newName;
	return segments.join('/');
}

/** 移动到新父级后重建路径；根节点不允许移动，由调用方校验。 */
export function moveDepartmentPath(
	_oldPath: string,
	newParentPath: string,
	name: string
): string {
	return childPath(newParentPath, name);
}

/** 替换子树路径前缀；oldPrefix 为空表示根，根改名不触碰 path。 */
export function replacePathPrefix(path: string, oldPrefix: string, newPrefix: string): string {
	if (!oldPrefix) return path;
	if (path === oldPrefix) return newPrefix;
	if (path.startsWith(`${oldPrefix}/`)) {
		return `${newPrefix}${path.slice(oldPrefix.length)}`;
	}
	return path;
}

/** candidate 是否位于 ancestor 的子树下（不含 ancestor 自身）。 */
export function isDescendantPath(candidate: string, ancestor: string): boolean {
	if (!ancestor) return candidate !== '';
	return candidate.startsWith(`${ancestor}/`);
}
