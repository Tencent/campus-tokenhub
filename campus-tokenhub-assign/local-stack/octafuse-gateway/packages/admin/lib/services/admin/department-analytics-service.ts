/**
 * 部门用量读取：按当前部门树汇总日表，区间人数按用户明细去重。
 */

import type { GatewayRepositories } from '@octafuse/core';
import { listDepartmentRows, departmentSql } from '../../departments/store';
import { buildDepartmentTree, type DepartmentRow, type DepartmentTreeNode } from '../../departments/tree';
import {
	readDepartmentActiveUsers,
	readDepartmentUsageDaily,
	type DepartmentUsageDailyRow,
} from './department-usage-daily-service';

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
	totalActiveUsers: number;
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
	const [departments, daily, activeUsers] = await Promise.all([
		listDepartmentRows(departmentSql(repositories)),
		readDepartmentUsageDaily(repositories, input.startDay, input.endDay),
		readDepartmentActiveUsers(repositories, input.startDay, input.endDay),
	]);

	const directById = new Map<string, DepartmentMetrics>();
	const paths = new Map<string, string>();
	let dataUntil: string | null = null;
	for (const row of daily) {
		const metrics = toMetrics(row);
		if (!dataUntil || row.computedUntil > dataUntil) dataUntil = row.computedUntil;
		directById.set(row.departmentId, add(directById.get(row.departmentId) ?? EMPTY, metrics));
		paths.set(row.departmentId, row.departmentPath);
	}

	// 升级前缺明细的部分仍计人次，不能把整段历史归零。
	const allUsers = new Set<string>();
	let legacyTotal = 0;
	for (const [departmentId, metrics] of directById) {
		const detail = activeUsers.get(departmentId);
		const legacy = Math.max(0, metrics.activeUsers - (detail?.userDays ?? 0));
		legacyTotal += legacy;
		for (const id of detail?.users ?? []) allUsers.add(id);
		metrics.activeUsers = legacy + (detail?.users.length ?? 0);
	}
	const unassigned = directById.get('__unassigned__') ?? { ...EMPTY };

	const selected = input.departmentId ? subtreeIds(departments, input.departmentId) : null;
	const tree = buildDepartmentTree(departments);
	const rows: DepartmentAnalyticsRow[] = [];
	const deleted: DepartmentAnalyticsResult['deleted'] = [];

	const rollup = (node: DepartmentTreeNode): { metrics: DepartmentMetrics; users: Set<string> } => {
		const direct = directById.get(node.id) ?? { ...EMPTY };
		const users = new Set(activeUsers.get(node.id)?.users);
		let subtree = { ...direct };
		for (const child of node.children) {
			const branch = rollup(child);
			subtree = add(subtree, branch.metrics);
			for (const id of branch.users) {
				if (users.has(id)) subtree.activeUsers -= 1;
				users.add(id);
			}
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
		return { metrics: subtree, users };
	};
	for (const root of tree) rollup(root);

	const known = new Set(departments.map((row) => row.id));
	for (const [id, metrics] of directById) {
		if (id === '__unassigned__' || known.has(id)) continue;
		deleted.push({ id, path: paths.get(id) ?? '', metrics });
	}

	const totalActiveUsers = allUsers.size + legacyTotal;
	return { startDay: input.startDay, endDay: input.endDay, dataUntil, totalActiveUsers, rows, unassigned, deleted };
}
