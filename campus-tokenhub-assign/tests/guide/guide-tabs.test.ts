import { describe, expect, it } from 'vitest';
import { GUIDE_TIERS, parseTier, tierToHash, type GuideTier } from '@/lib/guide/tabs';

describe('GUIDE_TIERS', () => {
  it('三层按展示顺序排列，key 与 hash 一一对应', () => {
    expect(GUIDE_TIERS.map((tier) => tier.key)).toEqual(['code', 'ai-tools', 'capabilities']);
    expect(GUIDE_TIERS.map((tier) => tier.hash)).toEqual(['#code', '#ai-tools', '#capabilities']);
  });

  it('每层都有中文标签', () => {
    expect(GUIDE_TIERS.map((tier) => tier.label)).toEqual(['代码接入', 'AI 工具接入', '能力接口']);
  });
});

describe('parseTier', () => {
  it.each<[string | null | undefined, GuideTier]>([
    // 三个合法值，带 # 前缀
    ['#code', 'code'],
    ['#ai-tools', 'ai-tools'],
    ['#capabilities', 'capabilities'],
    // 不带 # 前缀也要认
    ['code', 'code'],
    ['ai-tools', 'ai-tools'],
    ['capabilities', 'capabilities'],
    // 空与缺省回退默认层
    ['', 'code'],
    ['#', 'code'],
    [null, 'code'],
    [undefined, 'code'],
    // 无法识别的值回退默认层，不抛错
    ['#unknown', 'code'],
    ['#code-', 'code'],
    ['#ai_tools', 'code'],
  ])('parseTier(%j) → %s', (input, expected) => {
    expect(parseTier(input)).toBe(expected);
  });

  it('大小写不敏感', () => {
    expect(parseTier('#AI-TOOLS')).toBe('ai-tools');
    expect(parseTier('#Capabilities')).toBe('capabilities');
  });

  it('忽略前后空格', () => {
    expect(parseTier('  #ai-tools  ')).toBe('ai-tools');
    expect(parseTier('\n#capabilities\n')).toBe('capabilities');
  });

  it('多个 # 前缀只剥一层', () => {
    // ##code 不是合法 hash，回退默认层
    expect(parseTier('##code')).toBe('code');
  });
});

describe('tierToHash', () => {
  it.each<[GuideTier, string]>([
    ['code', '#code'],
    ['ai-tools', '#ai-tools'],
    ['capabilities', '#capabilities'],
  ])('tierToHash(%s) → %s', (tier, expected) => {
    expect(tierToHash(tier)).toBe(expected);
  });

  it('与 parseTier 互逆', () => {
    for (const tier of GUIDE_TIERS) {
      expect(parseTier(tierToHash(tier.key))).toBe(tier.key);
    }
  });
});
