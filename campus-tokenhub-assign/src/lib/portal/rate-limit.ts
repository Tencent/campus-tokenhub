/**
 * 从网关的用户对象里读「每分钟限流」(RPM / TPM)。
 *
 * 网关把限流放在用户级 `rate_limit` 字段（`{"rpm": 50, "tpm": 2000000}`），
 * 未配置时为 null。字段是 TEXT JSON，不同版本可能是对象、JSON 字符串，
 * 早期实例甚至直接把 RPM 写在字段上，所以这里统一做防御式解析。
 *
 * 语义：**未配置（null）= 不限**；`0` 是有效值（拒绝全部计次请求），
 * 不能当成「没配置」吞掉，否则页面上会把「全拒绝」显示成「不限」。
 *
 * 注意：这里读的是**上限**，不是实测峰值。
 * 实测峰值走 `tpm-series` 的 `stats.peak_rpm`（按分钟分桶取最大值）。
 */

export type RateLimit = {
  /** 每分钟请求数上限；null = 不限 */
  rpm: number | null;
  /** 每分钟 token 吞吐上限；null = 不限 */
  tpm: number | null;
};

/** 常见的 RPM 键名（含网关历史上用过的写法） */
const RPM_KEYS = ['rpm', 'requests_per_minute', 'requests_per_min', 'req_per_min', 'per_minute', 'limit'];
/** 常见的 TPM 键名 */
const TPM_KEYS = ['tpm', 'tokens_per_minute', 'tokens_per_min', 'token_per_min', 'per_minute_tokens'];

/**
 * 非负整数：`0` 合法（表示拒绝全部），负数 / NaN / 空串视为未配置。
 */
function nonNegativeInteger(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : null;
  }
  return null;
}

/** 按候选键名取第一个能解析出数字的值 */
function pick(record: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const hit = nonNegativeInteger(record[key]);
    if (hit !== null) return hit;
  }
  return null;
}

/** TEXT JSON 列可能以字符串形式返回，能解析就解析，解析不了交回调用方按未配置处理 */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value) return null;
  if (typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed.startsWith('{')) return null;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 解析用户级限流，两维都可能为 null。
 *
 * 字段本身是单个数字时只认 RPM（早期实例的写法），TPM 按未配置处理。
 */
export function readRateLimit(rateLimit: unknown): RateLimit {
  const record = asRecord(rateLimit);
  if (record) {
    return { rpm: pick(record, RPM_KEYS), tpm: pick(record, TPM_KEYS) };
  }
  return { rpm: nonNegativeInteger(rateLimit), tpm: null };
}
