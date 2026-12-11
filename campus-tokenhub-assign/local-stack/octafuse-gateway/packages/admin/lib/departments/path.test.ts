import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	MAX_DEPARTMENT_DEPTH,
	MAX_DEPARTMENT_SEGMENT_LENGTH,
	childPath,
	isDescendantPath,
	moveDepartmentPath,
	normalizeDepartmentPath,
	renameDepartmentPath,
	replacePathPrefix,
} from './path';

describe('部门路径解析', () => {
	it('拆分正常路径', () => {
		const result = normalizeDepartmentPath('计算机学院/软件工程系');
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.segments, ['计算机学院', '软件工程系']);
		assert.equal(result.path, '计算机学院/软件工程系');
	});

	it('空串与空白表示根节点', () => {
		for (const raw of ['', '   ', '/', '///']) {
			const result = normalizeDepartmentPath(raw);
			assert.equal(result.ok, true);
			if (!result.ok) continue;
			assert.deepEqual(result.segments, []);
			assert.equal(result.path, '');
		}
	});

	it('归一化首尾与重复斜杠、NFKC 与空白', () => {
		const result = normalizeDepartmentPath(' /计算机学院//软件工程系/ ');
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.equal(result.path, '计算机学院/软件工程系');

		const fullWidth = normalizeDepartmentPath('计算机学院／软件工程系');
		assert.equal(fullWidth.ok, false, '全角斜杠不是分隔符，应拒绝或按普通字符处理');
	});

	it('拒绝控制字符与反斜杠', () => {
		for (const raw of ['计算机学院/\u0000', '计算机学院\\软件工程系']) {
			assert.equal(normalizeDepartmentPath(raw).ok, false, raw);
		}
	});

	it('拒绝 . 与 .. 段', () => {
		assert.equal(normalizeDepartmentPath('计算机学院/../软件工程系').ok, false);
		assert.equal(normalizeDepartmentPath('计算机学院/./软件工程系').ok, false);
	});

	it('限制层级与段长度', () => {
		const tooDeep = Array.from({ length: MAX_DEPARTMENT_DEPTH + 1 }, (_, i) => `d${i}`).join('/');
		assert.equal(normalizeDepartmentPath(tooDeep).ok, false);
		const tooLong = 'a'.repeat(MAX_DEPARTMENT_SEGMENT_LENGTH + 1);
		assert.equal(normalizeDepartmentPath(tooLong).ok, false);
		const maxDepth = Array.from({ length: MAX_DEPARTMENT_DEPTH }, (_, i) => `d${i}`).join('/');
		assert.equal(normalizeDepartmentPath(maxDepth).ok, true);
	});

	it('拼接子路径', () => {
		assert.equal(childPath('', '计算机学院'), '计算机学院');
		assert.equal(childPath('计算机学院', '软件工程系'), '计算机学院/软件工程系');
		assert.equal(childPath('计算机学院/', '软件工程系'), '计算机学院/软件工程系');
	});

	it('改名只改最后一段，根节点改名不改 path', () => {
		assert.equal(
			renameDepartmentPath('计算机学院/软件工程系', '软件工程与人工智能系'),
			'计算机学院/软件工程与人工智能系'
		);
		assert.equal(renameDepartmentPath('', '新学校名'), '');
	});

	it('移动部门重建路径', () => {
		assert.equal(
			moveDepartmentPath('计算机学院/软件工程系', '信息学院', '软件工程系'),
			'信息学院/软件工程系'
		);
		assert.equal(moveDepartmentPath('计算机学院', '', '计算机学院'), '计算机学院');
	});

	it('替换子树路径前缀', () => {
		assert.equal(
			replacePathPrefix('计算机学院/软件工程系/教研室', '计算机学院/软件工程系', '信息学院/软件工程系'),
			'信息学院/软件工程系/教研室'
		);
		assert.equal(replacePathPrefix('计算机学院', '计算机学院', '信息学院'), '信息学院');
		assert.equal(replacePathPrefix('外国语学院', '计算机学院', '信息学院'), '外国语学院');
	});

	it('判断后代关系', () => {
		assert.equal(isDescendantPath('计算机学院/软件工程系', '计算机学院'), true);
		assert.equal(isDescendantPath('计算机学院', '计算机学院'), false);
		assert.equal(isDescendantPath('计算机学院', ''), true);
		assert.equal(isDescendantPath('外国语学院', '计算机学院'), false);
	});
});
