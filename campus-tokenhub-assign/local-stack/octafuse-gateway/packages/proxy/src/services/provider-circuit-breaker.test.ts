import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	getProviderCircuitEntryCountForTests,
	getProviderCircuitRemainingMs,
	hasProviderCircuitEntryForTests,
	isProviderCircuitOpen,
	markProviderFailure,
	markProviderSuccess,
	parseRetryAfterMs,
	resetProviderCircuitStateForTests,
} from './provider-circuit-breaker';

beforeEach(() => {
	resetProviderCircuitStateForTests();
});

/** 同步捕获 `console.warn`（熔断超限告警走 `console.warn`）。 */
function captureWarnings<T>(run: () => T): { value: T; warnings: string[] } {
	const warnings: string[] = [];
	const original = console.warn;
	console.warn = (...args: unknown[]) => {
		warnings.push(args.map((arg) => String(arg)).join(' '));
	};
	try {
		return { value: run(), warnings };
	} finally {
		console.warn = original;
	}
}

describe('parseRetryAfterMs', () => {
	it('parses seconds form', () => {
		assert.equal(parseRetryAfterMs('30'), 30_000);
		assert.equal(parseRetryAfterMs('0'), 0);
	});

	it('parses HTTP date form relative to now', () => {
		const now = Date.parse('2026-01-01T00:00:00Z');
		assert.equal(parseRetryAfterMs(new Date(now + 45_000).toUTCString(), now), 45_000);
		assert.equal(parseRetryAfterMs(new Date(now - 45_000).toUTCString(), now), 0);
	});

	it('returns null for missing or invalid values', () => {
		assert.equal(parseRetryAfterMs(null), null);
		assert.equal(parseRetryAfterMs(''), null);
		assert.equal(parseRetryAfterMs('soon'), null);
	});
});

describe('rate_limit failures', () => {
	it('honors upstream Retry-After when present', () => {
		const t0 = 1_000_000;
		const result = markProviderFailure('p', 'rate_limit', 5_000, t0);
		assert.equal(result.openedOrExtended, true);
		assert.equal(result.failureKind, 'rate_limit');
		assert.equal(result.cooldownMs, 5_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 5_000);
		assert.equal(isProviderCircuitOpen('p', t0 + 5_001), false);
	});

	it('caps oversized Retry-After at 15min', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', 3_600_000, t0);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 900_000);
	});

	it('escalates backoff on consecutive 429s without Retry-After after each cooldown', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', null, t0);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 5_000);
		markProviderFailure('p', 'rate_limit', null, t0 + 5_001);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 5_001), 15_000);
		markProviderFailure('p', 'rate_limit', null, t0 + 20_002);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 20_002), 30_000);
		markProviderFailure('p', 'rate_limit', null, t0 + 50_003);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 50_003), 60_000);
		markProviderFailure('p', 'rate_limit', null, t0 + 110_004);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 110_004), 60_000);
	});

	it('does not escalate when multiple 429s arrive in the same open circuit window', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', null, t0);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 5_000);
		markProviderFailure('p', 'rate_limit', null, t0);
		markProviderFailure('p', 'rate_limit', null, t0);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 5_000);
	});

	it('resets the escalation counter after a success', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', null, t0);
		markProviderFailure('p', 'rate_limit', null, t0 + 5_001);
		markProviderSuccess('p', t0 + 20_002);
		markProviderFailure('p', 'rate_limit', null, t0 + 20_003);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 20_003), 5_000);
	});
});

describe('auth / server failures', () => {
	it('opens 5min for auth failures', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'auth', null, t0);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 300_000);
	});

	it('does not open circuit on first two server failures', () => {
		const t0 = 1_000_000;
		assert.equal(markProviderFailure('p', 'server', null, t0).openedOrExtended, false);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 0);
		assert.equal(markProviderFailure('p', 'server', null, t0 + 1).openedOrExtended, false);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 1), 0);
	});

	it('opens 10s after three consecutive server failures', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'server', null, t0);
		markProviderFailure('p', 'server', null, t0 + 1);
		const result = markProviderFailure('p', 'server', null, t0 + 2);
		assert.equal(result.openedOrExtended, true);
		assert.equal(result.cooldownMs, 10_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 2), 10_000);
		assert.equal(isProviderCircuitOpen('p', t0 + 12_001), false);
	});

	it('resets server failure count after a success', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'server', null, t0);
		markProviderFailure('p', 'server', null, t0 + 1);
		markProviderSuccess('p', t0 + 2);
		markProviderFailure('p', 'server', null, t0 + 3);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 3), 0);
	});

	it('never shortens an already-open auth circuit when server failures arrive', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'auth', null, t0);
		markProviderFailure('p', 'server', null, t0 + 1_000);
		markProviderFailure('p', 'server', null, t0 + 2_000);
		markProviderFailure('p', 'server', null, t0 + 3_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 3_000), 297_000);
	});
});

describe('markProviderSuccess', () => {
	it('is a no-op for unknown providers and clears expired entries', () => {
		markProviderSuccess('unknown');
		const t0 = 1_000_000;
		markProviderFailure('p', 'server', null, t0);
		markProviderFailure('p', 'server', null, t0 + 1);
		markProviderFailure('p', 'server', null, t0 + 2);
		markProviderSuccess('p', t0 + 12_001);
		assert.equal(isProviderCircuitOpen('p', t0 + 12_001), false);
	});
});

describe('双键：供应商键 + 模型键', () => {
	it('同 provider 不同 model 互不影响', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', 5_000, t0, 'm1');
		assert.equal(getProviderCircuitRemainingMs('p', t0, 'm1'), 5_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0, 'm2'), 0);
		assert.equal(isProviderCircuitOpen('p', t0, 'm2'), false);
	});

	it('带 modelKey 时只写模型键、不写供应商键', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', 5_000, t0, 'm1');
		assert.equal(hasProviderCircuitEntryForTests('p', 'm1'), true);
		assert.equal(hasProviderCircuitEntryForTests('p'), false);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 0);
	});

	it('不传 modelKey 时只写供应商键、不写模型键（与现状逐位一致）', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'auth', null, t0);
		assert.equal(hasProviderCircuitEntryForTests('p'), true);
		assert.equal(hasProviderCircuitEntryForTests('p', 'm1'), false);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 300_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0, 'm1'), 300_000);
	});

	it('读 = max(供应商键剩余, 模型键剩余)：供应商键打开时带 modelKey 的读仍返回供应商键剩余', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'auth', null, t0);
		markProviderFailure('p', 'rate_limit', 5_000, t0, 'm1');
		assert.equal(getProviderCircuitRemainingMs('p', t0, 'm1'), 300_000);
		assert.equal(isProviderCircuitOpen('p', t0, 'm1'), true);
	});

	it('读 = max：模型键窗口更长时返回模型键剩余', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', 5_000, t0);
		markProviderFailure('p', 'auth', null, t0, 'm1');
		assert.equal(getProviderCircuitRemainingMs('p', t0, 'm1'), 300_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0), 5_000);
	});

	it('供应商键与模型键并存时互不覆盖', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', 5_000, t0);
		markProviderFailure('p', 'rate_limit', 30_000, t0 + 1, 'm1');
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 1), 4_999);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 1, 'm1'), 30_000);
	});

	it('模型键沿用 Retry-After 封顶与梯度退避，且计数按模型独立', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', 3_600_000, t0, 'm1');
		assert.equal(getProviderCircuitRemainingMs('p', t0, 'm1'), 900_000);

		markProviderFailure('p', 'rate_limit', null, t0 + 900_001, 'm2');
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 900_001, 'm2'), 5_000);
		markProviderFailure('p', 'rate_limit', null, t0 + 905_002, 'm2');
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 905_002, 'm2'), 15_000);
	});

	it('模型键 server 阈值同样是连续 3 次，且不牵连供应商键', () => {
		const t0 = 1_000_000;
		assert.equal(markProviderFailure('p', 'server', null, t0, 'm1').openedOrExtended, false);
		assert.equal(markProviderFailure('p', 'server', null, t0 + 1, 'm1').openedOrExtended, false);
		const result = markProviderFailure('p', 'server', null, t0 + 2, 'm1');
		assert.equal(result.openedOrExtended, true);
		assert.equal(result.cooldownMs, 10_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 2, 'm1'), 10_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 2), 0);
	});

	it('模型键成功只清模型键：供应商键未过期的窗口与连续失败计数不被清除', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', null, t0);
		markProviderFailure('p', 'rate_limit', null, t0, 'm1');
		markProviderSuccess('p', t0 + 1, 'm1');
		// 模型键计数已清零：窗口过期后再失败回到 5s
		markProviderFailure('p', 'rate_limit', null, t0 + 5_001, 'm1');
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 5_001, 'm1'), 5_000);
		// 供应商键窗口与计数未被模型成功清除：仍为 5s 窗口，过期后再失败升级到 15s
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 1), 4_999);
		markProviderFailure('p', 'rate_limit', null, t0 + 5_002);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 5_002), 15_000);
	});

	it('供应商键窗口已过期时，模型键成功按现状清理供应商条目', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', 1_000, t0);
		markProviderFailure('p', 'rate_limit', 5_000, t0, 'm1');
		markProviderSuccess('p', t0 + 2_000, 'm1');
		assert.equal(hasProviderCircuitEntryForTests('p'), false);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 2_000), 0);
		// 模型键窗口未过期：条目保留、仅计数清零
		assert.equal(hasProviderCircuitEntryForTests('p', 'm1'), true);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 2_000, 'm1'), 3_000);
	});

	it('不传 modelKey 的成功只清供应商键、模型键不动', () => {
		const t0 = 1_000_000;
		markProviderFailure('p', 'rate_limit', 5_000, t0);
		markProviderFailure('p', 'rate_limit', 30_000, t0, 'm1');
		markProviderSuccess('p', t0 + 6_000);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 6_000), 0);
		assert.equal(hasProviderCircuitEntryForTests('p'), false);
		assert.equal(getProviderCircuitRemainingMs('p', t0 + 6_000, 'm1'), 24_000);
	});

	it('键碰撞（OV3-9）：providerId / modelKey 含分隔符时视为不同键', () => {
		const t0 = 1_000_000;
		markProviderFailure('a', 'rate_limit', 5_000, t0, 'b::c');
		markProviderFailure('a::b', 'rate_limit', 9_000, t0, 'c');
		assert.equal(getProviderCircuitRemainingMs('a', t0, 'b::c'), 5_000);
		assert.equal(getProviderCircuitRemainingMs('a::b', t0, 'c'), 9_000);
		assert.equal(getProviderCircuitRemainingMs('a', t0, 'c'), 0);
		assert.equal(getProviderCircuitRemainingMs('a::b', t0, 'b::c'), 0);
		assert.equal(hasProviderCircuitEntryForTests('a', 'b::c'), true);
		assert.equal(hasProviderCircuitEntryForTests('a::b', 'c'), true);
	});

	it('键碰撞（OV3-9）：成功清零不跨键', () => {
		const t0 = 1_000_000;
		markProviderFailure('a', 'rate_limit', 5_000, t0, 'b::c');
		markProviderFailure('a::b', 'rate_limit', 9_000, t0, 'c');
		markProviderSuccess('a::b', t0 + 1, 'c');
		// 只清 ('a::b','c') 的计数，其未过期窗口保留；('a','b::c') 完全不受影响
		assert.equal(getProviderCircuitRemainingMs('a::b', t0 + 1, 'c'), 8_999);
		assert.equal(getProviderCircuitRemainingMs('a', t0 + 1, 'b::c'), 4_999);
		assert.equal(hasProviderCircuitEntryForTests('a', 'b::c'), true);
		assert.equal(hasProviderCircuitEntryForTests('a::b', 'c'), true);
	});

	it('键碰撞（OV3-9）：供应商键与模型键不因分隔符互相熔断', () => {
		const t0 = 1_000_000;
		markProviderFailure('a::b', 'auth', null, t0);
		assert.equal(getProviderCircuitRemainingMs('a', t0, '::b'), 0);
		assert.equal(getProviderCircuitRemainingMs('a', t0, 'b'), 0);
		assert.equal(getProviderCircuitRemainingMs('a::b', t0), 300_000);
	});
});

describe('容量与两段淘汰', () => {
	const CAPACITY = 100_000;

	it('容量上限为 100_000：写满不淘汰', () => {
		const t0 = 1_000_000;
		for (let i = 0; i < CAPACITY; i += 1) {
			markProviderFailure(`p${i}`, 'server', null, t0 + i);
		}
		assert.equal(getProviderCircuitEntryCountForTests(), CAPACITY);
		assert.equal(hasProviderCircuitEntryForTests('p0'), true);
	});

	it('第二段按 lastWriteAt 最早淘汰，且只淘汰已过期条目', () => {
		const t0 = 1_000_000;
		for (let i = 0; i < CAPACITY; i += 1) {
			markProviderFailure(`p${i}`, 'server', null, t0 + i);
		}
		markProviderFailure('pExtra', 'server', null, t0 + CAPACITY + 1);
		assert.equal(getProviderCircuitEntryCountForTests(), CAPACITY);
		assert.equal(hasProviderCircuitEntryForTests('p0'), false);
		assert.equal(hasProviderCircuitEntryForTests('p1'), true);
		assert.equal(hasProviderCircuitEntryForTests('pExtra'), true);
	});

	it('第一段先删已过期且计数为 0 的条目', () => {
		const t0 = 1_000_000;
		for (let i = 0; i < CAPACITY; i += 1) {
			markProviderFailure(`p${i}`, 'rate_limit', 1_000, t0 + i);
			// 窗口未过期时成功：计数清零、条目保留；随后窗口过期 → 第一段可删
			markProviderSuccess(`p${i}`, t0 + i + 1);
		}
		const { warnings } = captureWarnings(() => {
			markProviderFailure('pCooling', 'auth', null, t0 + CAPACITY + 10_000);
		});
		assert.equal(getProviderCircuitEntryCountForTests(), 1);
		assert.equal(hasProviderCircuitEntryForTests('pCooling'), true);
		assert.equal(warnings.length, 0);
	});

	it('第二段 MUST NOT 淘汰冷却中的条目；全部在冷却窗口内时不淘汰并记一次告警', () => {
		const t0 = 1_000_000;
		const { warnings } = captureWarnings(() => {
			for (let i = 0; i <= CAPACITY; i += 1) {
				markProviderFailure(`p${i}`, 'auth', null, t0 + i);
			}
		});
		assert.equal(getProviderCircuitEntryCountForTests(), CAPACITY + 1);
		assert.equal(hasProviderCircuitEntryForTests('p0'), true);
		assert.equal(getProviderCircuitRemainingMs('p0', t0 + CAPACITY), 300_000 - CAPACITY);
		const circuitWarnings = warnings.filter((line) => line.includes('[Gateway Circuit]'));
		assert.equal(circuitWarnings.length, 1);
	});
});

