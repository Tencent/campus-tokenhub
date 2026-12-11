/**
 * 部门仓储真实 Postgres 演练。
 *
 * 用法：
 *   DATABASE_URL=postgres://postgres@127.0.0.1:55432/campus_drill \
 *     npx tsx scripts/db/drill-departments.ts
 *
 * 前置：数据库里已有 `users` 表，并执行过 0040 迁移。
 */
import assert from 'node:assert/strict';
import postgres from 'postgres';
import {
	DepartmentError,
	assignUserDepartment,
	deleteDepartment,
	getUserDepartment,
	listDepartmentTree,
	matchDepartmentPath,
	moveDepartment,
	renameDepartment,
	resolveOrCreateDepartmentPath,
	type DepartmentSql,
} from '../../packages/admin/lib/departments/store';

const url = process.env.DATABASE_URL?.trim();
if (!url) throw new Error('DATABASE_URL is required');

const sql = postgres(url, { max: 1 });
const db = sql as unknown as DepartmentSql;

async function main(): Promise<void> {
	await sql`INSERT INTO users (id, email) VALUES ('drill-u1', 'u1@school.local'), ('drill-u2', 'u2@school.local') ON CONFLICT (id) DO NOTHING`;

	const root = await resolveOrCreateDepartmentPath(db, '');
	assert.equal(root.id, 'root');

	const se = await resolveOrCreateDepartmentPath(db, '计算机学院/软件工程系');
	assert.equal(se.path, '计算机学院/软件工程系');

	const again = await resolveOrCreateDepartmentPath(db, ' 计算机学院 // 软件工程系 ');
	assert.equal(again.id, se.id, '重复解析不应新建节点');

	const cs = await matchDepartmentPath(db, '计算机学院');
	assert.ok(cs, '应匹配到已存在部门');
	assert.equal(await matchDepartmentPath(db, '计算机学院/不存在'), null, 'SSO 不自动建部门');

	await assignUserDepartment(db, { userId: 'drill-u1', departmentId: se.id, source: 'admin' });
	assert.deepEqual(await getUserDepartment(db, 'drill-u1'), { departmentId: se.id, source: 'admin' });

	const tree = await listDepartmentTree(db);
	const csNode = tree[0].children.find((node) => node.id === cs.id);
	assert.ok(csNode);
	assert.equal(csNode.children[0].userCount, 1);

	const renamed = await renameDepartment(db, cs.id, '计算机科学与技术学院');
	assert.equal(renamed.path, '计算机科学与技术学院');
	const matchedAfterRename = await matchDepartmentPath(db, '计算机科学与技术学院/软件工程系');
	assert.equal(matchedAfterRename?.id, se.id, '改名后后代路径应同步');

	const info = await resolveOrCreateDepartmentPath(db, '信息学院');
	await moveDepartment(db, se.id, info.id);
	assert.equal((await matchDepartmentPath(db, '信息学院/软件工程系'))?.id, se.id);

	await assert.rejects(
		() => deleteDepartment(db, 'root'),
		(error: unknown) => error instanceof DepartmentError && error.code === 'root_protected'
	);
	await assert.rejects(
		() => deleteDepartment(db, se.id),
		(error: unknown) => error instanceof DepartmentError && error.code === 'has_users'
	);

	await deleteDepartment(db, cs.id);
	console.log('[drill-departments] OK：建表、逐级建部门、改名、移动、删除保护、用户归属全部通过');
}

main()
	.catch((error) => {
		console.error('[drill-departments] FAILED', error);
		process.exitCode = 1;
	})
	.finally(async () => {
		await sql.end({ timeout: 5 });
	});
