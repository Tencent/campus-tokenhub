import { describe, expect, it } from 'vitest';
import { applyOnboarding } from '@/lib/onboarding/apply';
import { buildExtraPresetModel } from '@/lib/onboarding/extra-model';
import type { OnboardingPreset } from '@/lib/onboarding/types';
import { fakeClient, wrap, type GatewayCall } from '../helpers/fake-client';

/** 本期支持的 TTS：网关 core 注册的两个适配器覆盖的模型。 */
const SUPPORTED_TTS = [
  'minimax-speech-02-hd',
  'minimax-speech-02-turbo',
  'minimax-speech-2.6-hd',
  'minimax-speech-2.6-turbo',
  'minimax-speech-2.8-hd',
  'minimax-speech-2.8-turbo',
  'tenlai-tts-v1.0',
];

describe('buildExtraPresetModel', () => {
  it('对话模型按 token 计价，参数取自目录并带上峰谷折扣与缓存价', () => {
    const model = buildExtraPresetModel({
      id: 'deepseek-v4-pro-0813',
      inputPrice: 9,
      outputPrice: 27,
      cacheRead: 0.3,
    });

    expect(model.displayName).toBe('DeepSeek-V4-Pro 0813 正式版');
    expect(model.contextWindow).toBe(1_024_000);
    expect(model.maxTokens).toBe(384_000);
    expect(model.pricingProfile?.tiers?.[0]).toMatchObject({ input_price: 9, output_price: 27, cache_read_price: 0.3 });
    expect(model.pricingProfile?.schedule?.length).toBeGreaterThan(0);
    expect(model.route.upstreamOperation).toBe('chat');
    expect(model.outputModalities).toEqual(['text']);
  });

  it('没填价格时直接用目录价，阶梯价完整保留', () => {
    const model = buildExtraPresetModel({ id: 'minimax-m3', inputPrice: 0, outputPrice: 0 });

    expect(model.pricingProfile?.tiers).toHaveLength(2);
    expect(model.pricingProfile?.tiers?.[0]).toMatchObject({ input_price: 2.1, output_price: 8.4 });
    expect(model.inputModalities).toEqual(['text', 'image', 'video']);
  });

  it('图片模型走按张计费与 images.generations 路由', () => {
    const model = buildExtraPresetModel({
      id: 'seedream-image-v5.0-flash',
      inputPrice: 0,
      outputPrice: 0,
      imagePrice: 0.12,
    });

    expect(model.pricingProfile).toMatchObject({
      image_billing_mode: 'per_image',
      image: { default: 0.12 },
    });
    expect(model.route.upstreamOperation).toBe('images.generations');
    expect(model.outputModalities).toEqual(['image']);
    expect(model.inputModalities).toEqual(['text', 'image']);
    expect(model.needsPostpaid).toBe(true);
  });

  it('图片模型不填价也能从目录取按张价', () => {
    const model = buildExtraPresetModel({ id: 'kling-image-o1', inputPrice: 0, outputPrice: 0 });
    expect(model.pricingProfile).toMatchObject({ image_billing_mode: 'per_image', image: { default: 0.2 } });
  });

  it('向量模型挂 embeddings 路由', () => {
    const model = buildExtraPresetModel({
      id: 'kinfra-text-embedding-0.6b',
      inputPrice: 0.5,
      outputPrice: 0,
    });

    expect(model.route.upstreamOperation).toBe('embeddings');
    expect(model.outputModalities).toEqual(['embedding']);
    expect(model.contextWindow).toBe(32_000);
  });

  it('峰谷计费模型的路由窗口与目录一致、factor=1', () => {
    const model = buildExtraPresetModel({ id: 'deepseek-v4.1-flash-1017', inputPrice: 0, outputPrice: 0 });
    const schedule = model.route.priceOverride?.schedule as {
      mode: string;
      charged: { start: string; factor: number }[];
      metered: { start: string; factor: number }[];
    };
    expect(schedule.mode).toBe('multiply');
    expect(schedule.charged).toHaveLength(4);
    expect(schedule.charged.every((slot) => slot.factor === 1)).toBe(true);
    expect(schedule.charged.map((slot) => slot.start)).toEqual(['00:00', '12:00', '18:00', '00:00']);
    expect(schedule.metered).toEqual(schedule.charged);
  });

  it('网关表达不了的计费方式直接抛错', () => {
    expect(() => buildExtraPresetModel({ id: 'kling-video-v4', inputPrice: 0, outputPrice: 0 })).toThrow();
  });
});

describe('buildExtraPresetModel：TokenHub TTS', () => {
  it('MiniMax Speech 走 tencent 协议 audio.speech + tencent-tts-minimax 适配器', () => {
    const model = buildExtraPresetModel({ id: 'minimax-speech-02-hd', inputPrice: 0, outputPrice: 0 });

    expect(model.route.upstreamProtocol).toBe('tencent');
    expect(model.route.upstreamOperation).toBe('audio.speech');
    expect(model.route.adapter).toBe('tencent-tts-minimax');
    expect(model.pricingProfile).toEqual({
      audio_billing_mode: 'per_character',
      audio: { price_per_character: 0.00035 },
    });
    expect(model.outputModalities).toEqual(['audio']);
  });

  it('tenlai-tts-v1.0 走 tencent-tts-tenlai 适配器', () => {
    const model = buildExtraPresetModel({ id: 'tenlai-tts-v1.0', inputPrice: 0, outputPrice: 0 });

    expect(model.route.upstreamProtocol).toBe('tencent');
    expect(model.route.upstreamOperation).toBe('audio.speech');
    expect(model.route.adapter).toBe('tencent-tts-tenlai');
    expect(model.pricingProfile).toMatchObject({ audio: { price_per_character: 0.00025 } });
  });

  it('支持清单里的每个 TTS 都能拿到非空 adapter，且不会落回 openai/chat', () => {
    for (const id of SUPPORTED_TTS) {
      const model = buildExtraPresetModel({ id, inputPrice: 0, outputPrice: 0 });
      expect(model.route.adapter).toBeTruthy();
      expect(model.route.upstreamProtocol).toBe('tencent');
      expect(model.route.upstreamOperation).toBe('audio.speech');
    }
  });

  it('TTS 不建对话协议路由（只建 audio.speech 一条）', () => {
    const model = buildExtraPresetModel({ id: 'minimax-speech-02-hd', inputPrice: 0, outputPrice: 0 });
    expect(model.route.protocols).toBeUndefined();
  });

  it('needsPostpaid 来自门户本地静态清单', () => {
    expect(buildExtraPresetModel({ id: 'tenlai-tts-v1.0', inputPrice: 0, outputPrice: 0 }).needsPostpaid).toBe(
      true
    );
  });

  it('TTS 模型走按字符计价，不受手填 token 价影响', () => {
    const model = buildExtraPresetModel({
      id: 'minimax-speech-02-turbo',
      inputPrice: 999,
      outputPrice: 999,
    });
    expect(model.pricingProfile).toEqual({
      audio_billing_mode: 'per_character',
      audio: { price_per_character: 0.0002 },
    });
  });
});

describe('TTS 导入写进网关的 payload（R2-5）', () => {
  const preset: OnboardingPreset = {
    version: 'test',
    generatedAt: '2026-12-22T00:00:00.000Z',
    provider: {
      id: 'tencent-tokenhub',
      name: 'Tencent TokenHub',
      kind: '__custom__',
      endpoints: {
        openai: { base: 'https://tokenhub.example.com/v1' },
        tencent: { endpoints: { 'audio.speech': 'https://tokenhub.example.com/v1/tts' } },
      },
    },
    systemConfig: {},
    models: [],
  };

  it('模型与路由 payload 都不含 needsPostpaid，路由带 tencent / audio.speech / adapter', async () => {
    const bodies: { path: string; body: Record<string, unknown> }[] = [];
    const client = fakeClient((call: GatewayCall) => {
      const { path, request } = call;
      if (request?.method === 'POST' || request?.method === 'PATCH' || request?.method === 'PUT') {
        bodies.push({ path, body: (request.body ?? {}) as Record<string, unknown> });
        return wrap({ id: 'x' });
      }
      if (path === '/api/admin/providers/tencent-tokenhub/api-key') return wrap({ api_key: 'sk-stored-0001' });
      if (path === '/api/admin/config') return wrap([]);
      if (path === '/api/admin/providers') return wrap([]);
      if (path === '/api/admin/models') return wrap([]);
      if (path === '/api/admin/routes') return wrap([]);
      throw new Error(`未预期的请求：${path}`);
    });

    const { result } = await applyOnboarding({
      selectedModelIds: ['tenlai-tts-v1.0'],
      extraModels: [{ id: 'tenlai-tts-v1.0', inputPrice: 0, outputPrice: 0 }],
      apiKey: 'sk-school-1234567890',
      forceOverwrite: false,
      subject: 'stu-1',
      preset,
      client,
    });

    expect(result?.ok).toBe(true);

    const modelBody = bodies.find((entry) => entry.path === '/api/admin/models')!.body;
    expect(modelBody.pricing_profile).toEqual({
      audio_billing_mode: 'per_character',
      audio: { price_per_character: 0.00025 },
    });
    expect(Object.keys(modelBody)).not.toContain('needsPostpaid');
    expect(Object.keys(modelBody)).not.toContain('needs_postpaid');

    const routeBody = bodies.find((entry) => entry.path === '/api/admin/routes')!.body;
    expect(routeBody).toMatchObject({
      model_id: 'tenlai-tts-v1.0',
      upstream_protocol: 'tencent',
      upstream_operation: 'audio.speech',
      adapter: 'tencent-tts-tenlai',
      // 网关缺省把 request_protocol 回落到 upstream_protocol（tencent），会被判不兼容
      request_protocol: 'openai',
      request_operation: 'audio.speech',
    });
    expect(Object.keys(routeBody)).not.toContain('needsPostpaid');
    expect(Object.keys(routeBody)).not.toContain('needs_postpaid');
  });

  it('preset 不含 tencent 端点时，写回供应商不会抹掉管理台已配置的 tencent 端点', async () => {
    const presetWithoutTencent: OnboardingPreset = {
      ...preset,
      provider: {
        ...preset.provider,
        endpoints: { openai: { base: 'https://tokenhub.example.com/v1' } },
      },
    };
    const existing = {
      id: 'tencent-tokenhub',
      name: 'Tencent TokenHub',
      kind: '__custom__',
      endpoints: {
        openai: { base: 'https://tokenhub.example.com/v1' },
        tencent: { endpoints: { 'audio.speech': 'https://tokenhub.example.com/v1/tts' } },
      },
      api_key: 'sk-…0001',
    };

    const bodies: { path: string; body: Record<string, unknown> }[] = [];
    const client = fakeClient((call: GatewayCall) => {
      const { path, request } = call;
      if (request?.method === 'POST' || request?.method === 'PATCH' || request?.method === 'PUT') {
        bodies.push({ path, body: (request.body ?? {}) as Record<string, unknown> });
        return wrap({ id: 'x' });
      }
      if (path === '/api/admin/config') return wrap([]);
      if (path === '/api/admin/providers') return wrap([existing]);
      if (path === '/api/admin/models') return wrap([]);
      if (path === '/api/admin/routes') return wrap([]);
      throw new Error(`未预期的请求：${path}`);
    });

    const { result } = await applyOnboarding({
      selectedModelIds: ['tenlai-tts-v1.0'],
      extraModels: [{ id: 'tenlai-tts-v1.0', inputPrice: 0, outputPrice: 0 }],
      apiKey: 'sk-school-1234567890',
      forceOverwrite: false,
      subject: 'stu-1',
      preset: presetWithoutTencent,
      client,
    });

    expect(result?.ok).toBe(true);
    const providerBody = bodies.find((entry) => entry.path === '/api/admin/providers/tencent-tokenhub')!.body;
    expect(providerBody.endpoints).toEqual({
      openai: { base: 'https://tokenhub.example.com/v1' },
      tencent: { endpoints: { 'audio.speech': 'https://tokenhub.example.com/v1/tts' } },
    });
  });
});
