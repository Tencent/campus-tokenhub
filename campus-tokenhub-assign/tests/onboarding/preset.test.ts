import { describe, expect, it } from 'vitest';
import { CURRENT_PRESET, FEATURED_MODEL_IDS, defaultSelectedModelIds } from '@/lib/onboarding/preset';
import { catalogSupportsReasoning, resolveReasoningSupport } from '@/lib/onboarding/model-catalog';

describe('默认勾选的主流模型', () => {
  const defaults = defaultSelectedModelIds();

  it('默认数量明显少于全量，避免一上来全选', () => {
    expect(defaults.length).toBeGreaterThan(0);
    expect(defaults.length).toBeLessThan(CURRENT_PRESET.models.length / 2);
  });

  it('同厂商同类型只保留最新一代，旗舰保留常规 + Flash 两档', () => {
    const ids = new Set(CURRENT_PRESET.models.map((model) => model.id));
    // 智谱：GLM-5.4 替代 5.2 / 5.3，Flash 档保留 5.3-Flash
    expect(ids.has('glm-5.4')).toBe(true);
    expect(ids.has('glm-5.3-flash')).toBe(true);
    for (const old of ['glm-5.2', 'glm-5.3', 'glm-5.3-flashx']) {
      expect(ids.has(old), old).toBe(false);
    }
    // 混元：Hy4 + Hy4 flash，旧代 Hy3 / 旧视觉模型不再保留
    expect(ids.has('hy4')).toBe(true);
    expect(ids.has('hy4-flash')).toBe(true);
    for (const old of ['hy3', 'hy-vision-2.0-instruct', 'hunyuan-turbos-vision-video-20250728']) {
      expect(ids.has(old), old).toBe(false);
    }
    // Kimi / MiniMax / MiMo / 阶跃：只留最新代，MiniMax 与 MiMo 保留 Flash 档
    expect(ids.has('kimi-k3.1-pro')).toBe(true);
    expect(ids.has('minimax-m4')).toBe(true);
    expect(ids.has('minimax-m3.1-flash')).toBe(true);
    expect(ids.has('mimo-v2.6-pro')).toBe(true);
    expect(ids.has('mimo-v2.6-flash')).toBe(true);
    expect(ids.has('step-5')).toBe(true);
    for (const old of ['kimi-k2.7-code', 'kimi-k3', 'kimi-k3.1-pro-highspeed', 'minimax-m3', 'minimax-m4-highspeed']) {
      expect(ids.has(old), old).toBe(false);
    }
    // 图像：Seedream 保留 Pro + Flash 两档
    expect(ids.has('seedream-image-v5.0-pro')).toBe(true);
    expect(ids.has('seedream-image-v5.0-flash')).toBe(true);
  });

  it('默认列表里的 id 都能在清单里找到', () => {
    const known = new Set(CURRENT_PRESET.models.map((model) => model.id));
    for (const id of FEATURED_MODEL_IDS) {
      expect(known.has(id), id).toBe(true);
    }
  });

  it('默认勾选各家常规旗舰，Flash 档留待手动勾选', () => {
    expect(defaults).toContain('hy4');
    expect(defaults).toContain('deepseek-v4.1-flash-1214');
    expect(defaults).not.toContain('deepseek/deepseek-flash');
    expect(defaults).toContain('glm-5.4');
    expect(defaults).toContain('minimax-m4');
    expect(defaults).toContain('kimi-k3.1-pro');
    expect(defaults).toContain('seedream-image-v5.0-flash');
    expect(defaults).toContain('kinfra-text-embedding-4b');
    expect(defaults).not.toContain('glm-5.3-flash');
    expect(defaults).not.toContain('hy4-flash');
  });

  it('腾讯云清单收录各家最新模型，参数与 12-14 官方模型列表/价格页一致', () => {
    const byId = new Map(CURRENT_PRESET.models.map((model) => [model.id, model]));
    expect(byId.get('glm-5.4')).toMatchObject({ contextWindow: 1024000, maxTokens: 128000 });
    expect(byId.get('hy4-flash')).toMatchObject({ contextWindow: 1024000, maxTokens: 64000 });
    expect(byId.get('kimi-k3.1-pro')).toMatchObject({ contextWindow: 1024000, maxTokens: 1024000 });
    expect(byId.get('minimax-m4')).toMatchObject({ contextWindow: 1024000, maxTokens: 256000 });
    expect(byId.get('minimax-m3.1-flash')).toMatchObject({ contextWindow: 1024000, maxTokens: 512000 });
    expect(byId.get('step-5')).toMatchObject({ contextWindow: 1024000, maxTokens: 64000 });
  });

  it('清单里 DeepSeek 保留原厂直供与非原厂 1214 两条，默认只勾非原厂 1214', () => {
    const deepseekIds = CURRENT_PRESET.models.filter((model) => model.vendor === 'deepseek').map((model) => model.id);
    expect(deepseekIds).toEqual(['deepseek/deepseek-flash', 'deepseek-v4.1-flash-1214']);

    const byId = new Map(CURRENT_PRESET.models.map((model) => [model.id, model]));
    expect(byId.get('deepseek-v4.1-flash-1214')).toMatchObject({
      displayName: 'DeepSeek-V4.1-Flash-1214',
      contextWindow: 1024000,
      maxTokens: 384000,
      route: { providerModelName: 'deepseek-v4.1-flash-1214' },
    });
    expect(defaults).toContain('deepseek-v4.1-flash-1214');
    expect(defaults).not.toContain('deepseek/deepseek-flash');
  });
});

describe('深度思考能力（官方「能力支持」列）', () => {
  it('语言模型里标注深度思考的都为 true', () => {
    const ids = [
      'deepseek-v4.1-flash',
      'deepseek/deepseek-flash',
      'glm-5.3',
      'glm-5.3-flash',
      'hy3',
      'hy4',
      'kimi-k3.1-pro',
      'kimi-k2.7-code',
      'minimax-m3',
      'minimax-m3.1-flash',
      'mimo-v2.6-flash',
      'step-5-preview',
    ];
    for (const id of ids) {
      expect(catalogSupportsReasoning(id), id).toBe(true);
    }
  });

  it('快思考、视频理解、翻译、角色扮演模型不标深度思考', () => {
    const ids = [
      'hy-vision-2.0-instruct',
      'hunyuan-turbos-vision-video-20250728',
      'youtu-vita',
      'hy-mt2-pro',
      'hy-role',
      'hunyuan-role-latest',
    ];
    for (const id of ids) {
      expect(catalogSupportsReasoning(id), id).toBe(false);
    }
  });

  it('目录里没有的模型按不支持处理，不瞎猜', () => {
    expect(catalogSupportsReasoning('some-new-model')).toBe(false);
  });
});

describe('卡片标签用的深度思考判定（覆盖目录外的模型）', () => {
  it('目录里有的模型沿用官方标注', () => {
    expect(resolveReasoningSupport({ id: 'hy4' })).toBe(true);
    expect(resolveReasoningSupport({ id: 'hy-vision-2.0-instruct' })).toBe(false);
    expect(resolveReasoningSupport({ id: 'hy-mt2-pro' })).toBe(false);
    expect(resolveReasoningSupport({ id: 'hy-role' })).toBe(false);
  });

  it('目录里没有的文本对话模型默认标注（豆包这类非腾讯云上游）', () => {
    expect(resolveReasoningSupport({ id: 'doubao-seed-2-1-pro-260915', display_name: 'Doubao-Seed-2.1-Pro' })).toBe(true);
    expect(resolveReasoningSupport({ id: 'qwen3.5-plus' })).toBe(true);
  });

  it('翻译 / 角色扮演 / 纯转写即使不在目录也不标', () => {
    expect(resolveReasoningSupport({ id: 'qwen-mt-turbo' })).toBe(false);
    expect(resolveReasoningSupport({ id: 'custom-role-play' })).toBe(false);
    expect(resolveReasoningSupport({ id: 'unknown-1', display_name: '某翻译模型' })).toBe(false);
  });

  it('与客户端思考开关的判定保持分离：目录外模型不会因此被下发 thinking', () => {
    expect(resolveReasoningSupport({ id: 'doubao-seed-2-1-pro-260915' })).toBe(true);
    expect(catalogSupportsReasoning('doubao-seed-2-1-pro-260915')).toBe(false);
  });
});
