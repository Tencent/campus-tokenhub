'use client';

/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 用户导入弹窗：模板下载 → 选文件 → 预览校验 → 确认导入 → 结果下载。
 *
 * 设计取舍：
 * - **先预览再导入**：选择文件后立刻调 `preview`（不写库、不建部门），把逐行问题摆出来；
 *   有任何一行不通过就禁用「确认导入」，避免「导一半停一半」。
 * - 导入时把同一个文件再传一次（服务端重新校验），前端不持有可信的校验结果；
 *   文件只有几百 KB，省掉一套服务端暂存。
 * - 导入完成后不关弹窗：管理员能马上看到结果并下载结果文件，也能一键跳到导入记录。
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { adminApiPath } from '@/lib/admin-browser-path';
import { readJson } from '@/lib/api-json';
import { useAdminDialog } from '@/components/use-admin-dialog';
import { ImportPreviewTable, type ImportTableRow } from './import-preview-table';

type PreviewRow = {
	row: number;
	username: string;
	name: string;
	email: string;
	department_path: string;
	has_password: boolean;
	rpm: number | null;
	tpm: number | null;
	user_type?: 'student' | 'teacher';
	ok: boolean;
	issues: string[];
};

type PreviewState = {
	fileName: string;
	summary: { total: number; valid: number; invalid: number };
	rows: PreviewRow[];
};

type ImportResultState = {
	job: {
		id: string;
		fileName: string;
		totalRows: number;
		successCount: number;
		errorCount: number;
		status: 'completed' | 'partial' | 'failed';
		createdAt: string;
	};
	results: Array<{ ok: boolean; row: number; username: string; status?: string; error?: string }>;
};

/** 导入结果行的状态文案：与结果文件里的口径保持一致 */
const STATUS_LABEL: Record<string, string> = {
	created: '创建成功',
	linked: '已关联（补建本地账号）',
	existing: '已存在（仅更新资料与部门）',
	failed: '失败',
};

interface Props {
	open: boolean;
	onClose: () => void;
	/** 导入成功后让父级刷新用户列表 */
	onImported: () => void;
	onOpenRecords: () => void;
}

export function UserImportDialog({ open, onClose, onImported, onOpenRecords }: Props) {
	const t = useTranslations('users');
	const tCommon = useTranslations('common');
	const [file, setFile] = useState<File | null>(null);
	const [preview, setPreview] = useState<PreviewState | null>(null);
	const [previewBusy, setPreviewBusy] = useState(false);
	const [importBusy, setImportBusy] = useState(false);
	const [result, setResult] = useState<ImportResultState | null>(null);
	const [error, setError] = useState('');
	const [onlyErrors, setOnlyErrors] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);
	const busy = previewBusy || importBusy;
	const dialogRef = useAdminDialog(open, busy, onClose);

	useEffect(() => {
		if (!open) return;
		setFile(null);
		setPreview(null);
		setResult(null);
		setError('');
		setOnlyErrors(false);
		if (inputRef.current) inputRef.current.value = '';
	}, [open]);

	if (!open) {
		return null;
	}

	const runPreview = async (nextFile: File) => {
		setFile(nextFile);
		setPreview(null);
		setResult(null);
		setError('');
		setPreviewBusy(true);
		try {
			const form = new FormData();
			form.append('file', nextFile);
			const response = await fetch(adminApiPath('/api/admin/users/import/preview'), {
				method: 'POST',
				body: form,
			});
			const data = await readJson<PreviewState & { success?: boolean; message?: string }>(response);
			if (!response.ok || !data.success) throw new Error(data.message || '预览失败');
			setPreview({ fileName: data.fileName, summary: data.summary, rows: data.rows });
			setOnlyErrors(data.summary.invalid > 0);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : '预览失败');
		} finally {
			setPreviewBusy(false);
		}
	};

	const runImport = async () => {
		if (!file) return;
		setImportBusy(true);
		setError('');
		try {
			const form = new FormData();
			form.append('file', file);
			const response = await fetch(adminApiPath('/api/admin/users/import'), {
				method: 'POST',
				body: form,
			});
			const data = await readJson<ImportResultState & { success?: boolean; message?: string }>(response);
			if (!response.ok || !data.success || !data.job) {
				throw new Error(data.message || '导入失败');
			}
			setResult({ job: data.job, results: data.results ?? [] });
			onImported();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : '导入失败');
		} finally {
			setImportBusy(false);
		}
	};

	const previewRows: ImportTableRow[] = (preview?.rows ?? [])
		.map((row) => ({
			row: row.row,
			username: row.username,
			name: row.name,
			email: row.email,
			department_path: row.department_path,
			rpm: row.rpm,
			tpm: row.tpm,
			user_type: row.user_type,
			ok: row.ok,
			message: row.ok ? t('importRowOk') : row.issues.join('；'),
		}))
		.filter((row) => (onlyErrors ? !row.ok : true));

	const resultRows: ImportTableRow[] = (result?.results ?? []).map((item) => {
		const source = preview?.rows.find((row) => row.row === item.row);
		return {
			row: item.row,
			username: item.username,
			name: source?.name ?? '',
			email: source?.email ?? '',
			department_path: source?.department_path ?? '',
			rpm: source?.rpm ?? null,
			tpm: source?.tpm ?? null,
			user_type: source?.user_type,
			ok: item.ok,
			message: item.ok ? (STATUS_LABEL[item.status ?? 'created'] ?? item.status ?? '') : (item.error ?? '导入失败'),
		};
	});

	const blocked = Boolean(preview && preview.summary.invalid > 0);

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/40 p-3 sm:p-6">
			<div
				ref={dialogRef}
				tabIndex={-1}
				role="dialog"
				aria-modal="true"
				aria-labelledby="user-import-title"
				className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-panel outline-none sm:max-h-[calc(100dvh-3rem)]"
			>
				<div className="flex items-start justify-between gap-4 border-b px-6 py-4">
					<div>
						<h2 id="user-import-title" className="text-base font-medium text-gray-900">
							{t('importUsers')}
						</h2>
						<p className="mt-1 text-xs text-gray-500">{t('importHelp')}</p>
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

				<div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
					<div className="flex flex-wrap items-center gap-3">
						<a
							href={adminApiPath('/api/admin/users/import-template')}
							download
							className="inline-flex h-9 items-center rounded-lg border border-gray-300 bg-white px-3 text-xs font-medium text-gray-700 hover:bg-gray-50"
						>
							{t('importTemplate')}
						</a>
						<span className="text-xs text-gray-500">{t('importTemplateHint')}</span>
					</div>

					<label className="flex h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lg border border-dashed border-gray-300 px-3 text-xs text-gray-600 hover:border-gray-400 hover:bg-gray-50">
						<span className="truncate">{file ? file.name : t('importChooseFile')}</span>
						<span className="shrink-0 rounded-md border border-gray-300 bg-white px-2 py-1 text-gray-700">
							{t('importBrowse')}
						</span>
						<input
							ref={inputRef}
							type="file"
							accept=".xlsx"
							className="sr-only"
							disabled={busy}
							onChange={(event) => {
								const nextFile = event.target.files?.[0];
								if (nextFile) void runPreview(nextFile);
							}}
						/>
					</label>

					{error ? (
						<div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-700">
							{error}
						</div>
					) : null}

					{previewBusy ? <p className="text-xs text-gray-500">{t('importPreviewing')}</p> : null}

					{preview && !result ? (
						<section className="space-y-2">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex flex-wrap items-center gap-2 text-xs">
									<span className="font-medium text-gray-900">{t('importPreviewTitle')}</span>
									<span className="rounded-full bg-gray-100 px-2 py-0.5 text-gray-600">
										{t('importSummary', { total: preview.summary.total })}
									</span>
									<span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700">
										{t('importValidCount', { count: preview.summary.valid })}
									</span>
									{preview.summary.invalid > 0 ? (
										<span className="rounded-full bg-red-50 px-2 py-0.5 text-red-600">
											{t('importInvalidCount', { count: preview.summary.invalid })}
										</span>
									) : null}
								</div>
								<label className="flex items-center gap-2 text-xs text-gray-600">
									<input
										type="checkbox"
										checked={onlyErrors}
										onChange={(event) => setOnlyErrors(event.target.checked)}
										className="h-3.5 w-3.5 rounded border-gray-300"
									/>
									{t('importErrorsOnly')}
								</label>
							</div>

							{blocked ? (
								<div role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
									{t('importBlockedHint', { count: preview.summary.invalid })}
								</div>
							) : null}

							<ImportPreviewTable rows={previewRows} />
						</section>
					) : null}

					{result ? (
						<section className="space-y-2">
							<div className="flex flex-wrap items-center gap-2 text-xs">
								<span className="font-medium text-gray-900">{t('importResultTitle')}</span>
								<span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700">
									{t('importResultSuccess', { count: result.job.successCount })}
								</span>
								{result.job.errorCount > 0 ? (
									<span className="rounded-full bg-red-50 px-2 py-0.5 text-red-600">
										{t('importResultFailed', { count: result.job.errorCount })}
									</span>
								) : null}
							</div>
							<ImportPreviewTable rows={resultRows} />
						</section>
					) : null}
				</div>

				<div className="flex flex-wrap items-center justify-between gap-3 border-t px-6 py-4">
					<button
						type="button"
						onClick={onOpenRecords}
						className="text-xs font-medium text-gray-600 underline hover:text-gray-900"
					>
						{t('importRecords')}
					</button>
					<div className="flex flex-wrap items-center gap-2">
						{result ? (
							<a
								href={adminApiPath(`/api/admin/users/import/jobs/${result.job.id}/result`)}
								download
								className="inline-flex h-9 items-center rounded-lg border border-gray-300 bg-white px-3 text-xs font-medium text-gray-700 hover:bg-gray-50"
							>
								{t('importDownloadResult')}
							</a>
						) : null}
						<button
							type="button"
							onClick={onClose}
							disabled={busy}
							className="h-9 rounded-lg border border-gray-300 bg-white px-3 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
						>
							{tCommon('close')}
						</button>
						{result ? null : (
							<button
								type="button"
								onClick={() => void runImport()}
								disabled={busy || !preview || blocked}
								className="h-9 rounded-lg bg-gray-900 px-3 text-xs font-medium text-white disabled:opacity-50"
							>
								{importBusy ? t('importRunning') : t('importConfirm')}
							</button>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
