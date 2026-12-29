import { describe, expect, it } from 'vitest';
import {
  formatPointsConsumed,
  formatPointsFromYuan,
  formatPointsPrice,
  formatYuanPrice,
  formatYuanUnitPrice,
  POINTS_BASE_CURRENCY,
  POINTS_PER_YUAN,
  toPoints,
} from '@/lib/portal/points';

describe('算力值换算常量', () => {
  it('1 元 = 100 算力值，换算基币是人民币', () => {
    expect(POINTS_PER_YUAN).toBe(100);
    expect(POINTS_BASE_CURRENCY).toBe('CNY');
  });
});

describe('toPoints / formatPointsFromYuan', () => {
  it('整数口径用于额度与汇总', () => {
    expect(toPoints(20)).toBe(2000);
    expect(formatPointsFromYuan(20)).toBe('2,000');
  });

  it('非法值按 0 处理，不把 NaN 落到页面', () => {
    expect(toPoints(Number.NaN)).toBe(0);
    expect(formatPointsFromYuan(null)).toBe('0');
  });
});

describe('formatPointsConsumed 按量级自适应精度', () => {
  it('图片按张：0.12 元 → 12 算力值，不出现小数尾巴', () => {
    expect(formatPointsConsumed(0.12)).toBe('12');
  });

  it('向量小调用：0.000005 元 → 0.0005，不再显示为 0', () => {
    expect(formatPointsConsumed(0.000005)).toBe('0.0005');
    expect(formatPointsConsumed(0.000009)).toBe('0.0009');
  });

  it('中等金额留 1 位小数', () => {
    expect(formatPointsConsumed(0.015)).toBe('1.5');
    expect(formatPointsConsumed(0.1234)).toBe('12.3');
  });

  it('大额取整并带千分位', () => {
    expect(formatPointsConsumed(12.3456)).toBe('1,235');
  });

  it('刚好卡在档位边界', () => {
    expect(formatPointsConsumed(1)).toBe('100');
    expect(formatPointsConsumed(0.099999)).toBe('10');
    expect(formatPointsConsumed(0.0000999)).toBe('0.01');
  });

  it('CSV 场景关闭千分位', () => {
    expect(formatPointsConsumed(12.3456, { grouping: false })).toBe('1235');
  });

  it('0 与非法值都返回 0', () => {
    expect(formatPointsConsumed(0)).toBe('0');
    expect(formatPointsConsumed(Number.NaN)).toBe('0');
    expect(formatPointsConsumed(undefined)).toBe('0');
  });
});

describe('formatPointsPrice 单价口径保持两位小数', () => {
  it('0.6 元/百万 tokens → 60', () => {
    expect(formatPointsPrice(0.6)).toBe('60');
    expect(formatPointsPrice(null)).toBe('—');
  });
});

describe('真实人民币单价格式化', () => {
  it('保留必要的小数位并带千分位', () => {
    expect(formatYuanPrice(8)).toBe('8');
    expect(formatYuanPrice(0.02)).toBe('0.02');
    expect(formatYuanPrice(0.0066)).toBe('0.0066');
    expect(formatYuanPrice(1234.5)).toBe('1,234.5');
    expect(formatYuanPrice(null)).toBe('—');
  });

  it('拼接单位，非法值只返回破折号', () => {
    expect(formatYuanUnitPrice(8, '百万 tokens')).toBe('8 元/百万 tokens');
    expect(formatYuanUnitPrice(0.12, '张')).toBe('0.12 元/张');
    expect(formatYuanUnitPrice(undefined, 'M')).toBe('—');
  });
});
