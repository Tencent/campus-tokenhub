/**
 * Provider 熔断（双键：供应商键 + 供应商×模型键）。
 *
 * 两个互不相干的熔断维度：
 * - 供应商键（不传 `modelKey`）：按 `providers.id` 维度，覆盖账号级失败（401 / 403 / 5xx / 未标明模型未开通的 402）。
 * - 模型键（传 `modelKey`）：按 `providers.id` × `providerModelName` 维度，覆盖只影响单个模型的失败
 *   （上游 429、「模型未开通」类 402）。
 *
 * 读点语义固定为 **读 = max(供应商键剩余, 模型键剩余)**：供应商键打开时带 `modelKey` 的读仍返回供应商键剩余，
 * 否则供应商级熔断会整体失效。写入只写本次 `failureScope` 对应的键，MUST NOT 清理另一个键。
 *
 * 按失败类别区分冷却策略（两个维度各自独立计数）：
 * - `rate_limit`（上游 429）：优先用上游 `Retry-After`（封顶 15min）；无头时按冷却周期递增退避
 *   （5s → 15s → 30s → 60s 封顶）；同一限流回合内熔断已打开时不再累加计数；一次成功即清零。
 * - `auth`（401/402/403）：5min（key 大概率失效，等待人工处理；配合告警日志）。
 * - `server`（普通 5xx）：**连续 3 次**失败后短熔断 10s；524 / fetch 不写入此类熔断。
 *   供应商键 `server` 阈值语义保持现状「连续 3 次」：窗口已过期时成功允许按现状清理条目，
 *   **不实现跨成功累计**（一次成功即清零连续失败计数）。
 *
 * 熔断中的 provider / 模型一律跳过；全部不可用时由 dispatch 层返回 429 + Retry-After。
 * 状态为单实例进程内存。
 *
 * 内部键实现：供应商键与模型键分属两张表（`providerCircuits` 与 `modelCircuits` 的嵌套 Map），
 * **不使用 `::` 之类分隔符拼接**，因此 `('a','b::c')` 与 `('a::b','c')` 天然是不同键，不会互相熔断或互相清零。
 *
 * 扫描开销与量级假设（R3-6）：
 * - `purgeIfOverCapacity` 是**全表遍历**（O(n)，n = 当前条目总数），且在每次失败写入后调用；
 *   正常量级（远小于 `MAX_ENTRIES`）下第一行 `entryCount <= MAX_ENTRIES` 直接返回，开销可忽略。
 * - `MAX_ENTRIES` = 100_000；超限时先删「已过期且计数为 0」的条目，仍超限时按 `lastWriteAt` 最早淘汰
 *   **已过期**条目，第二段 **MUST NOT** 淘汰 `openUntil > now` 的冷却中条目。
 * - 因此当全部条目都处在冷却窗口内时，超限状态可能持续（本次不淘汰任何条目），此时记一次
 *   `[Gateway Circuit]` 告警日志；持续超限期间每次失败写入都会付一次 O(n) 扫描的代价。
 *   扫描降频（记录上次扫描时间、间隔 ≥ N 秒）本期不强制。
 */

/** 熔断表容量上限（供应商键 + 模型键条目合计）。 */
const MAX_ENTRIES = 100_000;

export type ProviderFailureKind = 'rate_limit' | 'auth' | 'server';

export type ProviderCircuitFailureResult = {
	failureKind: ProviderFailureKind;
	openUntil: number;
	cooldownMs: number;
	/** 本次失败是否打开或延长了熔断窗口 */
	openedOrExtended: boolean;
};

const RATE_LIMIT_BACKOFF_MS = [5_000, 15_000, 30_000, 60_000] as const;
const RATE_LIMIT_RETRY_AFTER_CAP_MS = 900_000;
const AUTH_COOLDOWN_MS = 300_000;
const SERVER_FAILURE_THRESHOLD = 3;
const SERVER_COOLDOWN_MS = 10_000;

type CircuitEntry = {
	openUntil: number;
	consecutiveRateLimit: number;
	consecutiveServerFailures: number;
	/** 最近一次写入（失败或成功）的时间，供第二段淘汰排序 */
	lastWriteAt: number;
};

/** 供应商键：`providerId` → entry */
const providerCircuits = new Map<string, CircuitEntry>();
/** 模型键：`providerId` → (`modelKey` → entry)；嵌套结构避免任何字符串拼接碰撞 */
const modelCircuits = new Map<string, Map<string, CircuitEntry>>();
/** 两张表的条目总数（避免每次 O(n) 求和） */
let entryCount = 0;

function readEntry(providerId: string, modelKey?: string): CircuitEntry | undefined {
	if (modelKey === undefined) return providerCircuits.get(providerId);
	return modelCircuits.get(providerId)?.get(modelKey);
}

function writeEntry(
	providerId: string,
	modelKey: string | undefined,
	entry: CircuitEntry,
	now: number
): void {
	entry.lastWriteAt = now;
	if (modelKey === undefined) {
		if (!providerCircuits.has(providerId)) entryCount += 1;
		providerCircuits.set(providerId, entry);
		return;
	}
	let bucket = modelCircuits.get(providerId);
	if (!bucket) {
		bucket = new Map<string, CircuitEntry>();
		modelCircuits.set(providerId, bucket);
	}
	if (!bucket.has(modelKey)) entryCount += 1;
	bucket.set(modelKey, entry);
}

function deleteEntry(providerId: string, modelKey?: string): void {
	if (modelKey === undefined) {
		if (providerCircuits.delete(providerId)) entryCount -= 1;
		return;
	}
	const bucket = modelCircuits.get(providerId);
	if (!bucket) return;
	if (bucket.delete(modelKey)) {
		entryCount -= 1;
		if (bucket.size === 0) modelCircuits.delete(providerId);
	}
}

type EntryRef = { providerId: string; modelKey: string | undefined; entry: CircuitEntry };

function collectEntries(): EntryRef[] {
	const refs: EntryRef[] = [];
	for (const [providerId, entry] of providerCircuits) {
		refs.push({ providerId, modelKey: undefined, entry });
	}
	for (const [providerId, bucket] of modelCircuits) {
		for (const [modelKey, entry] of bucket) {
			refs.push({ providerId, modelKey, entry });
		}
	}
	return refs;
}

/**
 * 容量治理：两段淘汰。
 * 1. 先删「已过期且连续计数为 0」的条目。
 * 2. 仍超限时按 `lastWriteAt` 最早淘汰**已过期**条目；MUST NOT 淘汰 `openUntil > now` 的冷却中条目。
 *    全部条目都在冷却窗口内时本次不淘汰任何条目，并记一次 `[Gateway Circuit]` 告警。
 */
function purgeIfOverCapacity(now: number): void {
	if (entryCount <= MAX_ENTRIES) return;

	const refs = collectEntries();
	for (const ref of refs) {
		const { entry } = ref;
		if (entry.openUntil <= now && entry.consecutiveRateLimit === 0 && entry.consecutiveServerFailures === 0) {
			deleteEntry(ref.providerId, ref.modelKey);
		}
	}
	if (entryCount <= MAX_ENTRIES) return;

	const evictable = collectEntries()
		.filter((ref) => ref.entry.openUntil <= now)
		.sort((a, b) => a.entry.lastWriteAt - b.entry.lastWriteAt);
	let overflow = entryCount - MAX_ENTRIES;
	for (const ref of evictable) {
		if (overflow <= 0) break;
		deleteEntry(ref.providerId, ref.modelKey);
		overflow -= 1;
	}
	if (entryCount > MAX_ENTRIES) {
		console.warn(
			`[Gateway Circuit] circuit table over capacity but every entry is cooling down; skipping eviction entries=${entryCount} maxEntries=${MAX_ENTRIES}`
		);
	}
}

/**
 * 解析上游 `Retry-After` 头（秒数或 HTTP date）为毫秒；非法时 null。
 */
export function parseRetryAfterMs(retryAfterHeader: string | null | undefined, now = Date.now()): number | null {
	if (!retryAfterHeader) return null;
	const trimmed = retryAfterHeader.trim();
	if (/^\d+$/.test(trimmed)) {
		const seconds = Number(trimmed);
		return seconds >= 0 ? seconds * 1000 : null;
	}
	const dateMs = Date.parse(trimmed);
	if (!Number.isNaN(dateMs)) {
		return Math.max(0, dateMs - now);
	}
	return null;
}

/**
 * 记录一次失败并打开熔断。
 * @param retryAfterMs 上游建议的恢复时间（仅 `rate_limit` 生效；来自 `parseRetryAfterMs`）
 * @param modelKey 传入时只写模型键（`providerId` × `modelKey`）；不传时只写供应商键
 */
export function markProviderFailure(
	providerId: string,
	kind: ProviderFailureKind,
	retryAfterMs?: number | null,
	now = Date.now(),
	modelKey?: string
): ProviderCircuitFailureResult {
	const entry = readEntry(providerId, modelKey) ?? {
		openUntil: 0,
		consecutiveRateLimit: 0,
		consecutiveServerFailures: 0,
		lastWriteAt: now,
	};
	const previousOpenUntil = entry.openUntil;
	let appliedCooldownMs = 0;

	if (kind === 'rate_limit') {
		let cooldownMs: number;
		if (retryAfterMs != null && retryAfterMs > 0) {
			cooldownMs = Math.min(retryAfterMs, RATE_LIMIT_RETRY_AFTER_CAP_MS);
		} else {
			// 熔断已打开 = 同一限流回合的并发/连续 429，不重复升级
			if (entry.openUntil <= now) {
				entry.consecutiveRateLimit += 1;
			}
			const idx = Math.min(entry.consecutiveRateLimit - 1, RATE_LIMIT_BACKOFF_MS.length - 1);
			cooldownMs = RATE_LIMIT_BACKOFF_MS[idx]!;
		}
		appliedCooldownMs = cooldownMs;
		entry.openUntil = Math.max(entry.openUntil, now + cooldownMs);
	} else if (kind === 'auth') {
		appliedCooldownMs = AUTH_COOLDOWN_MS;
		entry.openUntil = Math.max(entry.openUntil, now + AUTH_COOLDOWN_MS);
	} else {
		const wasOpen = entry.openUntil > now;
		if (!wasOpen && entry.consecutiveServerFailures >= SERVER_FAILURE_THRESHOLD) {
			entry.consecutiveServerFailures = 0;
		}
		if (entry.openUntil <= now) {
			entry.consecutiveServerFailures += 1;
		}
		if (entry.consecutiveServerFailures >= SERVER_FAILURE_THRESHOLD) {
			appliedCooldownMs = SERVER_COOLDOWN_MS;
			entry.openUntil = Math.max(entry.openUntil, now + SERVER_COOLDOWN_MS);
		}
	}
	writeEntry(providerId, modelKey, entry, now);
	purgeIfOverCapacity(now);

	const openedOrExtended = entry.openUntil > Math.max(previousOpenUntil, now);
	const cooldownMs = entry.openUntil > now ? Math.max(0, entry.openUntil - now) : appliedCooldownMs;

	return {
		failureKind: kind,
		openUntil: entry.openUntil,
		cooldownMs,
		openedOrExtended,
	};
}

/**
 * 请求成功：清零本次路由对应键的连续失败计数（已过期的 `openUntil` 一并清理）。
 *
 * - 不传 `modelKey`：只处理供应商键，模型键不动。
 * - 传 `modelKey`：只清模型键；供应商键**尚未过期**的窗口与连续失败计数 MUST NOT 被清除，
 *   供应商键窗口已过期时按现状清理条目（避免残留陈旧计数）。
 */
export function markProviderSuccess(providerId: string, now = Date.now(), modelKey?: string): void {
	const entry = readEntry(providerId, modelKey);
	if (entry) {
		if (entry.openUntil <= now) {
			deleteEntry(providerId, modelKey);
		} else {
			entry.consecutiveRateLimit = 0;
			entry.consecutiveServerFailures = 0;
			entry.lastWriteAt = now;
		}
	}
	if (modelKey !== undefined) {
		const providerEntry = providerCircuits.get(providerId);
		if (providerEntry && providerEntry.openUntil <= now) {
			deleteEntry(providerId);
		}
	}
}

function remainingOf(entry: CircuitEntry | undefined, now: number): number {
	if (!entry) return 0;
	return Math.max(0, entry.openUntil - now);
}

/**
 * 熔断剩余毫秒数；未熔断返回 0。
 * 传 `modelKey` 时读 = max(供应商键剩余, 模型键剩余)；不传时只看供应商键。
 */
export function getProviderCircuitRemainingMs(
	providerId: string,
	now = Date.now(),
	modelKey?: string
): number {
	const providerRemaining = remainingOf(providerCircuits.get(providerId), now);
	if (modelKey === undefined) return providerRemaining;
	return Math.max(providerRemaining, remainingOf(modelCircuits.get(providerId)?.get(modelKey), now));
}

export function isProviderCircuitOpen(
	providerId: string,
	now = Date.now(),
	modelKey?: string
): boolean {
	return getProviderCircuitRemainingMs(providerId, now, modelKey) > 0;
}

/** 测试用：清空熔断状态。 */
export function resetProviderCircuitStateForTests(): void {
	providerCircuits.clear();
	modelCircuits.clear();
	entryCount = 0;
}

/** 测试用：当前条目总数（供应商键 + 模型键）。 */
export function getProviderCircuitEntryCountForTests(): number {
	return entryCount;
}

/** 测试用：指定键是否存在条目（不传 `modelKey` 查供应商键）。 */
export function hasProviderCircuitEntryForTests(providerId: string, modelKey?: string): boolean {
	return readEntry(providerId, modelKey) !== undefined;
}
