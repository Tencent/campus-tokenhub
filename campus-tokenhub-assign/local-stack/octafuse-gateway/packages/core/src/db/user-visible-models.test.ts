import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	USER_VISIBLE_MODELS_MAX,
	normalizeUserVisibleModelsInput,
	parseUserVisibleModels,
	serializeUserVisibleModels,
} from './user-visible-models';

describe('parseUserVisibleModels', () => {
	it('空值与非法 JSON 都按不过滤（null）', () => {
		assert.equal(parseUserVisibleModels(null), null);
		assert.equal(parseUserVisibleModels(undefined), null);
		assert.equal(parseUserVisibleModels(''), null);
		assert.equal(parseUserVisibleModels('not-json'), null);
		assert.equal(parseUserVisibleModels('{"a":1}'), null);
		assert.equal(parseUserVisibleModels('[]'), null);
	});

	it('读取数组并去重、去空白、丢弃非字符串项', () => {
		assert.deepEqual(
			parseUserVisibleModels('[" glm-5.3 ", "deepseek-v4.1-flash-1017", "glm-5.3", 123, ""]'),
			['glm-5.3', 'deepseek-v4.1-flash-1017']
		);
	});
});

describe('serializeUserVisibleModels', () => {
	it('空列表序列化为 null（不过滤）', () => {
		assert.equal(serializeUserVisibleModels(null), null);
		assert.equal(serializeUserVisibleModels([]), null);
		assert.equal(serializeUserVisibleModels(['  ']), null);
	});

	it('非空列表去重后序列化成 JSON 数组', () => {
		assert.equal(serializeUserVisibleModels(['glm-5.3', ' glm-5.3 ', 'hy4']), '["glm-5.3","hy4"]');
	});
});

describe('normalizeUserVisibleModelsInput', () => {
	it('null、空数组、空字符串都归一为不过滤', () => {
		for (const input of [null, undefined, [], '', '[]']) {
			assert.deepEqual(normalizeUserVisibleModelsInput(input), { ok: true, value: null, json: null });
		}
	});

	it('接受字符串数组与 JSON 字符串数组', () => {
		const expected = { ok: true, value: ['glm-5.3', 'hy4'], json: '["glm-5.3","hy4"]' };
		assert.deepEqual(normalizeUserVisibleModelsInput([' glm-5.3 ', 'hy4', 'glm-5.3']), expected);
		assert.deepEqual(normalizeUserVisibleModelsInput('["glm-5.3","hy4"]'), expected);
	});

	it('非数组或含非字符串元素时报错', () => {
		assert.equal(normalizeUserVisibleModelsInput({ a: 1 }).ok, false);
		assert.equal(normalizeUserVisibleModelsInput([1]).ok, false);
		assert.equal(normalizeUserVisibleModelsInput('not-json').ok, false);
	});

	it('超过上限时报错', () => {
		const tooMany = Array.from({ length: USER_VISIBLE_MODELS_MAX + 1 }, (_, i) => `m-${i}`);
		assert.equal(normalizeUserVisibleModelsInput(tooMany).ok, false);
	});
});
