import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	applySchoolRootName,
	buildDepartmentTree,
	canMoveDepartment,
	collectSubtreeRows,
	computeMovePatches,
	computeRenamePatches,
	type DepartmentRow,
} from './tree';

const rows: DepartmentRow[] = [
	{ id: 'root', parentId: null, name: '学校', path: '', sortOrder: 0, userCount: 0 },
	{ id: 'cs', parentId: 'root', name: '计算机学院', path: '计算机学院', sortOrder: 1, userCount: 2 },
	{ id: 'se', parentId: 'cs', name: '软件工程系', path: '计算机学院/软件工程系', sortOrder: 1, userCount: 3 },
	{ id: 'lab', parentId: 'se', name: '实验室', path: '计算机学院/软件工程系/实验室', sortOrder: 1, userCount: 1 },
	{ id: 'fl', parentId: 'root', name: '外国语学院', path: '外国语学院', sortOrder: 2, userCount: 4 },
];

describe('部门树纯逻辑', () => {
	it('按父子关系建树并排序', () => {
		const tree = buildDepartmentTree(rows);
		assert.equal(tree.length, 1);
		assert.equal(tree[0].id, 'root');
		assert.deepEqual(tree[0].children.map((node) => node.id), ['cs', 'fl']);
		assert.equal(tree[0].children[0].children[0].id, 'se');
	});

	it('收集子树包含自身与所有后代', () => {
		assert.deepEqual(
			collectSubtreeRows(rows, 'se').map((row) => row.id).sort(),
			['lab', 'se']
		);
		assert.equal(collectSubtreeRows(rows, 'root').length, rows.length);
		assert.deepEqual(collectSubtreeRows(rows, 'missing'), []);
	});

	it('拒绝把根节点、自身或后代作为移动目标', () => {
		assert.equal(canMoveDepartment(rows, 'root', 'cs').ok, false);
		assert.equal(canMoveDepartment(rows, 'cs', 'cs').ok, false);
		assert.equal(canMoveDepartment(rows, 'cs', 'lab').ok, false);
	});

	it('拒绝移动到不存在的目标或产生同级重名', () => {
		assert.equal(canMoveDepartment(rows, 'cs', 'missing').ok, false);
		const duplicate = [...rows, { id: 'cs2', parentId: 'fl', name: '计算机学院', path: '外国语学院/计算机学院', sortOrder: 1, userCount: 0 }];
		assert.equal(canMoveDepartment(duplicate, 'cs', 'fl').ok, false);
	});

	it('移动部门时同步后代路径', () => {
		const result = computeMovePatches(rows, 'se', 'fl');
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(
			result.patches.map((patch) => [patch.id, patch.path]),
			[
				['se', '外国语学院/软件工程系'],
				['lab', '外国语学院/软件工程系/实验室'],
			]
		);
	});

	it('根节点改名只改 name', () => {
		const result = computeRenamePatches(rows, 'root', '某某大学');
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.patches, [
			{ id: 'root', name: '某某大学', path: '', parentId: null },
		]);
	});

	it('普通节点改名同步后代路径', () => {
		const result = computeRenamePatches(rows, 'se', '软件工程与人工智能系');
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(
			result.patches.map((patch) => [patch.id, patch.path]),
			[
				['se', '计算机学院/软件工程与人工智能系'],
				['lab', '计算机学院/软件工程与人工智能系/实验室'],
			]
		);
	});

	it('同级重名拒绝改名', () => {
		const duplicate = [...rows, { id: 'cs2', parentId: 'root', name: '计算机学院', path: '计算机学院2', sortOrder: 3, userCount: 0 }];
		// 用同名不同 path 的兄弟模拟重名（真实库由唯一索引兜底）
		const result = computeRenamePatches(duplicate, 'fl', '计算机学院');
		assert.equal(result.ok, false);
	});

	it('根节点用学校名称替换迁移占位名', () => {
		const tree = buildDepartmentTree(rows);
		const named = applySchoolRootName(tree, ' 某某大学 ');
		assert.equal(named[0].name, '某某大学');
		// 子节点不受影响
		assert.deepEqual(named[0].children.map((node) => node.name), ['计算机学院', '外国语学院']);
	});

	it('管理员改过的根节点名不被学校名称覆盖', () => {
		const renamed = rows.map((row) => (row.id === 'root' ? { ...row, name: '全校师生' } : row));
		const named = applySchoolRootName(buildDepartmentTree(renamed), '某某大学');
		assert.equal(named[0].name, '全校师生');
	});

	it('门户没配学校名称时保持原样', () => {
		const tree = buildDepartmentTree(rows);
		assert.equal(applySchoolRootName(tree, null)[0].name, '学校');
		assert.equal(applySchoolRootName(tree, '   ')[0].name, '学校');
	});
});
