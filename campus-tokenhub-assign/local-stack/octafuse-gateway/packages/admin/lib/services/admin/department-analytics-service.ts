/**
 * 部门用量读取：只读 department_usage_daily，在内存里按当前部门树汇总。
 */

import type { GatewayRepositories } from '@octafuse/core';
import { listDepartmentRows, departmentSql } from '../../departments/store';
import { buildDepartmentTree, type DepartmentRow, type DepartmentTreeNode } from '../../departments/tree';
import { readDepartmentUsageDaily, type DepartmentUsageDailyRow } from './department-usage-daily-service';

export type DepartmentMetrics = {
	requests: number;
	inputTokens: number;
	outputTokens: number;
	chargedCost: number;
	successCount: number;
	totalCount: number;
	activeUsers: number;
	successRate: number;
};

export type DepartmentAnalyticsRow = {
	id: string;
	name: string;
	path: string;
	depth: number;
	direct: DepartmentMetrics;
	subtree: DepartmentMetrics;
};

export type DepartmentAnalyticsResult = {
	startDay: string;
	endDay: string;
	dataUntil: string | null;
	rows: DepartmentAnalyticsRow[];
	unassigned: DepartmentMetrics;
	deleted: Array<{ id: string; path: string; metrics: DepartmentMetrics }>;
};

const EMPTY: DepartmentMetrics = {
	requests: 0,
	inputTokens: 0,
	outputTokens: 0,
	chargedCost: 0,
	successCount: 0,
	totalCount: 0,
	activeUsers: 0,
	successRate: 0,
};

function add(a: DepartmentMetrics, b: DepartmentMetrics): DepartmentMetrics {
	const totalCount = a.totalCount + b.totalCount;
	const successCount = a.successCount + b.successCount;
	return {
		requests: a.requests + b.requests,
		inputTokens: a.inputTokens + b.inputTokens,
		outputTokens: a.outputTokens + b.outputTokens,
		chargedCost: a.chargedCost + b.chargedCost,
		successCount,
		totalCount,
		activeUsers: a.activeUsers + b.activeUsers,
		successRate: totalCount > 0 ? successCount / totalCount : 0,
	};
}

function toMetrics(row: DepartmentUsageDailyRow): DepartmentMetrics {
	const total = Number(row.totalCount);
	const success = Number(row.successCount);
	return {
		requests: Number(row.requests),
		inputTokens: Number(row.inputTokens),
		outputTokens: Number(row.outputTokens),
		chargedCost: Number(row.chargedCost),
		successCount: success,
		totalCount: total,
		activeUsers: Number(row.activeUsers),
		successRate: total > 0 ? success / total : 0,
	};
}

function depthOf(node: DepartmentTreeNode): number {
	return node.path ? node.path.split('/').length : 0;
}

function subtreeIds(rows: readonly DepartmentRow[], rootId: string): Set<string> | null {
	const root = rows.find((row) => row.id === rootId);
	if (!root) return null;
	return new Set(
		rows
			.filter((row) => row.id === rootId || (root.path && row.path.startsWith(`${root.path}/`)))
			.map((row) => row.id)
	);
}

export async function getDepartmentAnalytics(
	repositories: GatewayRepositories,
	input: { startDay: string; endDay: string; departmentId?: string | null }
): Promise<DepartmentAnalyticsResult> {
	const [departments, daily] = await Promise.all([
		listDepartmentRows(departmentSql(repositories)),
		readDepartmentUsageDaily(repositories, input.startDay, input.endDay),
	]);

	const directById = new Map<string, DepartmentMetrics>();
	let unassigned = { ...EMPTY };
	let dataUntil: string | null = null;
	for (const row of daily) {
		const metrics = toMetrics(row);
		if (!dataUntil || row.computedUntil > dataUntil) dataUntil = row.computedUntil;
		if (row.departmentId === '__unassigned__') {
			unassigned = add(unassigned, metrics);
			continue;
		}
		directById.set(row.departmentId, add(directById.get(row.departmentId) ?? { ...EMPTY }, metrics));
	}

	const selected = input.departmentId ? subtreeIds(departments, input.departmentId) : null;
	const tree = buildDepartmentTree(departments);
	const rows: DepartmentAnalyticsRow[] = [];
	const deleted: DepartmentAnalyticsResult['deleted'] = [];

	const rollup = (node: DepartmentTreeNode): DepartmentMetrics => {
		const direct = directById.get(node.id) ?? { ...EMPTY };
		let subtree = direct;
		for (const child of node.children) {
			subtree = add(subtree, rollup(child));
		}
		if (!selected || selected.has(node.id)) {
			rows.push({
				id: node.id,
				name: node.name,
				path: node.path,
				depth: depthOf(node),
				direct,
				subtree,
			});
		}
		return subtree;
	};
	for (const root of tree) rollup(root);

	const known = new Set(departments.map((row) => row.id));
	for (const row of daily) {
		if (row.departmentId === '__unassigned__' || known.has(row.departmentId)) continue;
		const existing = deleted.find((item) => item.id === row.departmentId);
		const metrics = toMetrics(row);
		if (existing) existing.metrics = add(existing.metrics, metrics);
		else deleted.push({ id: row.departmentId, path: row.departmentPath, metrics });
	}

	return { startDay: input.startDay, endDay: input.endDay, dataUntil, rows, unassigned, deleted };
}
