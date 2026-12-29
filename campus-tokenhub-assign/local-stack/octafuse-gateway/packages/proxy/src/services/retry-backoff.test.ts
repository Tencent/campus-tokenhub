import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	RETRY_BASE_DELAY_MS,
	RETRY_JITTER_RATIO,
	RETRY_MAX_ATTEMPTS,
	RETRY_MAX_DELAY_MS,
	RETRY_MAX_EXPONENTIAL_DELAY_MS,
	RETRY_MIN_DELAY_MS,
	RETRY_TOTAL_BUDGET_MS,
	planRetryBackoff,
	waitRetryDelay,
	type RetryBudgetState,
} from './retry-backoff';

const IDLE_STATE: RetryBudgetState = { attemptsUsed: 0, elapsedMs: 0 };

describe('planRetryBackoff — 触发条件', () => {
	it('retries rate_limit and server failures only', () => {
		for (const failureKind of ['rate_limit', 'server']) {
			const decision = planRetryBackoff({ failureKind, state: IDLE_STATE, random: () => 0.5 });
			assert.equal(decision.shouldRetry, true, failureKind);
		}
		for (const failureKind of ['auth', undefined, null, 'timeout', 'retry']) {
			const decision = planRetryBackoff({ failureKind, state: IDLE_STATE, random: () => 0.5 });
			assert.equal(decision.shouldRetry, false, String(failureKind));
			assert.equal(decision.reason, 'not_retryable');
		}
	});

	it('stops immediately when the client already aborted', () => {
		const controller = new AbortController();
		controller.abort();
		const decision = planRetryBackoff({
			failureKind: 'rate_limit',
			state: IDLE_STATE,
			signal: controller.signal,
			random: () => 0.5,
		});
		assert.equal(decision.shouldRetry, false);
		assert.equal(decision.reason, 'aborted');
	});
});

describe('planRetryBackoff — Retry-After', () => {
	const now = () => Date.parse('2026-01-01T00:00:00Z');

	it('waits the parsed Retry-After when it is within limits', () => {
		const decision = planRetryBackoff({
			failureKind: 'rate_limit',
			retryAfterHeader: '3',
			state: IDLE_STATE,
			now,
			random: () => 0.5,
		});
		assert.equal(decision.shouldRetry, true);
		assert.equal(decision.delayMs, 3_000);
		assert.equal(decision.attempt, 1);
	});

	it('never waits below the 200ms floor for a positive Retry-After', () => {
		const decision = planRetryBackoff({
			failureKind: 'rate_limit',
			retryAfterHeader: '1',
			state: IDLE_STATE,
			now,
			random: () => 0.5,
		});
		assert.equal(decision.shouldRetry, true);
		assert.equal(decision.delayMs, 1_000);
		assert.ok(decision.delayMs! >= RETRY_MIN_DELAY_MS);
	});

	it('falls back to exponential backoff for Retry-After: 0 (never a 0ms wait)', () => {
		const decision = planRetryBackoff({
			failureKind: 'rate_limit',
			retryAfterHeader: '0',
			state: IDLE_STATE,
			now,
			random: () => 0.5,
		});
		assert.equal(decision.shouldRetry, true);
		assert.equal(decision.delayMs, RETRY_BASE_DELAY_MS);
		assert.ok(decision.delayMs >= RETRY_MIN_DELAY_MS);
	});

	it('falls back to exponential backoff for an already expired HTTP-date', () => {
		const decision = planRetryBackoff({
			failureKind: 'rate_limit',
			retryAfterHeader: new Date(Date.parse('2026-01-01T00:00:00Z') - 45_000).toUTCString(),
			state: IDLE_STATE,
			now,
			random: () => 0.5,
		});
		assert.equal(decision.shouldRetry, true);
		assert.equal(decision.delayMs, RETRY_BASE_DELAY_MS);
	});

	it('ignores Retry-After for server failures and uses exponential backoff', () => {
		const decision = planRetryBackoff({
			failureKind: 'server',
			retryAfterHeader: '3',
			state: IDLE_STATE,
			now,
			random: () => 0.5,
		});
		assert.equal(decision.shouldRetry, true);
		assert.equal(decision.delayMs, RETRY_BASE_DELAY_MS);
	});

	it('OV3-6: gives up instead of truncating when Retry-After exceeds the 10s cap', () => {
		for (const header of ['11', '30', '60']) {
			const decision = planRetryBackoff({
				failureKind: 'rate_limit',
				retryAfterHeader: header,
				state: IDLE_STATE,
				now,
				random: () => 0.5,
			});
			assert.equal(decision.shouldRetry, false, header);
			assert.equal(decision.reason, 'retry_after_exceeds_limit');
			assert.equal(decision.delayMs, undefined);
		}
	});

	it('OV3-6: gives up when Retry-After exceeds the remaining budget', () => {
		const decision = planRetryBackoff({
			failureKind: 'rate_limit',
			retryAfterHeader: '9',
			state: { attemptsUsed: 0, elapsedMs: RETRY_TOTAL_BUDGET_MS - 5_000 },
			now,
			random: () => 0.5,
		});
		assert.equal(decision.shouldRetry, false);
		assert.equal(decision.reason, 'retry_after_exceeds_budget');
	});
});

describe('planRetryBackoff — 指数退避与抖动', () => {
	it('uses base 500ms for the first retry and doubles afterwards', () => {
		const first = planRetryBackoff({
			failureKind: 'server',
			state: IDLE_STATE,
			random: () => 0.5,
		});
		assert.equal(first.delayMs, RETRY_BASE_DELAY_MS);

		const second = planRetryBackoff({
			failureKind: 'server',
			state: { attemptsUsed: 1, elapsedMs: 500 },
			random: () => 0.5,
		});
		assert.equal(second.delayMs, RETRY_BASE_DELAY_MS * 2);
		assert.equal(second.attempt, 2);
	});

	it('keeps the jittered delay within the 8s exponential cap and the 10s hard cap', () => {
		for (let i = 0; i <= 10; i += 1) {
			const decision = planRetryBackoff({
				failureKind: 'server',
				state: { attemptsUsed: 1, elapsedMs: 500 },
				random: () => i / 10,
			});
			assert.ok(decision.delayMs! <= RETRY_MAX_EXPONENTIAL_DELAY_MS * (1 + RETRY_JITTER_RATIO));
			assert.ok(decision.delayMs! <= RETRY_MAX_DELAY_MS);
		}
	});

	it('applies ±20% jitter around the base delay', () => {
		const low = planRetryBackoff({ failureKind: 'server', state: IDLE_STATE, random: () => 0 });
		const high = planRetryBackoff({ failureKind: 'server', state: IDLE_STATE, random: () => 0.999_999 });
		assert.equal(low.delayMs, Math.round(RETRY_BASE_DELAY_MS * (1 - RETRY_JITTER_RATIO)));
		assert.equal(high.delayMs, Math.round(RETRY_BASE_DELAY_MS * (1 + RETRY_JITTER_RATIO)));
	});

	it('never waits less than 200ms for any jitter value', () => {
		for (let i = 0; i <= 20; i += 1) {
			const decision = planRetryBackoff({
				failureKind: 'server',
				state: IDLE_STATE,
				random: () => i / 20,
			});
			assert.ok(decision.delayMs! >= RETRY_MIN_DELAY_MS, `random=${i / 20}`);
			assert.ok(decision.delayMs! <= RETRY_MAX_DELAY_MS, `random=${i / 20}`);
		}
	});
});

describe('planRetryBackoff — 次数与预算由调用方传入', () => {
	it('stops after the caller-provided attempt count reaches 2', () => {
		const decision = planRetryBackoff({
			failureKind: 'rate_limit',
			state: { attemptsUsed: RETRY_MAX_ATTEMPTS, elapsedMs: 0 },
			random: () => 0.5,
		});
		assert.equal(decision.shouldRetry, false);
		assert.equal(decision.reason, 'attempts_exhausted');
	});

	it('stops when the wait would exceed the 15s total budget', () => {
		const decision = planRetryBackoff({
			failureKind: 'server',
			state: { attemptsUsed: 0, elapsedMs: RETRY_TOTAL_BUDGET_MS - 100 },
			random: () => 0.5,
		});
		assert.equal(decision.shouldRetry, false);
		assert.equal(decision.reason, 'budget_exhausted');
	});

	it('keeps no internal counter: the same state always yields the same decision', () => {
		const state: RetryBudgetState = { attemptsUsed: 0, elapsedMs: 0 };
		const first = planRetryBackoff({ failureKind: 'server', state, random: () => 0.5 });
		const second = planRetryBackoff({ failureKind: 'server', state, random: () => 0.5 });
		assert.deepEqual(first, second);
	});

	it('accumulates across candidates through the returned next state', () => {
		const first = planRetryBackoff({ failureKind: 'server', state: IDLE_STATE, random: () => 0.5 });
		assert.equal(first.shouldRetry, true);
		const nextState = first.nextState!;
		assert.equal(nextState.attemptsUsed, 1);
		assert.equal(nextState.elapsedMs, first.delayMs);

		const second = planRetryBackoff({ failureKind: 'server', state: nextState, random: () => 0.5 });
		assert.equal(second.shouldRetry, true);
		const third = planRetryBackoff({
			failureKind: 'server',
			state: second.nextState!,
			random: () => 0.5,
		});
		assert.equal(third.shouldRetry, false);
		assert.equal(third.reason, 'attempts_exhausted');
	});
});

describe('waitRetryDelay', () => {
	it('waits through the injected sleep without really waiting', async () => {
		const waits: number[] = [];
		await waitRetryDelay(1_234, {
			sleep: async (ms) => {
				waits.push(ms);
			},
		});
		assert.deepEqual(waits, [1_234]);
	});

	it('rejects immediately when the signal is already aborted', async () => {
		const controller = new AbortController();
		controller.abort();
		let slept = false;
		await assert.rejects(
			waitRetryDelay(1_000, {
				signal: controller.signal,
				sleep: async () => {
					slept = true;
				},
			})
		);
		assert.equal(slept, false);
	});

	it('aborts an in-flight wait', async () => {
		const controller = new AbortController();
		let capturedSignal: AbortSignal | undefined;
		const promise = waitRetryDelay(1_000, {
			signal: controller.signal,
			sleep: (_ms, signal) =>
				new Promise<void>((_resolve, reject) => {
					capturedSignal = signal;
					signal?.addEventListener('abort', () => reject(new Error('aborted')));
				}),
		});
		controller.abort();
		await assert.rejects(promise);
		assert.equal(capturedSignal?.aborted, true);
	});
});
