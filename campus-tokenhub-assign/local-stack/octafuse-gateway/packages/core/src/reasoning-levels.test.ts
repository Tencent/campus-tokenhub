import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	REASONING_LEVEL_TIERS,
	applyReasoningEffortToBody,
	defaultReasoningLevelsConfig,
	parseReasoningLevels,
	serializeReasoningLevels,
} from './reasoning-levels';

test('档位词表包含 TokenHub 主流模型的全部 reasoning_effort 取值', () => {
	assert.deepEqual(REASONING_LEVEL_TIERS, [
		'off',
		'none',
		'no_think',
		'minimal',
		'low',
		'medium',
		'high',
		'xhigh',
		'max',
	]);
});

test('默认配置包含全部档位且 low 为默认', () => {
	const config = defaultReasoningLevelsConfig();
	assert.deepEqual(config.levels.map((entry) => entry.tier), [...REASONING_LEVEL_TIERS]);
	assert.equal(config.levels.find((entry) => entry.default)?.tier, 'low');
	assert.equal(config.levels.find((entry) => entry.tier === 'off')?.api_value, '');
});

test('序列化后可解析并用于改写 reasoning_effort', () => {
	const metadata = serializeReasoningLevels(null, {
		enabled: true,
		levels: [
			{ tier: 'no_think', api_value: 'no_think', default: false },
			{ tier: 'high', api_value: 'high', default: true },
		],
	});
	const parsed = parseReasoningLevels(metadata);
	const body: Record<string, unknown> = { model: 'hy4', reasoning_effort: 'no_think' };
	applyReasoningEffortToBody(body, parsed);
	assert.equal(body.reasoning_effort, 'no_think');
	const missing: Record<string, unknown> = { model: 'hy4' };
	applyReasoningEffortToBody(missing, parsed);
	assert.equal(missing.reasoning_effort, 'high');
});
