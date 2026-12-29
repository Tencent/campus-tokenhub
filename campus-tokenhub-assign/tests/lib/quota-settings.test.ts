import { describe, expect, it } from 'vitest';
import { loadConfig } from '@/lib/config';
import { applyOverlay } from '@/lib/config/overlay';
import {
  readDefaultBudget,
  readDefaultRateLimit,
  toGatewayRateLimit,
  type DefaultRateLimit,
} from '@/lib/config/quota';
import { storedConfig } from '../helpers/config';

/**
 * 开户默认额度与默认限流的合并口径。
 *
 * 本文件只覆盖额度相关配置，不覆盖门户模式开关（模式判定见 lib/portal/modes 与 members 测试）。
 */

const ENV = {
  OCTAFUSE_ADMIN_BASE: 'http://gateway.test:8789',
  OCTAFUSE_PROXY_BASE: 'http://gateway.test:8790',
  OCTAFUSE_ADMIN_API_KEY: 'sk-admin-9f2c4b7e6a1d8c530b4e2f7a9c6d1e8035',
  OCTAFUSE_EXTERNAL_SYSTEM: 'campus-tokenhub',
  SESSION_SECRET: 'K7q2mZ9rT4wX8bN3vF6hJ1sL5pY0cA2d',
  PUBLIC_BASE_URL: 'http://portal.test',
};

function configWith(values: Parameters<typeof storedConfig>[0] = {}) {
  return applyOverlay(loadConfig(ENV), storedConfig(values));
}

describe('开户默认额度', () => {
  it('未配置运行期值时回落 base 默认', () => {
    const budget = readDefaultBudget(configWith());

    expect(budget).toEqual({ budgetMax: 20, budgetPeriod: 'monthly' });
  });

  it('运行期值覆盖 env 默认', () => {
    const budget = readDefaultBudget(
      configWith({ defaultBudgetMax: 500, defaultBudgetPeriod: 'daily' })
    );

    expect(budget).toEqual({ budgetMax: 500, budgetPeriod: 'daily' });
  });
});

describe('开户默认限流', () => {
  it('未配置运行期值时回落 base 默认 rpm 50 / tpm 2000000 / 两维并发 2', () => {
    expect(readDefaultRateLimit(configWith())).toEqual({
      rpm: 50,
      tpm: 2_000_000,
      imageConcurrency: 2,
      audioConcurrency: 2,
    });
  });

  it('运行期值分别覆盖两个维度', () => {
    const limit = readDefaultRateLimit(
      configWith({ defaultRateLimitRpm: 60, defaultRateLimitTpm: 200000 })
    );

    expect(limit).toEqual({
      rpm: 60,
      tpm: 200000,
      imageConcurrency: 2,
      audioConcurrency: 2,
    });
  });

  it('0 是有效值（拒绝全部），不会被当成未配置', () => {
    const limit = readDefaultRateLimit(configWith({ defaultRateLimitRpm: 0 }));

    expect(limit.rpm).toBe(0);
  });

  it('图片 / 语音并发由运行期配置覆盖', () => {
    const limit = readDefaultRateLimit(
      configWith({
        defaultRateLimitImageConcurrency: 5,
        defaultRateLimitAudioConcurrency: 1,
      })
    );

    expect(limit.imageConcurrency).toBe(5);
    expect(limit.audioConcurrency).toBe(1);
  });

  it('图片 / 语音并发的 0 是有效值，不会被 overlay 当成未配置', () => {
    const limit = readDefaultRateLimit(
      configWith({
        defaultRateLimitImageConcurrency: 0,
        defaultRateLimitAudioConcurrency: 0,
      })
    );

    expect(limit.imageConcurrency).toBe(0);
    expect(limit.audioConcurrency).toBe(0);
  });
});

describe('toGatewayRateLimit：折成网关 payload', () => {
  const empty: DefaultRateLimit = {
    rpm: null,
    tpm: null,
    imageConcurrency: null,
    audioConcurrency: null,
  };

  it('四维都未配置时返回 null（不发 rate_limit）', () => {
    expect(toGatewayRateLimit(empty)).toBeNull();
  });

  it('带出图片 / 语音两维', () => {
    expect(toGatewayRateLimit({ ...empty, imageConcurrency: 2, audioConcurrency: 3 })).toEqual({
      imageConcurrency: 2,
      audioConcurrency: 3,
    });
  });

  it('0 不被吞掉（拒绝该类全部请求）', () => {
    expect(toGatewayRateLimit({ ...empty, imageConcurrency: 0 })).toEqual({ imageConcurrency: 0 });
    expect(toGatewayRateLimit({ ...empty, audioConcurrency: 0 })).toEqual({ audioConcurrency: 0 });
  });

  it('开户默认（两维并发恒有值）一定产出非 null 的 payload', () => {
    const payload = toGatewayRateLimit(readDefaultRateLimit(configWith()));

    expect(payload).toEqual({
      rpm: 50,
      tpm: 2_000_000,
      imageConcurrency: 2,
      audioConcurrency: 2,
    });
  });
});
