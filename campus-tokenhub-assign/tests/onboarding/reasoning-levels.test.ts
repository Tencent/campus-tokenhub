import { describe, expect, it } from 'vitest';
import {
  buildReasoningLevelsMetadataJson,
  mergeReasoningLevelsMetadata,
  metadataHasReasoningLevels,
  resolveReasoningLevels,
} from '@/lib/onboarding/reasoning-levels';

function summary(tiers: string[], defaultTier: string) {
  return {
    enabled: true,
    levels: tiers.map((tier) => ({
      tier,
      api_value: tier,
      default: tier === defaultTier,
    })),
  };
}

describe('resolveReasoningLevels', () => {
  it('按模型族返回各家的思考级别与默认档位', () => {
    expect(resolveReasoningLevels('hy4')).toEqual(summary(['no_think', 'high'], 'high'));
    expect(resolveReasoningLevels('hy4-flash')).toEqual(summary(['no_think', 'high'], 'high'));
    expect(resolveReasoningLevels('hy3')).toEqual(summary(['no_think', 'low', 'high'], 'low'));
    expect(resolveReasoningLevels('deepseek-v4-pro')).toEqual(
      summary(['none', 'low', 'high', 'max'], 'low')
    );
    expect(resolveReasoningLevels('deepseek/deepseek-flash')).toEqual(
      summary(['low', 'high', 'max'], 'low')
    );
    expect(resolveReasoningLevels('glm-5.4')).toEqual(summary(['low', 'high', 'max'], 'low'));
    expect(resolveReasoningLevels('glm-5.3-flash')).toEqual(summary(['low', 'high', 'max'], 'low'));
    expect(resolveReasoningLevels('glm-5.2')).toEqual(
      summary(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], 'low')
    );
    expect(resolveReasoningLevels('kimi-k3.1-pro')).toEqual(summary(['low', 'high', 'max'], 'low'));
    expect(resolveReasoningLevels('kimi-k2.8-preview')).toEqual(
      summary(['low', 'high', 'max'], 'low')
    );
    expect(resolveReasoningLevels('minimax-m4')).toEqual(
      summary(['low', 'medium', 'high', 'xhigh', 'max'], 'low')
    );
    expect(resolveReasoningLevels('minimax-m3.1-flash')).toEqual(
      summary(['low', 'medium', 'high', 'xhigh', 'max'], 'low')
    );
    expect(resolveReasoningLevels('step-5')).toEqual(
      summary(['low', 'medium', 'high', 'xhigh', 'max'], 'low')
    );
  });

  it('不支持 reasoning_effort 的模型返回 null', () => {
    expect(resolveReasoningLevels('kimi-k2.6')).toBeNull();
    expect(resolveReasoningLevels('kimi-k2.7-code')).toBeNull();
    expect(resolveReasoningLevels('mimo-v2.6-pro')).toBeNull();
    expect(resolveReasoningLevels('kinfra-text-embedding-4b')).toBeNull();
    expect(resolveReasoningLevels('seedream-image-v5.0-flash')).toBeNull();
  });
});

describe('metadata 合并', () => {
  it('新建模型写入 metadata JSON', () => {
    const json = buildReasoningLevelsMetadataJson('hy4');
    expect(json).not.toBeNull();
    expect(JSON.parse(json!)).toEqual({ reasoning_levels: summary(['no_think', 'high'], 'high') });
    expect(buildReasoningLevelsMetadataJson('kimi-k2.6')).toBeNull();
  });

  it('合并时保留已有 metadata 的其它键', () => {
    const existing = JSON.stringify({ custom: { a: 1 }, reasoning_levels: { enabled: false, levels: [] } });
    const merged = JSON.parse(mergeReasoningLevelsMetadata(existing, 'glm-5.4')!);
    expect(merged.custom).toEqual({ a: 1 });
    expect(merged.reasoning_levels).toEqual(summary(['low', 'high', 'max'], 'low'));
  });

  it('无配置模型 merge 返回 undefined', () => {
    expect(mergeReasoningLevelsMetadata('{"a":1}', 'kimi-k2.6')).toBeUndefined();
  });

  it('检测已有模型是否配置过 reasoning_levels', () => {
    expect(metadataHasReasoningLevels(null)).toBe(false);
    expect(metadataHasReasoningLevels('{}')).toBe(false);
    expect(metadataHasReasoningLevels(JSON.stringify({ reasoning_levels: { enabled: true, levels: [] } }))).toBe(true);
    expect(metadataHasReasoningLevels({ reasoning_levels: { enabled: false, levels: [] } })).toBe(true);
  });
});
