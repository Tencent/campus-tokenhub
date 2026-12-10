'use client';

/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-10.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 访问来源限制：模型接口的 IP 白名单（全校级）。
 *
 * 配置写在 `system_config.MODEL_API_IP_ALLOWLIST`，proxy 在鉴权后校验客户端 IP；
 * 这里只做读取与保存，不参与请求链路，保存后 30 秒内生效（proxy 侧进程内缓存）。
 *
 * 语义：留空 = 不限制，保持升级前后行为一致；命中拒绝返回 403 `gateway.ip_restricted`。
 */
import { useEffect, useState } from 'react';
import { adminApiPath } from '@/lib/admin-browser-path';

const CONFIG_KEY = 'MODEL_API_IP_ALLOWLIST';

type ConfigRow = { key: string; value?: string | null; description?: string | null };

type LoadState = 'loading' | 'ready' | 'error';

export default function SecurityPage() {
	const [state, setState] = useState<LoadState>('loading');
	const [saved, setSaved] = useState('');
	const [draft, setDraft] = useState('');
	const [saving, setSaving] = useState(false);
	const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

	useEffect(() => {
		let cancelled = false;
		async function load(): Promise<void> {
			try {
				const response = await fetch(adminApiPath('/api/admin/config'));
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const body = (await response.json()) as { data?: ConfigRow[] };
				const row = (body.data ?? []).find((item) => item.key === CONFIG_KEY);
				if (cancelled) return;
				const value = row?.value?.trim() ?? '';
				setSaved(value);
				setDraft(value);
				setState('ready');
			} catch {
				if (!cancelled) setState('error');
			}
		}
		void load();
		return () => {
			cancelled = true;
		};
	}, []);

	async function save(): Promise<void> {
		setSaving(true);
		setMessage(null);
		try {
			const response = await fetch(adminApiPath('/api/admin/config'), {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ key: CONFIG_KEY, value: draft.trim() }),
			});
			const body = (await response.json()) as { success?: boolean; message?: string };
			if (!response.ok || !body.success) {
				setMessage({ kind: 'error', text: body.message || `保存失败（HTTP ${response.status}）` });
				return;
			}
			setSaved(draft.trim());
			setMessage({ kind: 'ok', text: '已保存，约 30 秒内对全部模型接口生效。' });
		} catch {
			setMessage({ kind: 'error', text: '保存失败，请检查网络后重试。' });
		} finally {
			setSaving(false);
		}
	}

	const dirty = draft.trim() !== saved;
	const count = draft
		.split(/[\s,;]+/)
		.map((item) => item.trim())
		.filter(Boolean).length;

	return (
		<div className="p-6">
			<h1 className="text-xl font-semibold text-gray-900">访问来源限制</h1>
			<p className="mt-2 max-w-3xl text-sm text-gray-600">
				限制模型接口（<code className="rounded bg-gray-100 px-1">/v1/*</code>）只允许校内网络访问。
				命中名单之外的来源会返回 403，错误码 <code className="rounded bg-gray-100 px-1">gateway.ip_restricted</code>。
			</p>

			<div className="mt-6 max-w-3xl rounded-lg border border-gray-200 bg-white p-4">
				<label htmlFor="ip-allowlist" className="text-sm font-medium text-gray-800">
					IP / CIDR 白名单
				</label>
				<p className="mt-1 text-xs text-gray-500">
					一行一个，或用英文逗号分隔；支持 IPv4 与 IPv6 网段，例如{' '}
					<code className="rounded bg-gray-100 px-1">10.0.0.0/8</code>、
					<code className="rounded bg-gray-100 px-1">202.116.64.0/19</code>。
					留空表示不限制。
				</p>

				{state === 'loading' && <p className="mt-4 text-sm text-gray-500">加载中…</p>}
				{state === 'error' && (
					<p className="mt-4 text-sm text-red-600">配置读取失败，请刷新页面重试。</p>
				)}
				{state === 'ready' && (
					<>
						<textarea
							id="ip-allowlist"
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
							rows={6}
							placeholder={'10.0.0.0/8\n202.116.64.0/19'}
							className="mt-3 w-full rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
						/>
						<div className="mt-2 flex items-center justify-between text-xs text-gray-500">
							<span>当前 {count} 条规则{draft.trim() ? '' : '（未配置，不限制）'}</span>
							{dirty && <span className="text-amber-600">有未保存的修改</span>}
						</div>

						<div className="mt-4 flex items-center gap-3">
							<button
								type="button"
								onClick={() => void save()}
								disabled={saving || !dirty}
								className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
							>
								{saving ? '保存中…' : '保存'}
							</button>
							{dirty && (
								<button
									type="button"
									onClick={() => {
										setDraft(saved);
										setMessage(null);
									}}
									className="text-sm text-gray-600 hover:text-gray-900"
								>
									还原
								</button>
							)}
						</div>
					</>
				)}

				{message && (
					<p
						className={`mt-3 text-sm ${message.kind === 'ok' ? 'text-emerald-600' : 'text-red-600'}`}
					>
						{message.text}
					</p>
				)}
			</div>

			<div className="mt-6 max-w-3xl rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs leading-6 text-amber-800">
				<p className="font-medium">注意事项</p>
				<ul className="mt-1 list-disc space-y-1 pl-5">
					<li>名单为空时不限制，建议先配好学校出口网段再启用。</li>
					<li>Nginx / 网关需透传真实客户端 IP（`X-Forwarded-For` / `X-Real-IP`），否则只会看到反代地址。</li>
					<li>`/v1/me`、`/v1/models` 不受限制，方便排查自身账号与模型列表。</li>
					<li>配置写错（无法解析）的条目会被忽略并打告警；全部写错时按未配置处理。</li>
				</ul>
			</div>
		</div>
	);
}
