import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GATEWAY_ERROR_CODE_HEADER, GatewayErrorCode } from './gateway-error-codes';
import {
	MODEL_NOT_VISIBLE_MESSAGE,
	isModelVisibleToApiKey,
	modelNotVisibleResponse,
	modelVisibilityDenied,
} from './model-visibility';

describe('用户可见模型判定', () => {
	it('未配置 / null / 空数组表示不限制', () => {
		assert.equal(isModelVisibleToApiKey(undefined, 'any-model'), true);
		assert.equal(isModelVisibleToApiKey(null, 'any-model'), true);
		assert.equal(isModelVisibleToApiKey([], 'any-model'), true);
		assert.equal(modelVisibilityDenied(null, 'any-model'), null);
	});

	it('非空清单只放行清单内模型', () => {
		assert.equal(isModelVisibleToApiKey(['glm-5.3', 'hy4'], 'glm-5.3'), true);
		assert.equal(isModelVisibleToApiKey(['glm-5.3', 'hy4'], 'gpt-5'), false);
		const denied = modelVisibilityDenied(['glm-5.3'], 'hy4');
		assert.ok(denied);
		assert.equal(denied.status, 403);
		assert.equal(denied.code, GatewayErrorCode.modelNotVisible);
		assert.equal(denied.error, MODEL_NOT_VISIBLE_MESSAGE);
	});

	it('modelNotVisibleResponse 返回 403 + 错误码响应头', async () => {
		const response = modelNotVisibleResponse();
		assert.equal(response.status, 403);
		assert.equal(response.headers.get(GATEWAY_ERROR_CODE_HEADER), GatewayErrorCode.modelNotVisible);
		const body = (await response.json()) as { error: string; code: string };
		assert.equal(body.code, GatewayErrorCode.modelNotVisible);
		assert.equal(body.error, MODEL_NOT_VISIBLE_MESSAGE);
	});
});
