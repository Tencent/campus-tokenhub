'use client';

/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-24.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 请求日志详情里的「输入 / 输出正文」折叠块。
 *
 * 数据来自 `GET /api/admin/request-logs/:id/content`：
 * - `captured`：正常展示；
 * - `truncated`：分别提示哪一侧被截断；
 * - `missing`：说明「本次调用未留存正文」，与日志不存在区分。
 *
 * 默认展开：学校反馈「后台看不到输入输出」，折叠状态下极易被当成没有该功能。
 * 正文最大 64 KB，展开后由 `pre` 自身限高滚动（`max-h-72`），不会撑爆详情面板。
 */
import { useCallback, useEffect, useState } from 'react';
import { adminApiPath } from '@/lib/admin-browser-path';

type RequestContentState = 'captured' | 'truncated' | 'missing';

type RequestContentPayload = {
	requestLogId: string;
	createdAt: string;
	state: RequestContentState;
	inputText: string | null;
	outputText: string | null;
	inputChars: number | null;
	outputChars: number | null;
	inputTruncated: boolean;
	outputTruncated: boolean;
};

type LoadState =
	| { kind: 'idle' }
	| { kind: 'loading' }
	| { kind: 'error'; message: string }
	| { kind: 'ready'; data: RequestContentPayload };

function ContentBlock({
	label,
	text,
	chars,
	truncated,
}: {
	label: string;
	text: string | null;
	chars: number | null;
	truncated: boolean;
}) {
	return (
		<div className="mt-3">
			<div className="flex items-center gap-2 text-[11px] text-slate-500">
				<span className="font-medium text-slate-600">{label}</span>
				{chars != null && <span>{chars} 字符</span>}
				{truncated && <span className="text-amber-600">已截断</span>}
			</div>
			<pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
				{text?.trim() ? text : '（空）'}
			</pre>
		</div>
	);
}

export function RequestContentSection({ requestLogId }: { requestLogId: string }) {
	// 默认展开：折叠时老师以为后台没有正文，反馈过「看不到输入输出」
	const [open, setOpen] = useState(true);
	const [state, setState] = useState<LoadState>({ kind: 'idle' });

	const load = useCallback(async (): Promise<void> => {
		setState({ kind: 'loading' });
		try {
			const response = await fetch(
				adminApiPath(`/api/admin/request-logs/${encodeURIComponent(requestLogId)}/content`)
			);
			if (!response.ok) {
				setState({ kind: 'error', message: `加载失败（HTTP ${response.status}）` });
				return;
			}
			const data = (await response.json()) as RequestContentPayload;
			setState({ kind: 'ready', data });
		} catch {
			setState({ kind: 'error', message: '加载失败，请稍后重试' });
		}
	}, [requestLogId]);

	useEffect(() => {
		if (open && state.kind === 'idle') void load();
	}, [open, state.kind, load]);

	async function toggle(): Promise<void> {
		const next = !open;
		setOpen(next);
		if (next && state.kind === 'idle') await load();
	}

	return (
		<div className="mt-4 rounded-lg border border-slate-200 bg-white">
			<button
				type="button"
				onClick={() => void toggle()}
				aria-expanded={open}
				className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50"
			>
				<span>
					输入 / 输出正文
					{state.kind === 'ready' && state.data.state !== 'missing' && (
						<span className="ml-2 font-normal text-slate-500">
							输入 {state.data.inputChars ?? 0} 字符 / 输出 {state.data.outputChars ?? 0} 字符
						</span>
					)}
				</span>
				<span className="text-slate-400">{open ? '收起' : '展开'}</span>
			</button>

			{open && (
				<div className="border-t border-slate-100 px-3 pb-3">
					{state.kind === 'loading' && <p className="mt-3 text-xs text-slate-500">加载中…</p>}
					{state.kind === 'error' && <p className="mt-3 text-xs text-red-600">{state.message}</p>}
					{state.kind === 'ready' && state.data.state === 'missing' && (
						<p className="mt-3 text-xs text-slate-500">
							本次调用未留存正文（可能未开启捕获、被队列丢弃或写入失败）。
						</p>
					)}
					{state.kind === 'ready' && state.data.state !== 'missing' && (
						<>
							<ContentBlock
								label="输入"
								text={state.data.inputText}
								chars={state.data.inputChars}
								truncated={state.data.inputTruncated}
							/>
							<ContentBlock
								label="输出"
								text={state.data.outputText}
								chars={state.data.outputChars}
								truncated={state.data.outputTruncated}
							/>
						</>
					)}
				</div>
			)}
		</div>
	);
}
