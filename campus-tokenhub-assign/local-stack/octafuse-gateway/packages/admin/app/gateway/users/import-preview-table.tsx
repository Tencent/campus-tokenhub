'use client';

/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 导入表格预览：上传文件的校验结果、以及历史任务的结果明细，共用这一张表。
 *
 * 行号列刻意保留：报错文案里的「第 N 行」就是 Excel 里的行号，管理员照着改就行。
 * 有问题的行浅红底 + 红色文案；只看问题行的开关在调用方控制。
 */
import { useTranslations } from 'next-intl';

export type ImportTableRow = {
	/** 原 Excel 行号（1 基） */
	row: number;
	username: string;
	name: string;
	email: string;
	department_path: string;
	rpm: number | null;
	tpm: number | null;
	user_type?: 'student' | 'teacher';
	ok: boolean;
	/** 通过时的状态文案，或失败原因 */
	message: string;
};

const COLUMN_WIDTHS = 'w-10';

export function ImportPreviewTable({ rows }: { rows: ImportTableRow[] }) {
	const t = useTranslations('users');

	if (rows.length === 0) {
		return (
			<div className="rounded-lg border border-gray-200 px-4 py-6 text-center text-xs text-gray-500">
				{t('importNoRows')}
			</div>
		);
	}

	return (
		<div className="max-h-[46vh] overflow-auto rounded-lg border border-gray-200">
			<table className="min-w-full border-collapse text-xs">
				<thead className="sticky top-0 z-10 bg-gray-50 text-gray-500">
					<tr>
						<th className={`${COLUMN_WIDTHS} whitespace-nowrap px-2 py-2 text-left font-medium`}>
							{t('importRowHeader')}
						</th>
						<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('importColUsername')}</th>
						<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('importColName')}</th>
						<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('importColEmail')}</th>
						<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('importColDepartment')}</th>
						<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('importColRpm')}</th>
						<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('importColTpm')}</th>
						<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('identity')}</th>
						<th className="whitespace-nowrap px-3 py-2 text-left font-medium">{t('importStatus')}</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr
							key={`${row.row}-${row.username}`}
							className={row.ok ? 'border-t border-gray-100' : 'border-t border-red-100 bg-red-50/60'}
						>
							<td className="px-2 py-1.5 align-top text-gray-400">{row.row}</td>
							<td className="max-w-[10rem] truncate px-3 py-1.5 align-top font-mono text-gray-900" title={row.username}>
								{row.username || '—'}
							</td>
							<td className="max-w-[8rem] truncate px-3 py-1.5 align-top text-gray-700" title={row.name}>
								{row.name || '—'}
							</td>
							<td className="max-w-[12rem] truncate px-3 py-1.5 align-top text-gray-600" title={row.email}>
								{row.email || '—'}
							</td>
							<td className="max-w-[14rem] truncate px-3 py-1.5 align-top text-gray-600" title={row.department_path}>
								{row.department_path || '—'}
							</td>
							<td className="px-3 py-1.5 align-top text-gray-600">{row.rpm ?? '—'}</td>
							<td className="px-3 py-1.5 align-top text-gray-600">{row.tpm ?? '—'}</td>
							<td className="px-3 py-1.5 align-top">{row.user_type ? t(row.user_type) : '—'}</td>
							<td
								className={`max-w-[16rem] px-3 py-1.5 align-top ${row.ok ? 'text-emerald-700' : 'text-red-600'}`}
								title={row.message}
							>
								{row.message || '—'}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
