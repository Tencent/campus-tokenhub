'use client';

/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 导入记录：每次导入（含部分失败）都留一条任务，结果文件可反复下载。
 *
 * 明细也按「错误在前」展示，和下载到的结果文件排序一致，避免两处看起来不一样。
 * 只读：记录只能看与下载，不提供删除（审计线索不该被随手抹掉）。
 */
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { adminApiPath } from '@/lib/admin-browser-path';
import { readJson } from '@/lib/api-json';
import { useAdminDialog } from '@/components/use-admin-dialog';
import { useGatewayDateTime } from '@/lib/use-gateway-datetime';
import { ImportPreviewTable, type ImportTableRow } from './import-preview-table';

type JobStatus = 'completed' | 'partial' | 'failed';

type JobSummary = {
	id: string;
	fileName: string;
	actorId: string;
	actorName: string | null;
	totalRows: number;
	successCount: number;
	errorCount: number;
	status: JobStatus;
	createdAt: string;
};

type JobRow = {
	row: number;
	username: string;
	name: string;
	email: string;
	department_path: string;
	rpm: number | null;
	tpm: number | null;
	status: 'created' | 'linked' | 'existing' | 'failed';
	error: string | null;
};

type JobDetail = JobSummary & { rows: JobRow[] };

const PAGE_SIZE = 10;

interface Props {
	open: boolean;
	onClose: () => void;
}

export function ImportRecordsDialog({ open, onClose }: Props) {
	const t = useTranslations('users');
	const tCommon = useTranslations('common');
	const { formatDateTime } = useGatewayDateTime();
	const [jobs, setJobs] = useState<JobSummary[]>([]);
	const [total, setTotal] = useState(0);
	const [page, setPage] = useState(1);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [detail, setDetail] = useState<JobDetail | null>(null);
	const dialogRef = useAdminDialog(open, busy, onClose);

	const statusLabel = (status: JobStatus) =>
		status === 'completed'
			? t('importStatusCompleted')
			: status === 'failed'
				? t('importStatusFailed')
				: t('importStatusPartial');

	const rowStatusLabel = (status: JobRow['status']) => {
		switch (status) {
			case 'created':
				return t('importRowCreated');
			case 'linked':
				return t('importRowLinked');
			case 'existing':
				return t('importRowExisting');
			default:
				return t('importStatusFailed');
		}
	};

	useEffect(() => {
		if (!open) return;
		setPage(1);
		setDetail(null);
	}, [open]);

	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		setBusy(true);
		setError('');
		void (async () => {
			try {
				const response = await fetch(
					adminApiPath(`/api/admin/users/import/jobs?page=${page}&page_size=${PAGE_SIZE}`)
				);
				const data = await readJson<{ success?: boolean; data?: JobSummary[]; total?: number; message?: string }>(
					response
				);
				if (!response.ok || !data.success) throw new Error(data.message || '加载导入记录失败');
				if (cancelled) return;
				setJobs(data.data ?? []);
				setTotal(data.total ?? 0);
			} catch (cause) {
				if (!cancelled) setError(cause instanceof Error ? cause.message : '加载导入记录失败');
			} finally {
				if (!cancelled) setBusy(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [open, page]);

	const openDetail = async (id: string) => {
		setBusy(true);
		setError('');
		try {
			const response = await fetch(adminApiPath(`/api/admin/users/import/jobs/${id}`));
			const data = await readJson<{ success?: boolean; data?: JobDetail; message?: string }>(response);
			if (!response.ok || !data.success || !data.data) throw new Error(data.message || '加载明细失败');
			setDetail(data.data);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : '加载明细失败');
		} finally {
			setBusy(false);
		}
	};

	if (!open) {
		return null;
	}

	const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
	const detailRows: ImportTableRow[] = (detail?.rows ?? []).map((row) => ({
		row: row.row,
		username: row.username,
		name: row.name,
		email: row.email,
		department_path: row.department_path,
		rpm: row.rpm,
		tpm: row.tpm,
		ok: !row.error,
		message: row.error ?? rowStatusLabel(row.status),
	}));

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/40 p-3 sm:p-6">
			<div
				ref={dialogRef}
				tabIndex={-1}
				role="dialog"
				aria-modal="true"
				aria-labelledby="import-records-title"
				className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-panel outline-none sm:max-h-[calc(100dvh-3rem)]"
			>
				<div className="flex items-start justify-between gap-4 border-b px-6 py-4">
					<div>
						<h2 id="import-records-title" className="text-base font-medium text-gray-900">
							{t('importRecords')}
						</h2>
						<p className="mt-1 text-xs text-gray-500">{t('importRecordsHint')}</p>
					</div>
					<button
						type="button"
						onClick={onClose}
						aria-label={tCommon('close')}
						className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100"
					>
						<XMarkIcon className="h-5 w-5" aria-hidden />
					</button>
				</div>

				<div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-4">
					{error ? (
						<div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-700">
							{error}
						</div>
					) : null}

					{detail ? (
						<section className="space-y-2">
							<button
								type="button"
								onClick={() => setDetail(null)}
								className="text-xs font-medium text-gray-600 underline hover:text-gray-900"
							>
								{t('importBackToList')}
							</button>
							<div className="flex flex-wrap items-center gap-2 text-xs">
								<span className="font-medium text-gray-900">{detail.fileName || '—'}</span>
								<span className="text-gray-500">{formatDateTime(detail.createdAt)}</span>
								<span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700">
									{t('importResultSuccess', { count: detail.successCount })}
								</span>
								{detail.errorCount > 0 ? (
									<span className="rounded-full bg-red-50 px-2 py-0.5 text-red-600">
										{t('importResultFailed', { count: detail.errorCount })}
									</span>
								) : null}
								<a
									href={adminApiPath(`/api/admin/users/import/jobs/${detail.id}/result`)}
									download
									className="ml-auto inline-flex h-8 items-center rounded-lg border border-gray-300 bg-white px-2.5 font-medium text-gray-700 hover:bg-gray-50"
								>
									{t('importDownloadResult')}
								</a>
							</div>
							<ImportPreviewTable rows={detailRows} />
						</section>
					) : (
						<section className="space-y-2">
							<div className="overflow-x-auto rounded-lg border border-gray-200">
								<table className="min-w-full border-collapse text-xs">
									<thead className="bg-gray-50 text-gray-500">
										<tr>
											<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('importColTime')}</th>
											<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('importColFile')}</th>
											<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('importColOperator')}</th>
											<th className="whitespace-nowrap px-3 py-2 text-right font-medium">{t('importColTotal')}</th>
											<th className="whitespace-nowrap px-3 py-2 text-right font-medium">{t('importColSuccess')}</th>
											<th className="whitespace-nowrap px-3 py-2 text-right font-medium">{t('importColFailed')}</th>
											<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('importStatus')}</th>
											<th className="whitespace-nowrap px-3 py-2 text-right font-medium">{t('importColActions')}</th>
										</tr>
									</thead>
									<tbody>
										{jobs.length === 0 && !busy ? (
											<tr>
												<td colSpan={8} className="px-3 py-6 text-center text-gray-500">
													{t('importRecordsEmpty')}
												</td>
											</tr>
										) : null}
										{jobs.map((job) => (
											<tr key={job.id} className="border-t border-gray-100">
												<td className="whitespace-nowrap px-3 py-2 text-gray-600">
													{formatDateTime(job.createdAt)}
												</td>
												<td className="max-w-[14rem] truncate px-3 py-2 text-gray-900" title={job.fileName}>
													{job.fileName || '—'}
												</td>
												<td className="max-w-[10rem] truncate px-3 py-2 text-gray-600" title={job.actorName ?? job.actorId}>
													{job.actorName || job.actorId}
												</td>
												<td className="px-3 py-2 text-right text-gray-600">{job.totalRows}</td>
												<td className="px-3 py-2 text-right text-emerald-700">{job.successCount}</td>
												<td className="px-3 py-2 text-right text-red-600">{job.errorCount}</td>
												<td className="whitespace-nowrap px-3 py-2">
													<span
														className={
															job.status === 'completed'
																? 'text-emerald-700'
																: job.status === 'failed'
																	? 'text-red-600'
																	: 'text-amber-700'
														}
													>
														{statusLabel(job.status)}
													</span>
												</td>
												<td className="whitespace-nowrap px-3 py-2 text-right">
													<button
														type="button"
														onClick={() => void openDetail(job.id)}
														className="text-xs font-medium text-gray-700 underline hover:text-gray-900"
													>
														{t('importView')}
													</button>
													<a
														href={adminApiPath(`/api/admin/users/import/jobs/${job.id}/result`)}
														download
														className="ml-3 text-xs font-medium text-gray-700 underline hover:text-gray-900"
													>
														{t('importDownload')}
													</a>
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>

							{totalPages > 1 ? (
								<div className="flex items-center justify-end gap-2 text-xs text-gray-600">
									<button
										type="button"
										onClick={() => setPage((value) => Math.max(1, value - 1))}
										disabled={page <= 1 || busy}
										className="rounded-md border border-gray-200 bg-white px-2.5 py-1 disabled:opacity-40"
									>
										{tCommon('previous')}
									</button>
									<span>
										{page} / {totalPages}
									</span>
									<button
										type="button"
										onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
										disabled={page >= totalPages || busy}
										className="rounded-md border border-gray-200 bg-white px-2.5 py-1 disabled:opacity-40"
									>
										{tCommon('next')}
									</button>
								</div>
							) : null}
						</section>
					)}
				</div>

				<div className="flex justify-end gap-2 border-t px-6 py-4">
					<button
						type="button"
						onClick={onClose}
						className="h-9 rounded-lg border border-gray-300 bg-white px-3 text-xs font-medium text-gray-700 hover:bg-gray-50"
					>
						{tCommon('close')}
					</button>
				</div>
			</div>
		</div>
	);
}
