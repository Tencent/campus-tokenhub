'use client';

/**
 * campus-tokenhub: 模型「思考级别」配置面板。
 * 位于编辑模型弹窗「输入 / 输出」下方，读写 metadata.reasoning_levels。
 */

import { useId } from 'react';
import { TrashIcon } from '@heroicons/react/24/outline';
import {
	REASONING_LEVEL_TIERS,
	defaultReasoningLevelsConfig,
	parseReasoningLevels,
	serializeReasoningLevels,
	type ReasoningLevelsConfig,
} from '@octafuse/core/reasoning-levels';

const inputClass =
	'h-9 w-full min-w-0 rounded-md border border-gray-200 bg-white px-2.5 text-sm text-gray-900 outline-none focus:border-gray-500 focus:ring-2 focus:ring-gray-500/10 disabled:bg-gray-50 disabled:text-gray-500';

export type ReasoningLevelsPanelProps = {
	/** 模型 metadata 的原始 JSON 字符串（来自 formData.metadata） */
	metadata: string;
	/** 整段 metadata 字符串回填 */
	onMetadataChange: (metadata: string) => void;
	disabled?: boolean;
};

export function ReasoningLevelsPanel({
	metadata,
	onMetadataChange,
	disabled = false,
}: ReasoningLevelsPanelProps) {
	const id = useId();
	const config = parseReasoningLevels(metadata);
	const enabled = config?.enabled === true;
	const levels = config?.levels ?? [];

	const write = (next: ReasoningLevelsConfig | null) => {
		onMetadataChange(serializeReasoningLevels(metadata, next) ?? '');
	};

	const toggleEnabled = () => {
		if (config) write({ ...config, enabled: !config.enabled });
		else write(defaultReasoningLevelsConfig());
	};

	const updateLevel = (
		index: number,
		patch: Partial<{ tier: string; api_value: string }>
	) => {
		if (!config) return;
		write({
			...config,
			levels: config.levels.map((level, i) =>
				i === index ? { ...level, ...patch } : level
			),
		});
	};

	const setDefault = (index: number) => {
		if (!config) return;
		write({
			...config,
			levels: config.levels.map((level, i) => ({
				...level,
				default: i === index,
			})),
		});
	};

	const removeLevel = (index: number) => {
		if (!config) return;
		write({
			...config,
			levels: config.levels.filter((_, i) => i !== index),
		});
	};

	const addLevel = () => {
		if (!config) {
			write(defaultReasoningLevelsConfig());
			return;
		}
		const used = new Set(config.levels.map((level) => level.tier));
		const tier = REASONING_LEVEL_TIERS.find((candidate) => !used.has(candidate));
		if (!tier) return;
		write({
			...config,
			levels: [
				...config.levels,
				{
					tier,
					api_value: tier === 'off' ? '' : tier,
					default: config.levels.length === 0,
				},
			],
		});
	};

	const allTiersUsed = levels.length >= REASONING_LEVEL_TIERS.length;

	return (
		<section className="min-w-0">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<span className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-700">
					思考级别
					<span
						title="按客户端请求里的 reasoning_effort 匹配档位并替换为对应的 API 参数值；匹配不到或客户端未传时使用标记为默认的档位；API 参数值为空时从上游请求中移除该字段。"
						className="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-gray-300 text-[10px] leading-none text-gray-500"
						aria-hidden
					>
						?
					</span>
				</span>
				<button
					type="button"
					role="switch"
					aria-checked={enabled}
					aria-label="启用思考级别映射"
					onClick={toggleEnabled}
					disabled={disabled}
					className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors outline-none focus-visible:ring-2 focus-visible:ring-gray-400 disabled:opacity-50 ${
						enabled ? 'bg-gray-900' : 'bg-gray-300'
					}`}
				>
					<span
						className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
							enabled ? 'translate-x-5' : 'translate-x-0.5'
						}`}
					/>
				</button>
			</div>

			{enabled ? (
				<div className="mt-3 overflow-hidden rounded-lg border border-gray-200">
					<div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_3.5rem_2.5rem] gap-2 border-b border-gray-200 bg-gray-50 px-3 py-2 text-[11px] font-medium text-gray-500">
						<span>档位</span>
						<span>API 参数值</span>
						<span className="text-center">默认</span>
						<span aria-hidden />
					</div>
					{levels.map((level, index) => (
						<div
							key={`${index}-${level.tier}`}
							className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_3.5rem_2.5rem] items-center gap-2 border-b border-gray-100 px-3 py-2 last:border-b-0"
						>
							<select
								value={level.tier}
								onChange={(event) =>
									updateLevel(index, { tier: event.target.value })
								}
								disabled={disabled}
								aria-label={`档位 ${index + 1}`}
								className={inputClass}
							>
								{REASONING_LEVEL_TIERS.map((tier) => (
									<option key={tier} value={tier}>
										{tier}
									</option>
								))}
							</select>
							<input
								type="text"
								value={level.api_value}
								onChange={(event) =>
									updateLevel(index, { api_value: event.target.value })
								}
								disabled={disabled}
								placeholder={level.tier === 'off' ? '留空则移除字段' : level.tier}
								aria-label={`API 参数值 ${index + 1}`}
								className={`${inputClass} font-mono`}
							/>
							<label className="flex items-center justify-center">
								<input
									type="radio"
									name={`${id}-reasoning-default`}
									checked={level.default === true}
									onChange={() => setDefault(index)}
									disabled={disabled}
									aria-label={`将档位 ${level.tier} 设为默认`}
									className="h-4 w-4 rounded border-gray-300 text-gray-800 focus:ring-gray-500"
								/>
							</label>
							<button
								type="button"
								onClick={() => removeLevel(index)}
								disabled={disabled}
								aria-label={`删除档位 ${level.tier}`}
								className="inline-flex h-8 w-8 items-center justify-center rounded-md text-gray-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
							>
								<TrashIcon className="h-4 w-4" aria-hidden />
							</button>
						</div>
					))}
					{levels.length === 0 ? (
						<div className="px-3 py-3 text-center text-xs text-gray-500">
							暂无档位，请点击下方「添加档位」
						</div>
					) : null}
				</div>
			) : null}

			{enabled ? (
				<button
					type="button"
					onClick={addLevel}
					disabled={disabled || allTiersUsed}
					className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-gray-200 px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-40"
				>
					<span aria-hidden>＋</span> 添加档位
				</button>
			) : null}
		</section>
	);
}
