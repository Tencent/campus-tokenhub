import { parseRetryAfterMs } from './provider-circuit-breaker';

/**
 * 图片 / 语音的保守退避重试（纯函数 + 可注入 `sleep` / `now` / `random`）。
 *
 * - 触发：仅 `rate_limit`（429）与 `server`（5xx）；其它分类一律「不重试」。
 * - 次数与预算：**整次请求维度、跨候选共享** —— 本模块不自建计数器，
 *   已用次数与已耗预算由调用方通过 `RetryBudgetState` 传入（跨候选累计）。
 * - 429 且 `Retry-After` 解析值 > 0：clamp 到 [200ms, 10s]；解析值 ≤ 0（`Retry-After: 0` / 已过期 HTTP-date）
 *   或缺失 → 视为无提示，走 `min(500ms × 2^(n-1), 8s)` 加 ±20% 抖动。任何等待 MUST ≥ 200ms。
 * - **超出上限即放弃（OV3-6）**：`Retry-After` 解析值 > 10s（clamp 上限）或 > 本次剩余预算时
 *   MUST 返回「不重试」（附原因），MUST NOT 截断到 10s 后白等再重试。
 * - 累计等待 + 已耗时超过 15s 总预算即停止重试。
 */

/** 最多重试次数（整次请求维度，跨候选共享）。 */
export const RETRY_MAX_ATTEMPTS = 2;
/** 整次请求的累计等待 + 已耗时总预算。 */
export const RETRY_TOTAL_BUDGET_MS = 15_000;
/** 无提示时的指数退避基数。 */
export const RETRY_BASE_DELAY_MS = 500;
/** 无提示时的指数退避上限（抖动前）。 */
export const RETRY_MAX_EXPONENTIAL_DELAY_MS = 8_000;
/** 任何等待的下限。 */
export const RETRY_MIN_DELAY_MS = 200;
/** 任何等待的硬上限（也是 `Retry-After` 的 clamp 上限）。 */
export const RETRY_MAX_DELAY_MS = 10_000;
/** 抖动幅度（±20%）。 */
export const RETRY_JITTER_RATIO = 0.2;

/** 调用方维护的跨候选累计状态。 */
export type RetryBudgetState = {
	/** 已用重试次数 */
	attemptsUsed: number;
	/** 已耗预算（累计等待 + 已耗时，毫秒） */
	elapsedMs: number;
};

export type RetryStopReason =
	| 'not_retryable'
	| 'aborted'
	| 'attempts_exhausted'
	| 'budget_exhausted'
	| 'retry_after_exceeds_limit'
	| 'retry_after_exceeds_budget';

export type RetryBackoffDecision = {
	shouldRetry: boolean;
	/** 不重试时的原因 */
	reason?: RetryStopReason;
	/** 本次应等待的毫秒数（仅 `shouldRetry === true`） */
	delayMs?: number;
	/** 本次是第几次重试（从 1 开始，仅 `shouldRetry === true`） */
	attempt?: number;
	/** 等待结束后的新状态（仅 `shouldRetry === true`） */
	nextState?: RetryBudgetState;
};

export type PlanRetryBackoffInput = {
	/** 上游失败分类（`classifyUpstreamHttpFailure` 的 `failureKind`） */
	failureKind?: string | null;
	/** 上游 `Retry-After` 响应头（仅 `rate_limit` 生效） */
	retryAfterHeader?: string | null;
	/** 调用方维护的跨候选累计状态 */
	state: RetryBudgetState;
	signal?: AbortSignal | null;
	now?: () => number;
	random?: () => number;
};

const RETRYABLE_FAILURE_KINDS = new Set(['rate_limit', 'server']);

function stop(reason: RetryStopReason): RetryBackoffDecision {
	return { shouldRetry: false, reason };
}

/**
 * 计算本次是否重试、等待多久。**纯函数**：不维护内部计数，同一 `state` 恒得同一决策。
 */
export function planRetryBackoff(input: PlanRetryBackoffInput): RetryBackoffDecision {
	const { failureKind, retryAfterHeader, state } = input;
	if (!failureKind || !RETRYABLE_FAILURE_KINDS.has(failureKind)) return stop('not_retryable');
	if (input.signal?.aborted) return stop('aborted');
	if (state.attemptsUsed >= RETRY_MAX_ATTEMPTS) return stop('attempts_exhausted');

	const now = input.now ?? Date.now;
	const random = input.random ?? Math.random;
	const attempt = state.attemptsUsed + 1;
	const remainingBudgetMs = RETRY_TOTAL_BUDGET_MS - state.elapsedMs;

	let delayMs: number;
	const parsedRetryAfterMs =
		failureKind === 'rate_limit' ? parseRetryAfterMs(retryAfterHeader, now()) : null;
	if (parsedRetryAfterMs != null && parsedRetryAfterMs > 0) {
		// OV3-6：超出上限或超出剩余预算即放弃，MUST NOT 截断到 10s 后继续重试
		if (parsedRetryAfterMs > RETRY_MAX_DELAY_MS) return stop('retry_after_exceeds_limit');
		if (parsedRetryAfterMs > remainingBudgetMs) return stop('retry_after_exceeds_budget');
		delayMs = Math.min(Math.max(parsedRetryAfterMs, RETRY_MIN_DELAY_MS), RETRY_MAX_DELAY_MS);
	} else {
		const base = Math.min(
			RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
			RETRY_MAX_EXPONENTIAL_DELAY_MS
		);
		const factor = 1 - RETRY_JITTER_RATIO + 2 * RETRY_JITTER_RATIO * random();
		delayMs = Math.min(
			Math.max(Math.round(base * factor), RETRY_MIN_DELAY_MS),
			RETRY_MAX_DELAY_MS
		);
	}

	if (state.elapsedMs + delayMs > RETRY_TOTAL_BUDGET_MS) return stop('budget_exhausted');

	return {
		shouldRetry: true,
		delayMs,
		attempt,
		nextState: {
			attemptsUsed: state.attemptsUsed + 1,
			elapsedMs: state.elapsedMs + delayMs,
		},
	};
}

export type SleepFn = (ms: number, signal?: AbortSignal | null) => Promise<void>;

const defaultSleep: SleepFn = (ms, signal) =>
	new Promise<void>((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error('retry wait aborted'));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		const onAbort = (): void => {
			clearTimeout(timer);
			reject(new Error('retry wait aborted'));
		};
		signal?.addEventListener('abort', onAbort, { once: true });
	});

/**
 * 等待 `delayMs`；客户端断开（`signal` abort）立即 reject。
 * `sleep` 可注入，单测不真等。
 */
export async function waitRetryDelay(
	delayMs: number,
	options?: { signal?: AbortSignal | null; sleep?: SleepFn }
): Promise<void> {
	const signal = options?.signal ?? null;
	if (signal?.aborted) throw new Error('retry wait aborted');
	const sleep = options?.sleep ?? defaultSleep;
	await sleep(delayMs, signal);
}
