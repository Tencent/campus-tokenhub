import { afterEach, describe, expect, it } from 'vitest';
import { probeCurrency, resetProbeDeps, setProbeDeps } from '@/lib/config/probe';

/** 只替换币种读取依赖，其余探测保持默认 */
function withCurrency(provider: () => Promise<string | null>): void {
  setProbeDeps({ currencyProvider: provider });
}

afterEach(() => {
  resetProbeDeps();
});

describe('probeCurrency', () => {
  it('人民币不加提示', async () => {
    withCurrency(async () => 'CNY');
    const outcome = await probeCurrency();
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toBeUndefined();
    expect(outcome.detail?.currency).toBe('CNY');
  });

  it('外币提示额度单位，并点明算力值固定按人民币换算会失真', async () => {
    withCurrency(async () => 'usd');
    const outcome = await probeCurrency();
    expect(outcome.ok).toBe(true);
    expect(outcome.detail?.currency).toBe('USD');
    expect(outcome.message).toContain('USD');
    expect(outcome.message).toContain('非 CNY 时展示金额会与实际不符');
  });

  it('读不到币种按人民币处理，不误报', async () => {
    withCurrency(async () => null);
    const outcome = await probeCurrency();
    expect(outcome.ok).toBe(true);
    expect(outcome.detail?.currency).toBe('CNY');
    expect(outcome.message).toBeUndefined();
  });

  it('读取失败映射成稳定 code', async () => {
    withCurrency(async () => {
      throw new Error('gateway down');
    });
    const outcome = await probeCurrency();
    expect(outcome.ok).toBe(false);
    expect(outcome.code).toBe('probe_failed');
  });
});
