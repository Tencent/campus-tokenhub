import { describe, expect, it } from 'vitest';
import { CURRENT_PRESET, FEATURED_MODEL_IDS, defaultSelectedModelIds } from '@/lib/onboarding/preset';
import {
  catalogReasoningSpec,
  catalogSupportsReasoning,
  getCatalogEntry,
  resolveReasoningSupport,
  SUPPORTED_TTS_MODEL_IDS,
} from '@/lib/onboarding/model-catalog';
import { resolveCatalogCategory } from '@/lib/gateway/catalog-category';

describe('默认勾选的主流模型', () => {
  const defaults = defaultSelectedModelIds();

  it('每个厂商默认勾选最新常规款 + 最新 Flash/轻量款，同厂商对话模型最多 2 个', () => {
    const byId = new Map(CURRENT_PRESET.models.map((model) => [model.id, model]));
    const vendorCounts = new Map<string, number>();
    for (const id of defaults) {
      const model = byId.get(id)!;
      if (!model.outputModalities?.includes('text')) continue;
      vendorCounts.set(model.vendor, (vendorCounts.get(model.vendor) ?? 0) + 1);
    }
    for (const [vendor, count] of vendorCounts) {
      expect(count, vendor).toBeLessThanOrEqual(2);
    }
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

  it('默认勾选各厂商最新常规款与最新 Flash 档（2 个）', () => {
    // 混元：Hy4 + Hy4 flash
    expect(defaults).toContain('hy4');
    expect(defaults).toContain('hy4-flash');
    // 智谱：GLM-5.4 + GLM-5.3 Flash
    expect(defaults).toContain('glm-5.4');
    expect(defaults).toContain('glm-5.3-flash');
    // MiniMax：M4 + M3.1 Flash
    expect(defaults).toContain('minimax-m4');
    expect(defaults).toContain('minimax-m3.1-flash');
    // 小米：MiMo V2.6 Pro + Flash
    expect(defaults).toContain('mimo-v2.6-pro');
    expect(defaults).toContain('mimo-v2.6-flash');
    // 图像：Seedream 5.0 Pro + Flash
    expect(defaults).toContain('seedream-image-v5.0-pro');
    expect(defaults).toContain('seedream-image-v5.0-flash');
    // 没有 Flash 档的厂商：保留最新旗舰
    expect(defaults).toContain('deepseek-v4.1-flash-1214');
    expect(defaults).toContain('kimi-k3.1-pro');
    expect(defaults).toContain('step-5');
    // 文本向量主力
    expect(defaults).toContain('kinfra-text-embedding-4b');
    // 旧代/重复条目仍不默认勾选
    expect(defaults).not.toContain('glm-5.3');
    expect(defaults).not.toContain('minimax-m3');
    expect(defaults).not.toContain('kling-image-v3');
    // DeepSeek 默认勾非原厂 1214，原厂直供保留在清单里但不默认勾选
    expect(defaults).not.toContain('deepseek/deepseek-flash');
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

  it('默认勾选包含 TTS 模型：模态、字符价与语音路由与官方目录一致', () => {
    const ttsDefaults = defaults.filter((id) => SUPPORTED_TTS_MODEL_IDS.has(id));
    // 默认勾选：MiniMax Speech 2.8 HD / 2.8 Turbo + 腾讯天籁最新 tenlai-tts-v1.0（2.6 Turbo 及更早不默认）
    expect(ttsDefaults).toEqual(['minimax-speech-2.8-hd', 'minimax-speech-2.8-turbo', 'tenlai-tts-v1.0']);
    const byId = new Map(CURRENT_PRESET.models.map((model) => [model.id, model]));
    for (const id of ttsDefaults) {
      const model = byId.get(id)!;
      const entry = getCatalogEntry(id)!;
      expect(entry.pricing.mode, id).toBe('per_call');
      if (entry.pricing.mode !== 'per_call') throw new Error(`${id} 不是按字符目录价`);
      expect(model.inputModalities).toEqual(['text']);
      expect(model.outputModalities).toEqual(['audio']);
      expect(
        resolveCatalogCategory({
          input_modalities: model.inputModalities,
          output_modalities: model.outputModalities,
        })
      ).toBe('tts');
      expect(model.pricingProfile?.audio_billing_mode).toBe('per_character');
      expect(model.pricingProfile?.audio?.price_per_character).toBeCloseTo(
        entry.pricing.min / 10000,
        8
      );
      expect(model.route).toMatchObject({
        requestProtocol: 'openai',
        requestOperation: 'audio.speech',
        upstreamOperation: 'audio.speech',
      });
      expect(model.route.adapter).toBeTruthy();
    }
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

describe('思考模式与默认思考级别（对齐 WorkBuddy models.json）', () => {
  it('glm-5.4 与本机 WorkBuddy 配置完全一致：默认低、可选低/高、不可关闭思考', () => {
    expect(catalogReasoningSpec('glm-5.4')).toEqual({
      defaultEffort: 'low',
      supportedEfforts: ['low', 'high'],
      canDisableThinking: false,
    });
  });

  it('DeepSeek V4 系列默认高、可选高/极致、可关闭思考', () => {
    expect(catalogReasoningSpec('deepseek/deepseek-flash')).toEqual({
      defaultEffort: 'high',
      supportedEfforts: ['high', 'max'],
      canDisableThinking: true,
    });
  });

  it('不支持的模型返回 null；返回的是副本，改它不污染目录', () => {
    expect(catalogReasoningSpec('hy-vision-2.0-instruct')).toBeNull();
    expect(catalogReasoningSpec('some-new-model')).toBeNull();

    const first = catalogReasoningSpec('glm-5.4');
    first!.supportedEfforts.push('max');
    expect(catalogReasoningSpec('glm-5.4')?.supportedEfforts).toEqual(['low', 'high']);
  });

  it('所有标注支持深度思考的目录模型都有可用配置', () => {
    const ids = [
      'glm-5.3',
      'glm-5.3-flash',
      'glm-5.4',
      'deepseek/deepseek-flash',
      'hy3',
      'hy4',
      'kimi-k3.1-pro',
      'minimax-m4',
      'mimo-v2.6-pro',
      'step-5',
    ];
    for (const id of ids) {
      const spec = catalogReasoningSpec(id);
      expect(spec, id).not.toBeNull();
      expect(spec!.supportedEfforts, id).toContain(spec!.defaultEffort);
    }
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

  it('kling-image-v3 指向专用 Kling 供应商与 tokenhub-kling-image 适配器', () => {
    const kling = CURRENT_PRESET.models.find((model) => model.id === 'kling-image-v3');
    expect(kling?.route).toMatchObject({
      providerId: 'tencent-tokenhub-kling',
      upstreamProtocol: 'volcengine',
      upstreamOperation: 'images.generations',
      adapter: 'tokenhub-kling-image',
      requestProtocol: 'openai',
      requestOperation: 'images.generations',
    });
  });
});
