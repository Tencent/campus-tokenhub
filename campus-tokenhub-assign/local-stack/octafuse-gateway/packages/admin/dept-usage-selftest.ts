/**
 * 部门用量统计自测（临时库，跑完即重建，不动开发库）。
 *
 * 用法（在 campus-tokenhub-assign 下先 source .env.dual 注入 POSTGRES_*）：
 *   set -a && . ./.env.dual && set +a && npx tsx ../../.tmp-dev/dept-usage-selftest.ts
 *
 * 覆盖：日窗口（业务时区边界）/ 部门归属与未分配 / 已删除部门 / 子部门汇总 /
 * 直接口径 vs 含子部门 / 多天累加 / 活跃用户去重 / 重复汇总幂等 / 今日增量。
 */

import postgres from 'postgres';

const TZ = 'Asia/Shanghai';
const user = process.env.POSTGRES_USER ?? 'octafuse';
const password = process.env.POSTGRES_PASSWORD ?? '';
const host = '127.0.0.1';
const port = 5433;
const adminDb = 'postgres';
const testDb = `dept_selftest_${process.pid}`;

type SeedLog = {
	id: string;
	user: string | null;
	at: string; // ISO with +08:00
	input: number;
	output: number;
	cost: string;
	status: 'success' | 'failed';
};

const DEPARTMENTS = [
	{ id: 'root', parent: null, name: '学校', path: '' },
	{ id: 'c1', parent: 'root', name: '计算机学院', path: '计算机学院' },
	{ id: 'c11', parent: 'c1', name: '软件工程系', path: '计算机学院/软件工程系' },
	{ id: 'c111', parent: 'c11', name: '软件工程实验班', path: '计算机学院/软件工程系/软件工程实验班' },
	{ id: 'c12', parent: 'c1', name: '人工智能系', path: '计算机学院/人工智能系' },
	{ id: 'c2', parent: 'root', name: '外国语学院', path: '外国语学院' },
	{ id: 'c21', parent: 'c2', name: '英语系', path: '外国语学院/英语系' },
	{ id: 'c99', parent: 'root', name: '已撤销学院', path: '已撤销学院' },
];

const USER_DEPT: Record<string, string | null> = {
	u_root: 'root',
	u_se: 'c11',
	u_se2: 'c11',
	u_lab: 'c111',
	u_ai: 'c12',
	u_cs: 'c1',
	u_fl: 'c2',
	u_en: 'c21',
	u_none: null,
	u_gone: 'c99',
};

// 2026-12-09 / 10 / 11（业务时区 Asia/Shanghai）
const LOGS: SeedLog[] = [
	{ id: 'L01', user: 'u_se', at: '2026-12-09T00:00:00+08:00', input: 10, output: 5, cost: '0.000100', status: 'success' },
	{ id: 'L02', user: 'u_se', at: '2026-12-09T23:59:59+08:00', input: 20, output: 0, cost: '0.000200', status: 'failed' },
	{ id: 'L03', user: 'u_lab', at: '2026-12-09T10:00:00+08:00', input: 30, output: 30, cost: '0.000300', status: 'success' },
	{ id: 'L04', user: 'u_ai', at: '2026-12-09T11:00:00+08:00', input: 40, output: 10, cost: '0.000400', status: 'success' },
	{ id: 'L05', user: 'u_fl', at: '2026-12-09T12:00:00+08:00', input: 50, output: 50, cost: '0.000500', status: 'success' },
	{ id: 'L06', user: 'u_en', at: '2026-12-09T13:00:00+08:00', input: 60, output: 60, cost: '0.000600', status: 'success' },
	{ id: 'L07', user: 'u_none', at: '2026-12-09T14:00:00+08:00', input: 70, output: 70, cost: '0.000700', status: 'success' },
	{ id: 'L08', user: 'u_gone', at: '2026-12-09T15:00:00+08:00', input: 80, output: 80, cost: '0.000800', status: 'success' },
	{ id: 'L09', user: 'u_se2', at: '2026-12-09T16:00:00+08:00', input: 90, output: 10, cost: '0.000900', status: 'success' },
	{ id: 'L10', user: 'u_root', at: '2026-12-09T17:00:00+08:00', input: 100, output: 10, cost: '0.001000', status: 'success' },
	{ id: 'L11', user: 'u_cs', at: '2026-12-09T18:00:00+08:00', input: 110, output: 10, cost: '0.001100', status: 'success' },
	// 跨天边界：00:00:00+08 属于 12-10，不属于 12-09
	{ id: 'L12', user: 'u_se', at: '2026-12-10T00:00:00+08:00', input: 5, output: 5, cost: '0.000050', status: 'success' },
	{ id: 'L13', user: 'u_se2', at: '2026-12-10T09:00:00+08:00', input: 0, output: 0, cost: '0.000000', status: 'failed' },
	{ id: 'L14', user: 'u_lab', at: '2026-12-10T23:59:59+08:00', input: 7, output: 7, cost: '0.000070', status: 'success' },
	{ id: 'L15', user: 'u_none', at: '2026-12-10T12:00:00+08:00', input: 1, output: 1, cost: '0.000010', status: 'success' },
	// 2026-12-11 00:00:00+08 属于 12-11
	{ id: 'L16', user: 'u_lab', at: '2026-12-11T00:00:00+08:00', input: 2, output: 2, cost: '0.000020', status: 'success' },
	{ id: 'L17', user: 'u_se2', at: '2026-12-11T10:00:00+08:00', input: 3, output: 3, cost: '0.000030', status: 'success' },
];

/** 今日增量用例：now 之后的日志不应进入当天第一次汇总 */
const L18: SeedLog = {
	id: 'L18',
	user: 'u_lab',
	at: '2026-12-11T13:00:00+08:00',
	input: 4,
	output: 4,
	cost: '0.000040',
	status: 'success',
};

const checks: Array<{ name: string; ok: boolean; detail: string }> = [];

function check(name: string, ok: boolean, detail = ''): void {
	checks.push({ name, ok, detail });
	if (!ok) console.error(`FAIL ${name}${detail ? ` —— ${detail}` : ''}`);
}

function num(value: unknown): number {
	return typeof value === 'number' ? value : Number(value ?? 0);
}

function near(a: number, b: number, epsilon = 1e-9): boolean {
	return Math.abs(a - b) < epsilon;
}

function dayWindow(day: string): { start: number; end: number } {
	const start = Date.parse(`${day}T00:00:00+08:00`);
	return { start, end: start + 24 * 3600 * 1000 };
}

function expectedForDay(day: string, deptIds: Set<string>) {
	const win = dayWindow(day);
	const byDept = new Map<string, { requests: number; input: number; output: number; cost: number; success: number; users: Set<string> }>();
	for (const log of LOGS) {
		const at = Date.parse(log.at);
		if (at < win.start || at >= win.end) continue;
		const dept = log.user ? (USER_DEPT[log.user] ?? '__unassigned__') : '__unassigned__';
		if (!deptIds.has(dept)) continue;
		const acc = byDept.get(dept) ?? { requests: 0, input: 0, output: 0, cost: 0, success: 0, users: new Set<string>() };
		acc.requests += 1;
		acc.input += log.input;
		acc.output += log.output;
		acc.cost += Number(log.cost);
		if (log.status === 'success') acc.success += 1;
		if (log.user) acc.users.add(log.user);
		byDept.set(dept, acc);
	}
	return byDept;
}

async function main(): Promise<void> {
	const adminSql = postgres(`postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${adminDb}`, { max: 1 });
	await adminSql.unsafe(`DROP DATABASE IF EXISTS ${testDb}`);
	await adminSql.unsafe(`CREATE DATABASE ${testDb}`);
	await adminSql.end({ timeout: 5 });

	const sql = postgres(`postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${testDb}`, { max: 1 });

	await sql.unsafe(`
		CREATE TABLE departments (
			id TEXT PRIMARY KEY,
			parent_id TEXT REFERENCES departments(id),
			name TEXT NOT NULL,
			path TEXT NOT NULL UNIQUE,
			sort_order INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE user_departments (
			user_id TEXT PRIMARY KEY,
			department_id TEXT NOT NULL,
			source TEXT NOT NULL DEFAULT 'admin',
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		CREATE TABLE api_key_request_logs (
			id TEXT PRIMARY KEY,
			user_id TEXT,
			input_tokens INTEGER NOT NULL DEFAULT 0,
			output_tokens INTEGER NOT NULL DEFAULT 0,
			charged_cost NUMERIC(18, 6) NOT NULL DEFAULT 0,
			status TEXT NOT NULL DEFAULT 'success',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		CREATE TABLE department_usage_daily (
			day DATE NOT NULL,
			department_id TEXT NOT NULL,
			department_path TEXT NOT NULL DEFAULT '',
			requests BIGINT NOT NULL DEFAULT 0,
			input_tokens BIGINT NOT NULL DEFAULT 0,
			output_tokens BIGINT NOT NULL DEFAULT 0,
			charged_cost NUMERIC(18, 6) NOT NULL DEFAULT 0,
			success_count BIGINT NOT NULL DEFAULT 0,
			total_count BIGINT NOT NULL DEFAULT 0,
			active_users INTEGER NOT NULL DEFAULT 0,
			computed_until TIMESTAMPTZ NOT NULL,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			PRIMARY KEY (day, department_id)
		);
		CREATE TABLE department_usage_daily_users (
			day DATE NOT NULL,
			department_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			PRIMARY KEY (day, department_id, user_id)
		);
		CREATE TABLE department_usage_runs (
			day DATE PRIMARY KEY,
			status TEXT NOT NULL,
			trigger_source TEXT NOT NULL,
			requested_by TEXT,
			started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			finished_at TIMESTAMPTZ,
			error TEXT,
			attempts INTEGER NOT NULL DEFAULT 1
		);
	`);

	for (const dept of DEPARTMENTS) {
		await sql.unsafe('INSERT INTO departments (id, parent_id, name, path) VALUES ($1, $2, $3, $4)', [
			dept.id,
			dept.parent,
			dept.name,
			dept.path,
		]);
	}
	for (const [userId, deptId] of Object.entries(USER_DEPT)) {
		if (!deptId) continue;
		await sql.unsafe('INSERT INTO user_departments (user_id, department_id) VALUES ($1, $2)', [userId, deptId]);
	}
	const insertLog = (log: SeedLog) =>
		sql.unsafe(
			`INSERT INTO api_key_request_logs (id, user_id, input_tokens, output_tokens, charged_cost, status, created_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)`,
			[log.id, log.user, log.input, log.output, log.cost, log.status, log.at]
		);
	for (const log of LOGS) await insertLog(log);

	const repositories = {
		client: { driver: 'postgres', raw: sql },
		systemConfig: { getConfig: async (key: string) => (key === 'BUSINESS_TIMEZONE' ? TZ : null) },
	} as never;

	const { aggregateDepartmentUsageDay } = await import(
		'@/lib/services/admin/department-usage-daily-service'
	);
	const { getDepartmentAnalytics } = await import('@/lib/services/admin/department-analytics-service');

	// 全部日期都完整（now 落在范围之后），今日增量用例单独用局部 now 跑
	const fullNow = new Date('2026-12-12T00:00:00+08:00');
	for (const day of ['2026-12-09', '2026-12-10', '2026-12-11']) {
		await aggregateDepartmentUsageDay(repositories, day, fullNow);
	}

	// ---------------------------------------------------------------- 日表本身
	const dailyRows = await sql.unsafe<Array<Record<string, unknown>>>(
		'SELECT day::text AS day, department_id AS "dept", requests, input_tokens AS "input", output_tokens AS "output", charged_cost AS "cost", success_count AS "success", active_users AS "users" FROM department_usage_daily ORDER BY day, department_id'
	);
	const treeDepts = new Set(DEPARTMENTS.map((dept) => dept.id));
	for (const day of ['2026-12-09', '2026-12-10', '2026-12-11']) {
		const expected = expectedForDay(day, treeDepts);
		const expectedUnassigned = expectedForDay(day, new Set(['__unassigned__']));
		for (const [deptId, want] of [...expected, ...expectedUnassigned]) {
			const row = dailyRows.find((item) => item.day === day && item.dept === deptId);
			const label = `日表 ${day} ${deptId}`;
			if (!row) {
				check(`${label} 存在`, want.requests === 0, `预期 ${want.requests} 条但没有行`);
				continue;
			}
			check(
				`${label} requests/tokens/cost/success`,
				num(row.requests) === want.requests &&
					num(row.input) === want.input &&
					num(row.output) === want.output &&
					near(num(row.cost), want.cost) &&
					num(row.success) === want.success,
				`实际 ${JSON.stringify(row)}，预期 requests=${want.requests} input=${want.input} output=${want.output} cost=${want.cost} success=${want.success}`
			);
			check(
				`${label} 日活=去重用户数`,
				num(row.users) === want.users.size,
				`实际 ${num(row.users)}，预期 ${want.users.size}`
			);
		}
	}

	// 跨天边界：12-09 只有 11 条，12-10 有 4 条，12-11 有 2 条
	const perDay = (day: string) => num(dailyRows.filter((row) => row.day === day).reduce((acc, row) => acc + num(row.requests), 0));
	check('业务日边界 12-09 = 11 条', perDay('2026-12-09') === 11, `实际 ${perDay('2026-12-09')}`);
	check('业务日边界 12-10 = 4 条', perDay('2026-12-10') === 4, `实际 ${perDay('2026-12-10')}`);
	check('业务日边界 12-11 = 2 条', perDay('2026-12-11') === 2, `实际 ${perDay('2026-12-11')}`);

	// 幂等：同日重跑结果不变
	const before = dailyRows.filter((row) => row.day === '2026-12-10').length;
	await aggregateDepartmentUsageDay(repositories, '2026-12-10', fullNow);
	const afterRows = await sql.unsafe<Array<Record<string, unknown>>>(
		"SELECT department_id AS dept, requests FROM department_usage_daily WHERE day = '2026-12-10' ORDER BY department_id"
	);
	check('重跑同一天幂等（行数不翻倍）', afterRows.length === before, `重跑前 ${before} 行，重跑后 ${afterRows.length} 行`);
	const c11Day10 = afterRows.find((row) => row.dept === 'c11');
	check('重跑同一天幂等（数值不变）', num(c11Day10?.requests) === 2, `c11 12-10 requests=${num(c11Day10?.requests)}，预期 2`);

	// 模拟部门被撤销：历史用量行保留，部门本身删掉（真实库里 user_departments 是 RESTRICT，
	// 需要先解除归属再删部门）
	await sql.unsafe("DELETE FROM user_departments WHERE department_id = 'c99'");
	await sql.unsafe("DELETE FROM departments WHERE id = 'c99'");

	// ---------------------------------------------------------------- 区间汇总（接口口径）
	const analytics = await getDepartmentAnalytics(repositories, { startDay: '2026-12-09', endDay: '2026-12-11' });
	const rows = new Map(analytics.rows.map((row) => [row.id, row]));
	const totalLogsInRange = LOGS.length;

	// 1. 守恒：根 + 未分配 + 已删除 = 全部日志
	const root = rows.get('root');
	const sum = num(root?.subtree.requests) + num(analytics.unassigned.requests) + analytics.deleted.reduce((acc, item) => acc + num(item.metrics.requests), 0);
	check('守恒：根(含子部门)+未分配+已删除 = 全部请求', sum === totalLogsInRange, `实际 ${sum}，预期 ${totalLogsInRange}`);

	// 2. 未分配只记未归属用户
	const unassignedExpected = LOGS.filter((log) => log.user === 'u_none').length;
	check('未分配请求数', num(analytics.unassigned.requests) === unassignedExpected, `实际 ${num(analytics.unassigned.requests)}，预期 ${unassignedExpected}`);

	// 3. 已删除部门单独列出（不在树里）
	check(
		'已删除部门单独列出',
		analytics.deleted.length === 1 && analytics.deleted[0]?.id === 'c99' && num(analytics.deleted[0]?.metrics.requests) === 1,
		`实际 ${JSON.stringify(analytics.deleted)}`
	);
	check('已删除部门不在树里', !rows.has('c99'));

	// 4. 父子汇总：subtree = direct + Σ children.subtree
	let rollupOk = true;
	let rollupDetail = '';
	for (const [id, row] of rows) {
		const children = analytics.rows.filter((item) => {
			const child = DEPARTMENTS.find((dept) => dept.id === item.id);
			return child?.parent === id;
		});
		const want = num(row.direct.requests) + children.reduce((acc, child) => acc + num(child.subtree.requests), 0);
		if (num(row.subtree.requests) !== want) {
			rollupOk = false;
			rollupDetail += `${id}: subtree=${num(row.subtree.requests)} 期望=${want}; `;
		}
	}
	check('父子汇总 subtree = direct + 子部门 subtree', rollupOk, rollupDetail);

	// 5. 未分配不进入任何部门
	check('未分配不计入根部门', num(root?.subtree.requests) === totalLogsInRange - unassignedExpected - 1, `根 subtree=${num(root?.subtree.requests)}`);

	// 6. 直接口径：仅本部门
	const directExpectations: Record<string, number> = {};
	for (const log of LOGS) {
		const dept = log.user ? (USER_DEPT[log.user] ?? '__unassigned__') : '__unassigned__';
		if (dept === '__unassigned__' || dept === 'c99') continue;
		directExpectations[dept] = (directExpectations[dept] ?? 0) + 1;
	}
	let directOk = true;
	let directDetail = '';
	for (const [deptId, want] of Object.entries(directExpectations)) {
		const actual = num(rows.get(deptId)?.direct.requests);
		if (actual !== want) {
			directOk = false;
			directDetail += `${deptId}: ${actual}≠${want}; `;
		}
	}
	check('仅本部门口径', directOk, directDetail);

	// 7. 费用/Token：子树汇总等于直接求和
	const expectedTokens = (list: SeedLog[]) => list.reduce((acc, log) => acc + log.input + log.output, 0);
	const c1Logs = LOGS.filter((log) => ['u_cs', 'u_se', 'u_se2', 'u_lab', 'u_ai'].includes(log.user ?? ''));
	check(
		'计算机学院子树 Token',
		num(rows.get('c1')?.subtree.inputTokens) + num(rows.get('c1')?.subtree.outputTokens) === expectedTokens(c1Logs),
		`实际 ${num(rows.get('c1')?.subtree.inputTokens) + num(rows.get('c1')?.subtree.outputTokens)}，预期 ${expectedTokens(c1Logs)}`
	);

	// 8. 活跃用户：区间内去重后的人数（不是每天人数相加）
	const uniqueInRange = new Set(LOGS.map((log) => log.user).filter(Boolean));
	const c11Unique = new Set(
		LOGS.filter((log) => ['u_se', 'u_se2', 'u_lab'].includes(log.user ?? '')).map((log) => log.user)
	);
	check(
		'活跃用户（区间去重）c11 子树 = 3 人',
		num(rows.get('c11')?.subtree.activeUsers) === c11Unique.size,
		`实际 ${num(rows.get('c11')?.subtree.activeUsers)}，预期 ${c11Unique.size}（若大于此值说明按天累加）`
	);
	const treeUnique = new Set(
		Object.entries(USER_DEPT)
			.filter(([userId, deptId]) => deptId && deptId !== 'c99' && LOGS.some((log) => log.user === userId))
			.map(([userId]) => userId)
	);
	check(
		'活跃用户（区间去重）全校 = 8 人',
		num(root?.subtree.activeUsers) === treeUnique.size,
		`实际 ${num(root?.subtree.activeUsers)}，预期 ${treeUnique.size}（不含未分配与已删除部门的用户）`
	);
	check(
		'活跃用户 已删除部门 = 1 人',
		num(analytics.deleted[0]?.metrics.activeUsers) === 1,
		`实际 ${num(analytics.deleted[0]?.metrics.activeUsers)}`
	);
	check(
		'活跃用户 未分配 = 1 人',
		num(analytics.unassigned.activeUsers) === 1,
		`实际 ${num(analytics.unassigned.activeUsers)}`
	);

	// 9. 今日增量：now 之前的日志入账，之后的留到下次
	await insertLog(L18);
	await aggregateDepartmentUsageDay(repositories, '2026-12-11', new Date('2026-12-11T12:00:00+08:00'));
	const partial = await sql.unsafe<Array<Record<string, unknown>>>(
		"SELECT SUM(requests)::int AS requests FROM department_usage_daily WHERE day = '2026-12-11'"
	);
	check('今日增量：now 之后的日志不计入', num(partial[0]?.requests) === 2, `实际 ${num(partial[0]?.requests)}，预期 2`);
	await aggregateDepartmentUsageDay(repositories, '2026-12-11', new Date('2026-12-11T14:00:00+08:00'));
	const full = await sql.unsafe<Array<Record<string, unknown>>>(
		"SELECT SUM(requests)::int AS requests FROM department_usage_daily WHERE day = '2026-12-11'"
	);
	check('今日增量：之后重跑补上', num(full[0]?.requests) === 3, `实际 ${num(full[0]?.requests)}，预期 3`);

	// ---------------------------------------------------------------- 输出
	const passed = checks.filter((item) => item.ok).length;
	console.log(`\n用例 ${checks.length} 条，通过 ${passed} 条，失败 ${checks.length - passed} 条\n`);
	for (const item of checks) {
		console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok || !item.detail ? '' : ` —— ${item.detail}`}`);
	}

	await sql.end({ timeout: 5 });
	const cleanup = postgres(`postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${adminDb}`, { max: 1 });
	await cleanup.unsafe(`DROP DATABASE IF EXISTS ${testDb}`);
	await cleanup.end({ timeout: 5 });

	if (passed !== checks.length) process.exitCode = 1;
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
