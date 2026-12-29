import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	classifyUpstreamFetchFailure,
	classifyUpstreamHttpFailure,
} from './upstream-failure-classifier';

describe('upstream-failure-classifier', () => {
	it('retries on 429 with rate_limit circuit kind', () => {
		assert.deepEqual(classifyUpstreamHttpFailure(429), {
			action: 'retry_key',
			failureKind: 'rate_limit',
			failureScope: 'model',
		});
	});

	it('retries on ordinary 5xx with server circuit kind', () => {
		assert.deepEqual(classifyUpstreamHttpFailure(500), {
			action: 'retry_key',
			failureKind: 'server',
			failureScope: 'provider',
		});
		assert.deepEqual(classifyUpstreamHttpFailure(503), {
			action: 'retry_key',
			failureKind: 'server',
			failureScope: 'provider',
		});
	});

	it('retries 524 without cross-request circuit kind', () => {
		assert.deepEqual(classifyUpstreamHttpFailure(524), { action: 'retry_key' });
	});

	it('retries 401/402/403 with alert flag and auth kind', () => {
		assert.deepEqual(classifyUpstreamHttpFailure(402), {
			action: 'retry_key',
			alertOnKeySwitch: true,
			failureKind: 'auth',
			failureScope: 'provider',
		});
		assert.deepEqual(classifyUpstreamHttpFailure(401), {
			action: 'retry_key',
			alertOnKeySwitch: true,
			failureKind: 'auth',
			failureScope: 'provider',
		});
		assert.deepEqual(classifyUpstreamHttpFailure(403), {
			action: 'retry_key',
			alertOnKeySwitch: true,
			failureKind: 'auth',
			failureScope: 'provider',
		});
	});

	it('fails immediately on client errors', () => {
		assert.equal(classifyUpstreamHttpFailure(400).action, 'fail_immediately');
		assert.equal(classifyUpstreamHttpFailure(404).action, 'fail_immediately');
	});

	it('classifies fetch failures as retry_key without circuit kind', () => {
		assert.deepEqual(classifyUpstreamFetchFailure(), { action: 'retry_key' });
	});
});

/**
 * OV3-4：这里只断言分类器自身的 status → failureScope 映射。
 * 分类器 MUST NOT 感知错误码（「模型未开通」401007 的三条断言在 `failover-dispatch.test.ts`）。
 */
describe('upstream-failure-classifier — failureScope 映射', () => {
	it('429 → model 级', () => {
		assert.equal(classifyUpstreamHttpFailure(429).failureScope, 'model');
	});

	it('401 / 403 / 5xx / 402 → provider 级', () => {
		assert.equal(classifyUpstreamHttpFailure(401).failureScope, 'provider');
		assert.equal(classifyUpstreamHttpFailure(403).failureScope, 'provider');
		assert.equal(classifyUpstreamHttpFailure(402).failureScope, 'provider');
		assert.equal(classifyUpstreamHttpFailure(500).failureScope, 'provider');
		assert.equal(classifyUpstreamHttpFailure(503).failureScope, 'provider');
	});

	it('不写熔断的分类不带 failureScope（524 / fetch / fail_immediately）', () => {
		assert.equal(classifyUpstreamHttpFailure(524).failureScope, undefined);
		assert.equal(classifyUpstreamFetchFailure().failureScope, undefined);
		assert.equal(classifyUpstreamHttpFailure(400).failureScope, undefined);
	});
});
