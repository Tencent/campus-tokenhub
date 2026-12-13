import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	DepartmentError,
	assignUserDepartment,
	createDepartment,
	deleteDepartment,
	getUserDepartment,
	listDepartmentTree,
	matchDepartmentPath,
	moveDepartment,
	renameDepartment,
	resolveOrCreateDepartmentPath,
	type DepartmentSql,
} from './store';
import type { DepartmentRow } from './tree';

class FakeSql implements DepartmentSql {
	rows: DepartmentRow[] = [
		{ id: 'root', parentId: null, name: '学校', path: '', sortOrder: 0, userCount: 0 },
		{ id: 'cs', parentId: 'root', name: '计算机学院', path: '计算机学院', sortOrder: 0, userCount: 1 },
	];
	users = new Map<string, { departmentId: string; source: string }>([['u1', { departmentId: 'cs', source: 'admin' }]]);
	/** 门户配置的学校名称；null 表示未共库 / 未配置 */
	schoolName: string | null = '腾讯教育演示校';

	private rowsWithCounts(): DepartmentRow[] {
		const counts = new Map<string, number>();
		for (const value of this.users.values()) {
			counts.set(value.departmentId, (counts.get(value.departmentId) ?? 0) + 1);
		}
		return this.rows.map((row) => ({ ...row, userCount: counts.get(row.id) ?? 0 }));
	}

	async unsafe<T = unknown>(query: string, params: unknown[] = []): Promise<T> {
		const q = query.replace(/\s+/g, ' ').trim();
		if (q.startsWith('SELECT pg_advisory_xact_lock')) return [] as T;
		if (q.includes('FROM departments d')) return this.rowsWithCounts() as T;
		if (q.startsWith("SELECT name FROM departments WHERE id = 'root'")) {
			const root = this.rows.find((row) => row.id === 'root');
			return (root ? [{ name: root.name }] : []) as T;
		}
		if (q.startsWith('SELECT school_name FROM portal.app_config')) {
			return (this.schoolName ? [{ school_name: this.schoolName }] : []) as T;
		}
		if (q.startsWith('INSERT INTO departments')) {
			const [id, parentId, name, path, sortOrder] = params as [string, string | null, string, string, number];
			if (this.rows.some((row) => row.path === path)) {
				throw Object.assign(new Error('duplicate path'), { code: '23505' });
			}
			if (this.rows.some((row) => row.parentId === parentId && row.name === name)) {
				throw Object.assign(new Error('duplicate name'), { code: '23505' });
			}
			const row: DepartmentRow = { id, parentId, name, path, sortOrder, userCount: 0 };
			this.rows.push(row);
			return [row] as T;
		}
		if (q.startsWith('UPDATE departments')) {
			const [id, name, parentId, path] = params as [string, string, string | null, string];
			this.rows = this.rows.map((row) => (row.id === id ? { ...row, name, parentId, path } : row));
			return [] as T;
		}
		if (q.startsWith('DELETE FROM departments')) {
			const [id] = params as [string];
			this.rows = this.rows.filter((row) => row.id !== id);
			return [] as T;
		}
		if (q.startsWith('INSERT INTO user_departments')) {
			const [userId, departmentId, source] = params as [string, string, string];
			this.users.set(userId, { departmentId, source });
			return [] as T;
		}
		if (q.includes('FROM user_departments')) {
			const [userId] = params as [string];
			const found = this.users.get(userId);
			return (found ? [{ departmentId: found.departmentId, source: found.source }] : []) as T;
		}
		throw new Error(`unexpected query: ${q}`);
	}

	async begin<T>(fn: (sql: DepartmentSql) => Promise<T>): Promise<T> {
		return fn(this);
	}
}

describe('部门仓储', () => {
	it('列出树并按用户数补全', async () => {
		const sql = new FakeSql();
		const tree = await listDepartmentTree(sql);
		assert.equal(tree[0].id, 'root');
		assert.equal(tree[0].children[0].userCount, 1);
	});

	it('新建部门并拒绝同级重名', async () => {
		const sql = new FakeSql();
		const created = await createDepartment(sql, { parentId: 'cs', name: '软件工程系' });
		assert.equal(created.path, '计算机学院/软件工程系');
		await assert.rejects(
			() => createDepartment(sql, { parentId: 'cs', name: '软件工程系' }),
			(error: unknown) => error instanceof DepartmentError && error.code === 'conflict'
		);
	});

	it('按路径解析并自动创建缺失层级，空路径返回根', async () => {
		const sql = new FakeSql();
		const node = await resolveOrCreateDepartmentPath(sql, '计算机学院/软件工程系/实验室');
		assert.equal(node.path, '计算机学院/软件工程系/实验室');
		assert.equal(sql.rows.filter((row) => row.path.includes('实验室')).length, 1);
		const root = await resolveOrCreateDepartmentPath(sql, '');
		assert.equal(root.id, 'root');
	});

	it('路径第一级写成学校节点时自动剥掉，不创建同名子部门', async () => {
		const sql = new FakeSql();
		// 库里的根节点名
		const byRootName = await resolveOrCreateDepartmentPath(sql, '学校/信息中心');
		assert.equal(byRootName.path, '信息中心');
		assert.equal(byRootName.parentId, 'root');
		// 门户配置的学校名称
		const bySchoolName = await resolveOrCreateDepartmentPath(sql, '腾讯教育演示校/计算机学院/软件工程系');
		assert.equal(bySchoolName.path, '计算机学院/软件工程系');
		// 只写学校节点时归属根节点
		assert.equal((await resolveOrCreateDepartmentPath(sql, '学校')).id, 'root');
		assert.equal(
			sql.rows.filter(
				(row) => row.id !== 'root' && (row.name === '学校' || row.name === '腾讯教育演示校')
			).length,
			0
		);
	});

	it('SSO 匹配只读，不创建节点', async () => {
		const sql = new FakeSql();
		const before = sql.rows.length;
		assert.equal(await matchDepartmentPath(sql, '计算机学院/不存在'), null);
		assert.equal(sql.rows.length, before);
		assert.equal((await matchDepartmentPath(sql, '计算机学院'))?.id, 'cs');
	});

	it('改名：普通节点同步后代，根节点只改 name', async () => {
		const sql = new FakeSql();
		sql.rows.push({ id: 'se', parentId: 'cs', name: '软件工程系', path: '计算机学院/软件工程系', sortOrder: 0, userCount: 0 });
		await renameDepartment(sql, 'cs', '计算机科学与技术学院');
		assert.equal(sql.rows.find((row) => row.id === 'se')?.path, '计算机科学与技术学院/软件工程系');
		await renameDepartment(sql, 'root', '某某大学');
		assert.equal(sql.rows.find((row) => row.id === 'root')?.name, '某某大学');
	});

	it('移动部门：同步后代，拒绝移动到自身后代', async () => {
		const sql = new FakeSql();
		sql.rows.push(
			{ id: 'se', parentId: 'cs', name: '软件工程系', path: '计算机学院/软件工程系', sortOrder: 0, userCount: 0 },
			{ id: 'fl', parentId: 'root', name: '外国语学院', path: '外国语学院', sortOrder: 1, userCount: 0 }
		);
		await moveDepartment(sql, 'se', 'fl');
		assert.equal(sql.rows.find((row) => row.id === 'se')?.path, '外国语学院/软件工程系');
		await assert.rejects(
			() => moveDepartment(sql, 'fl', 'se'),
			(error: unknown) => error instanceof DepartmentError && error.code === 'invalid_move'
		);
	});

	it('删除保护：根节点、有子部门、有用户', async () => {
		const sql = new FakeSql();
		await assert.rejects(
			() => deleteDepartment(sql, 'root'),
			(error: unknown) => error instanceof DepartmentError && error.code === 'root_protected'
		);
		await assert.rejects(
			() => deleteDepartment(sql, 'cs'),
			(error: unknown) => error instanceof DepartmentError && error.code === 'has_users'
		);
		sql.users.clear();
		sql.rows.push({ id: 'se', parentId: 'cs', name: '软件工程系', path: '计算机学院/软件工程系', sortOrder: 0, userCount: 0 });
		await assert.rejects(
			() => deleteDepartment(sql, 'cs'),
			(error: unknown) => error instanceof DepartmentError && error.code === 'has_children'
		);
		await deleteDepartment(sql, 'se');
		assert.equal(sql.rows.some((row) => row.id === 'se'), false);
	});

	it('分配与查询用户部门', async () => {
		const sql = new FakeSql();
		await assignUserDepartment(sql, { userId: 'u1', departmentId: 'root', source: 'admin' });
		assert.deepEqual(await getUserDepartment(sql, 'u1'), { departmentId: 'root', source: 'admin' });
		await assert.rejects(
			() => assignUserDepartment(sql, { userId: 'u1', departmentId: 'missing', source: 'admin' }),
			(error: unknown) => error instanceof DepartmentError && error.code === 'not_found'
		);
	});
});
