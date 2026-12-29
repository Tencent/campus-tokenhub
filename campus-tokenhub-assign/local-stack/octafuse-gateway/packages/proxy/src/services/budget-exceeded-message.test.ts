import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { budgetExceededMessage, budgetExceededMessageForKey } from './budget-exceeded-message';

describe('budgetExceededMessage', () => {
	it('says the quota is used up when nothing is left', () => {
		const message = budgetExceededMessage({
			budgetMax: 10,
			budgetSpent: 10,
			walletGranted: 0,
			walletSpent: 0,
		});
		assert.match(message, /额度已用完/);
		assert.match(message, /联系管理员提升额度/);
		assert.ok(!message.includes('\n'));
	});

	it('says the remaining quota is not enough when there is still a balance', () => {
		const message = budgetExceededMessage({
			budgetMax: 1,
			budgetSpent: 0.9,
			walletGranted: 0,
			walletSpent: 0,
			requiredCost: 0.25,
		});
		assert.match(message, /剩余额度不足/);
		assert.match(message, /联系管理员提升额度/);
	});

	it('counts grant remaining as available balance', () => {
		const message = budgetExceededMessage({
			budgetMax: 0,
			budgetSpent: 0,
			walletGranted: 0,
			walletSpent: 0,
			grantRemaining: 0.5,
			requiredCost: 1,
		});
		assert.match(message, /剩余额度不足/);
	});

	it('falls back to "used up" when the balance is zero even with an estimate', () => {
		const message = budgetExceededMessage({
			budgetMax: 0,
			budgetSpent: 0,
			walletGranted: 0,
			walletSpent: 0,
			requiredCost: 0.25,
		});
		assert.match(message, /额度已用完/);
	});

	it('never prints amounts', () => {
		const messages = [
			budgetExceededMessage({ budgetMax: 1, budgetSpent: 0.9, walletGranted: 0, walletSpent: 0, requiredCost: 0.25 }),
			budgetExceededMessage({ budgetMax: 10, budgetSpent: 10, walletGranted: 0, walletSpent: 0 }),
			budgetExceededMessage({ budgetMax: 0, budgetSpent: 0, walletGranted: 0, walletSpent: 0, modelId: 'deepseek/deepseek-flash' }),
		];
		for (const message of messages) {
			assert.ok(!/\d/.test(message.replace(/deepseek-flash/, '')), message);
		}
	});

	it('names the model when only that model has no quota', () => {
		const message = budgetExceededMessage({
			budgetMax: 0,
			budgetSpent: 0,
			walletGranted: 0,
			walletSpent: 0,
			grantRemaining: 5,
			modelId: 'deepseek/deepseek-flash',
		});
		assert.match(message, /当前模型（deepseek\/deepseek-flash）暂无可用额度/);
		assert.match(message, /联系管理员开通或提升额度/);
	});

	it('mentions the reset period only for periodic budgets', () => {
		const daily = budgetExceededMessage({
			budgetMax: 1,
			budgetSpent: 1,
			walletGranted: 0,
			walletSpent: 0,
			budgetPeriod: 'daily',
		});
		assert.match(daily, /周期额度会在下个周期自动重置/);
		const none = budgetExceededMessage({
			budgetMax: 1,
			budgetSpent: 1,
			walletGranted: 0,
			walletSpent: 0,
			budgetPeriod: 'none',
		});
		assert.ok(!none.includes('自动重置'));
	});
});

describe('budgetExceededMessageForKey', () => {
	it('reads the balance fields off the auth context', () => {
		const message = budgetExceededMessageForKey(
			{
				budgetMax: 2,
				budgetSpent: 2,
				walletGranted: 1,
				walletSpent: 1,
				budgetPeriod: 'monthly',
			},
			{ requiredCost: 0.1 }
		);
		assert.match(message, /额度已用完/);
		assert.match(message, /周期额度会在下个周期自动重置/);
	});
});
