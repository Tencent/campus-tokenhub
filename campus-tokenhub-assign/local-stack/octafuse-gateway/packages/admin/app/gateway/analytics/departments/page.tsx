'use client';

/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 部门用量：接口只读 `department_usage_daily`，按当前部门树在内存里合并成逐部门汇总。
 *
 * 版式与其它统计页保持一致：统一内边距的 workspace、AdminPageTitle、
 * AnalyticsRangeControl、汇总卡片（admin-summary-canvas）与 admin-data-table 表格。
 * 数据是日粒度，时间窗按业务时区换算成日期键后再请求。
 */

import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import {
	ArrowDownTrayIcon,
	ArrowPathIcon,
	BanknotesIcon,
	CalculatorIcon,
	CpuChipIcon,
	MagnifyingGlassIcon,
	ShieldCheckIcon,
} from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import Link from '@/ui/link';
import { AdminPageTitle } from '@/components/admin-page-title';
import { AnalyticsRangeControl } from '@/components/AnalyticsRangeControl';
import { AnalyticsLoadError } from '@/components/AnalyticsInsights';
import { AnalyticsTokenCount } from '@/components/AnalyticsTokenCount';
import { AnalyticsTokenDisplayPicker } from '@/components/AnalyticsTokenDisplayPicker';
import { useBusinessTimezone } from '@/components/BusinessTimezoneProvider';
import { adminApiPath } from '@/lib/admin-browser-path';
import { readApiJson } from '@/lib/api-json';
import { successRateClassName } from '@/lib/analytics-rate-style';
import { utcApiToZonedInput } from '@/lib/business-timezone-client';
import { csvRowsToString, downloadCsvFile, filenameTimestamp } from '@/lib/csv';
import { formatGatewayMoneyCode } from '@/lib/format-gateway-currency';
import { formatTokenCount, type TokenDisplayMode } from '@/lib/format-token-count';
import { useAnalyticsRange } from '@/lib/use-analytics-range';
import { useBillingCurrency } from '@/lib/use-billing-currency';
import { useGatewayDateTime } from '@/lib/use-gateway-datetime';

type Metrics = {
	requests: number;
	inputTokens: number;
	outputTokens: number;
	chargedCost: number;
	successCount: number;
	totalCount: number;
	activeUsers: number;
	successRate: number;
};

type Row = {
	id: string;
	name: string;
	path: string;
	depth: number;
	direct: Metrics;
	subtree: Metrics;
};

type Result = {
	startDay: string;
	endDay: string;
	dataUntil: string | null;
	rows: Row[];
	unassigned: Metrics;
	deleted: Array<{ id: string; path: string; metrics: Metrics }>;
};

type Scope = 'subtree' | 'direct';

const EMPTY_METRICS: Metrics = {
	requests: 0,
	inputTokens: 0,
	outputTokens: 0,
	chargedCost: 0,
	successCount: 0,
	totalCount: 0,
	activeUsers: 0,
	successRate: 0,
};

function tokensOf(metrics: Metrics): number {
	return metrics.inputTokens + metrics.outputTokens;
}

function addMetrics(a: Metrics, b: Metrics): Metrics {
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

function MetricCard({
	label,
	value,
	hint,
	icon: Icon,
	tone,
}: {
	label: string;
	value: string;
	hint?: string;
	icon: ComponentType<{ className?: string }>;
	tone: string;
}) {
	return (
		<div className="admin-summary-metric min-w-0 rounded-xl border border-gray-200 bg-white p-4">
			<p className="flex items-center gap-2 text-xs text-gray-500">
				<span
					className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${tone}`}
					aria-hidden="true"
				>
					<Icon className="h-4 w-4" />
				</span>
				{label}
			</p>
			<p className="admin-summary-value mt-3 break-words font-mono text-xl font-medium tabular-nums text-gray-900">
				{value}
			</p>
			<p className="mt-2 min-h-4 text-xs tabular-nums text-gray-500">{hint ?? ''}</p>
		</div>
	);
}

export default function DepartmentUsagePage() {
	const t = useTranslations('analytics.departmentUsage');
	const tCommon = useTranslations('common');
	const timeZone = useBusinessTimezone();
	const [rangeValue, setRangeValue] = useAnalyticsRange(true);
	const [scope, setScope] = useState<Scope>('subtree');
	const [search, setSearch] = useState('');
	const [tokenDisplayMode, setTokenDisplayMode] = useState<TokenDisplayMode>('compact');
	const [data, setData] = useState<Result | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState(false);
	const [refreshToken, setRefreshToken] = useState(0);
	const [busy, setBusy] = useState<'refresh' | 'rebuild' | ''>('');
	const [notice, setNotice] = useState('');
	const [opError, setOpError] = useState('');
	const { currency: billingCurrency } = useBillingCurrency();
	const { formatDateTime } = useGatewayDateTime();

	// 日粒度汇总：把 UTC 时间窗换算成业务时区的起止日期键
	const { startDay, endDay } = useMemo(() => {
		const start = utcApiToZonedInput(rangeValue.start_date, timeZone).slice(0, 10);
		const end = utcApiToZonedInput(rangeValue.end_date, timeZone).slice(0, 10);
		return {
			startDay: /^\d{4}-\d{2}-\d{2}$/.test(start) ? start : '',
			endDay: /^\d{4}-\d{2}-\d{2}$/.test(end) ? end : '',
		};
	}, [rangeValue, timeZone]);

	const todayKey = useMemo(
		() => utcApiToZonedInput(new Date().toISOString(), timeZone).slice(0, 10),
		[timeZone]
	);

	useEffect(() => {
		if (!startDay || !endDay) {
			setLoading(false);
			return;
		}
		const controller = new AbortController();
		setLoading(true);
		setLoadError(false);
		const run = async () => {
			try {
				const params = new URLSearchParams({ start_date: startDay, end_date: endDay });
				const response = await fetch(
					adminApiPath(`/api/admin/analytics/departments?${params.toString()}`),
					{ signal: controller.signal }
				);
				const json = await readApiJson<Result>(response);
				if (controller.signal.aborted) return;
				if (!response.ok || !json.success || !json.data) throw new Error(json.message);
				setData(json.data);
			} catch (cause) {
				if (controller.signal.aborted) return;
				console.error('Fetch department usage error:', cause);
				setLoadError(true);
			} finally {
				if (!controller.signal.aborted) setLoading(false);
			}
		};
		void run();
		return () => controller.abort();
	}, [startDay, endDay, refreshToken]);

	const refreshToday = async () => {
		setBusy('refresh');
		setNotice('');
		setOpError('');
		try {
			const response = await fetch(adminApiPath('/api/admin/analytics/departments/refresh'), {
				method: 'POST',
			});
			const json = await readApiJson<{ day?: string }>(response);
			if (response.status === 409) setNotice(t('refreshPending'));
			else if (!response.ok || !json.success) throw new Error(json.message || t('refreshFailed'));
			for (let i = 0; i < 60; i += 1) {
				await new Promise((resolve) => setTimeout(resolve, 2000));
				const statusResponse = await fetch(
					adminApiPath(`/api/admin/analytics/departments/refresh?day=${todayKey}`)
				);
				const status = await readApiJson<{ status?: string }>(statusResponse);
				if (status.data?.status === 'success') {
					setNotice(t('refreshed'));
					setRefreshToken((value) => value + 1);
					return;
				}
				if (status.data?.status === 'failed') throw new Error(t('refreshFailed'));
			}
			throw new Error(t('refreshTimeout'));
		} catch (cause) {
			setOpError(cause instanceof Error ? cause.message : t('refreshFailed'));
		} finally {
			setBusy('');
		}
	};

	const rebuild = async () => {
		if (!startDay || !endDay) return;
		setBusy('rebuild');
		setNotice('');
		setOpError('');
		try {
			const response = await fetch(adminApiPath('/api/admin/analytics/departments/rebuild'), {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ start_date: startDay, end_date: endDay }),
			});
			const json = await readApiJson<unknown>(response);
			if (!response.ok || !json.success) throw new Error(json.message || t('rebuildFailed'));
			for (let i = 0; i < 120; i += 1) {
				await new Promise((resolve) => setTimeout(resolve, 2000));
				const statusResponse = await fetch(
					adminApiPath(
						`/api/admin/analytics/departments/rebuild?start_date=${startDay}&end_date=${endDay}`
					)
				);
				const status = await readApiJson<{ day: string; run: { status: string } | null }[]>(
					statusResponse
				);
				const runs = status.data ?? [];
				if (runs.length > 0 && runs.every((item) => item.run?.status === 'success')) {
					setNotice(t('rebuildDone'));
					setRefreshToken((value) => value + 1);
					return;
				}
				if (runs.some((item) => item.run?.status === 'failed')) {
					throw new Error(t('rebuildFailed'));
				}
			}
			throw new Error(t('rebuildTimeout'));
		} catch (cause) {
			setOpError(cause instanceof Error ? cause.message : t('rebuildFailed'));
		} finally {
			setBusy('');
		}
	};

	const keyword = search.trim().toLowerCase();
	const visibleRows = useMemo(() => {
		const rows = data?.rows ?? [];
		if (!keyword) return rows;
		return rows.filter((row) =>
			[row.name, row.path].some((value) => (value ?? '').toLowerCase().includes(keyword))
		);
	}, [data, keyword]);

	/** 未分配与已删除部门不是部门行：搜索时一起隐藏，避免过滤后只剩这两行 */
	const unassigned = data?.unassigned;
	const showUnassigned =
		!keyword && Boolean(unassigned && (unassigned.requests > 0 || unassigned.totalCount > 0));
	const showDeleted = !keyword && (data?.deleted?.length ?? 0) > 0;

	/** 汇总口径：含子部门时只看顶层，避免逐层重复累加；未分配也计入总量 */
	const totals = useMemo(() => {
		const rows = data?.rows ?? [];
		const scoped = scope === 'subtree' ? rows.filter((row) => row.depth === 0) : rows;
		const sum = scoped.reduce(
			(acc, row) => addMetrics(acc, scope === 'subtree' ? row.subtree : row.direct),
			{ ...EMPTY_METRICS }
		);
		return data ? addMetrics(sum, data.unassigned) : sum;
	}, [data, scope]);

	const money = useCallback(
		(value: number) => formatGatewayMoneyCode(value, billingCurrency, 4),
		[billingCurrency]
	);
	const tokenLabel = useCallback(
		(value: number) => formatTokenCount(value, tokenDisplayMode),
		[tokenDisplayMode]
	);

	const cards = useMemo(() => {
		const loaded = Boolean(data);
		return [
			{
				key: 'requests',
				label: t('kpi.requests'),
				value: loaded ? totals.requests.toLocaleString() : '—',
				hint: t('kpi.failures', {
					count: (loaded ? totals.totalCount - totals.successCount : 0).toLocaleString(),
				}),
				icon: ArrowPathIcon,
				tone: 'bg-blue-50 text-blue-700',
			},
			{
				key: 'tokens',
				label: t('kpi.tokens'),
				value: loaded ? tokenLabel(tokensOf(totals)) : '—',
				hint: t('kpi.tokenSplit', {
					input: loaded ? tokenLabel(totals.inputTokens) : '—',
					output: loaded ? tokenLabel(totals.outputTokens) : '—',
				}),
				icon: CpuChipIcon,
				tone: 'bg-violet-50 text-violet-700',
			},
			{
				key: 'charged',
				label: t('kpi.charged'),
				value: loaded ? money(totals.chargedCost) : '—',
				hint: t('kpi.chargedHint'),
				icon: BanknotesIcon,
				tone: 'bg-indigo-50 text-indigo-700',
			},
			{
				key: 'success',
				label: t('kpi.successRate'),
				value: loaded && totals.totalCount > 0 ? `${(totals.successRate * 100).toFixed(1)}%` : '—',
				hint: t('kpi.activeHint', {
					count: (loaded ? totals.activeUsers : 0).toLocaleString(),
				}),
				icon: ShieldCheckIcon,
				tone:
					loaded && totals.totalCount > 0 && totals.successRate * 100 < 95
						? 'bg-amber-50 text-amber-700'
						: 'bg-emerald-50 text-emerald-700',
			},
		];
	}, [data, totals, t, money, tokenLabel]);

	const exportCsv = () => {
		if (!data) return;
		const rows: string[][] = [
			[
				t('columns.department'),
				t('columns.requests'),
				t('columns.tokens'),
				t('columns.charged'),
				t('columns.successRate'),
				t('columns.activeUsers'),
				'path',
			],
		];
		const push = (label: string, path: string, metrics: Metrics) => {
			rows.push([
				label,
				String(metrics.requests),
				String(tokensOf(metrics)),
				metrics.chargedCost.toFixed(6),
				`${(metrics.successRate * 100).toFixed(2)}%`,
				String(metrics.activeUsers),
				path,
			]);
		};
		for (const row of data.rows) push(row.name, row.path, scope === 'direct' ? row.direct : row.subtree);
		push(t('unassigned'), '', data.unassigned);
		for (const item of data.deleted ?? []) {
			push(`${t('deleted')} · ${item.path || item.id}`, item.path, item.metrics);
		}
		downloadCsvFile(`department-usage-${filenameTimestamp()}.csv`, csvRowsToString(rows));
	};

	const renderMetricsCells = (metrics: Metrics, rowKey: string) => (
		<>
			<td key={`${rowKey}-requests`} className="px-4 py-3 text-sm tabular-nums text-gray-900">
				{metrics.requests.toLocaleString()}
			</td>
			<td key={`${rowKey}-tokens`} className="px-4 py-3 text-sm">
				<AnalyticsTokenCount value={tokensOf(metrics)} mode={tokenDisplayMode} />
			</td>
			<td key={`${rowKey}-charged`} className="px-4 py-3 text-sm tabular-nums text-gray-600">
				{money(metrics.chargedCost)}
			</td>
			<td key={`${rowKey}-success`} className="px-4 py-3 text-sm">
				{metrics.totalCount > 0 ? (
					<span className={successRateClassName(metrics.successRate * 100)}>
						{(metrics.successRate * 100).toFixed(1)}%
					</span>
				) : (
					tCommon('noData')
				)}
			</td>
			<td key={`${rowKey}-users`} className="px-4 py-3 text-sm tabular-nums text-gray-600">
				{metrics.activeUsers.toLocaleString()}
			</td>
		</>
	);

	const scopeOptions: Scope[] = ['subtree', 'direct'];

	return (
		<div className="admin-content-workspace content-tone-analytics min-w-0 space-y-6 p-4 sm:p-6 lg:p-8">
			<div className="flex flex-wrap items-start justify-between gap-4">
				<div>
					<AdminPageTitle>{t('title')}</AdminPageTitle>
					<p className="mt-1 text-sm text-gray-500">{t('subtitle')}</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<AnalyticsRangeControl value={rangeValue} onChange={setRangeValue} />
					<button
						type="button"
						onClick={() => void refreshToday()}
						disabled={busy !== ''}
						className="inline-flex h-9 items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
					>
						<ArrowPathIcon className={`h-4 w-4 ${busy === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
						{busy === 'refresh' ? tCommon('refreshing') : t('refreshToday')}
					</button>
					<button
						type="button"
						onClick={() => void rebuild()}
						disabled={busy !== '' || !startDay || !endDay}
						className="inline-flex h-9 items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
					>
						<CalculatorIcon className="h-4 w-4" aria-hidden="true" />
						{busy === 'rebuild' ? tCommon('loadingEllipsis') : t('rebuild')}
					</button>
					<button
						type="button"
						onClick={exportCsv}
						disabled={!data || loading || loadError}
						className="inline-flex h-9 items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
					>
						<ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
						{tCommon('exportCsv')}
					</button>
				</div>
			</div>

			{data?.dataUntil ? (
				<p className="text-xs text-gray-500">{t('dataUntil', { time: formatDateTime(data.dataUntil) })}</p>
			) : null}
			{notice ? <p className="text-xs text-emerald-700">{notice}</p> : null}
			{opError ? (
				<p role="alert" className="text-xs text-red-600">
					{opError}
				</p>
			) : null}

			{loadError ? (
				<AnalyticsLoadError onRetry={() => setRefreshToken((value) => value + 1)} />
			) : (
				<>
					<div className="admin-summary-canvas grid grid-cols-2 gap-3 xl:grid-cols-4">
						{cards.map((card) => (
							<MetricCard
								key={card.key}
								label={card.label}
								value={card.value}
								hint={card.hint}
								icon={card.icon}
								tone={card.tone}
							/>
						))}
					</div>

					<div className="admin-filter-surface flex flex-wrap items-center gap-3">
						<div className="relative w-full shrink-0 sm:w-auto sm:min-w-0 sm:max-w-sm sm:flex-1">
							<MagnifyingGlassIcon
								className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-gray-400"
								aria-hidden="true"
							/>
							<input
								type="search"
								aria-label={t('search')}
								placeholder={t('search')}
								value={search}
								onChange={(event) => setSearch(event.target.value)}
								className="h-10 w-full rounded-lg border border-gray-200 bg-white pl-9 pr-3 text-sm"
							/>
						</div>
						<div
							className="flex max-w-full flex-wrap gap-1 rounded-lg bg-gray-100 p-1"
							role="group"
							aria-label={t('scope.label')}
						>
							{scopeOptions.map((option) => (
								<button
									key={option}
									type="button"
									aria-pressed={option === scope}
									onClick={() => setScope(option)}
									className={`rounded-md px-3 py-1.5 text-xs ${
										option === scope
											? 'bg-white text-gray-950 shadow-sm'
											: 'text-gray-500 hover:text-gray-900'
									}`}
								>
									{t(`scope.${option}`)}
								</button>
							))}
						</div>
						<AnalyticsTokenDisplayPicker
							value={tokenDisplayMode}
							onChange={setTokenDisplayMode}
							label=""
						/>
						<span className="text-xs text-gray-500">{t('matching', { count: visibleRows.length })}</span>
					</div>

					<div className="admin-content-panel admin-table-surface overflow-hidden rounded-xl border border-gray-200 bg-white">
						<div className="overflow-x-auto">
							{/* 窄屏不给数字列压缩到互相挤压：定最小宽度，让外层横向滚动 */}
							<table className="admin-data-table w-full min-w-[760px] table-fixed divide-y divide-gray-200">
								<thead className="bg-gray-50">
									<tr>
										{[
											t('columns.department'),
											t('columns.requests'),
											t('columns.tokens'),
											t('columns.charged'),
											t('columns.successRate'),
											t('columns.activeUsers'),
										].map((label, index) => (
											<th
												key={label}
												className={`whitespace-nowrap px-4 py-3 text-left text-xs font-medium normal-case tracking-normal text-gray-500 ${
													index === 0 ? 'w-[35%]' : 'w-[13%]'
												}`}
											>
												{label}
											</th>
										))}
									</tr>
								</thead>
								<tbody className="divide-y divide-gray-200 bg-white">
									{visibleRows.map((row) => {
										const metrics = scope === 'direct' ? row.direct : row.subtree;
										return (
											<tr key={row.id} className="hover:bg-gray-50">
												<td className="px-4 py-3 text-sm">
													<div
														className="min-w-0"
														style={{ paddingLeft: `${row.depth * 16}px` }}
													>
														<Link
															href={`/gateway/users?department_id=${encodeURIComponent(row.id)}`}
															className="font-medium text-gray-900 hover:underline"
														>
															{row.name}
														</Link>
														{row.path && row.path !== row.name ? (
															<div className="truncate text-xs text-gray-500">{row.path}</div>
														) : null}
													</div>
												</td>
												{renderMetricsCells(metrics, row.id)}
											</tr>
										);
									})}
									{showUnassigned && data ? (
										<tr className="bg-amber-50/50">
											<td className="px-4 py-3 text-sm">
												<div className="font-medium text-amber-900">{t('unassigned')}</div>
												<div className="truncate text-xs text-amber-700/80">{t('unassignedHint')}</div>
											</td>
											{renderMetricsCells(data.unassigned, '__unassigned__')}
										</tr>
									) : null}
									{showDeleted
										? (data?.deleted ?? []).map((item) => (
												<tr key={item.id} className="bg-gray-50 text-gray-500">
													<td className="px-4 py-3 text-sm">
														<div className="font-medium text-gray-600">{t('deleted')}</div>
														<div className="truncate text-xs text-gray-500">{item.path || item.id}</div>
													</td>
													{renderMetricsCells(item.metrics, item.id)}
												</tr>
											))
										: null}
								</tbody>
							</table>
						</div>
						{loading ? (
							<div className="py-12 text-center text-sm text-gray-500">{tCommon('loading')}</div>
						) : null}
						{!loading && visibleRows.length === 0 && !showUnassigned && !showDeleted ? (
							<div className="py-12 text-center text-sm text-gray-500">
								{keyword ? t('noMatch') : t('empty')}
							</div>
						) : null}
					</div>
				</>
			)}
		</div>
	);
}
