/**
 * 限流解析的防御式行为：网关 `users.rate_limit` 是 TEXT JSON，
 * 不同版本可能是对象、JSON 字符串，早期实例甚至直接把 RPM 写在字段上。
 *
 * 关键不能退化的两点：
 * 1. `0` 是有效值（拒绝全部），不能被当成「未配置」吞成「不限」；
 * 2. 解析不出来时两维都是 null，页面显示「不限」而不是 NaN。
 */
import { describe, expect, it } from 'vitest';
import { readRateLimit } from '@/lib/portal/rate-limit';

describe('readRateLimit', () => {
  it('读对象形式的 { rpm, tpm }', () => {
    expect(readRateLimit({ rpm: 50, tpm: 500000 })).toEqual({ rpm: 50, tpm: 500000 });
  });

  it('只配置一维时另一维为 null', () => {
    expect(readRateLimit({ rpm: 60 })).toEqual({ rpm: 60, tpm: null });
    expect(readRateLimit({ tpm: 200000 })).toEqual({ rpm: null, tpm: 200000 });
  });

  it('0 是有效值，不能被当成未配置', () => {
    expect(readRateLimit({ rpm: 0, tpm: 0 })).toEqual({ rpm: 0, tpm: 0 });
  });

  it('解析 JSON 字符串形式', () => {
    expect(readRateLimit('{"rpm":50,"tpm":500000}')).toEqual({ rpm: 50, tpm: 500000 });
  });

  it('数字字符串按数字处理', () => {
    expect(readRateLimit({ rpm: '50', tpm: '500000' })).toEqual({ rpm: 50, tpm: 500000 });
  });

  it('小数四舍五入成整数（限流维度是「次/分钟」）', () => {
    expect(readRateLimit({ rpm: 50.6, tpm: 499999.4 })).toEqual({ rpm: 51, tpm: 499999 });
  });

  it('字段本身是单个数字时只认 RPM（早期实例写法）', () => {
    expect(readRateLimit(60)).toEqual({ rpm: 60, tpm: null });
    expect(readRateLimit('60')).toEqual({ rpm: 60, tpm: null });
  });

  it('认几种常见键名', () => {
    expect(readRateLimit({ requests_per_minute: 30 })).toEqual({ rpm: 30, tpm: null });
    expect(readRateLimit({ tokens_per_minute: 1000 })).toEqual({ rpm: null, tpm: 1000 });
  });

  it('null / 空对象 / 非法值都当作两维不限', () => {
    for (const value of [null, undefined, {}, '', 'not-json', [], { rpm: null, tpm: null }]) {
      expect(readRateLimit(value)).toEqual({ rpm: null, tpm: null });
    }
  });

  it('负数与 NaN 当作未配置', () => {
    expect(readRateLimit({ rpm: -1, tpm: Number.NaN })).toEqual({ rpm: null, tpm: null });
  });
});
