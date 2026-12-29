import { describe, expect, it } from 'vitest';
import {
  assertExtraPriceWithinLimit,
  assertTtsEndpointsConfigured,
  normalizeApiKey,
  normalizeExtraModels,
  normalizeModelIds,
} from '@/lib/onboarding/validate';
import { ApiError } from '@/lib/api/guard';
import { CURRENT_PRESET } from '@/lib/onboarding/preset';
import { fakeClient, wrap } from '../helpers/fake-client';

describe('normalizeApiKey', () => {
  it('接受常规 Key 并去掉首尾空白', () => {
    expect(normalizeApiKey('  sk-abcdef123456  ')).toBe('sk-abcdef123456');
  });

  it('拒绝过短或含空白的值', () => {
    expect(() => normalizeApiKey('short')).toThrow(ApiError);
    expect(() => normalizeApiKey('sk-abc def ghi')).toThrow(ApiError);
    expect(() => normalizeApiKey(undefined)).toThrow(ApiError);
  });
});

describe('normalizeModelIds', () => {
  it('只保留推荐清单里存在的模型并去重', () => {
    const ids = normalizeModelIds(['hy4', 'hy4', 'not-in-preset']);
    expect(ids).toEqual(['hy4']);
  });

  it('一个都不合法时报 400', () => {
    expect(() => normalizeModelIds(['not-in-preset'])).toThrow(ApiError);
    expect(() => normalizeModelIds('hy4')).toThrow(ApiError);
  });
});

describe('normalizeExtraModels', () => {
  it('未收录模型必须带大于 0 的输入价', () => {
    expect(() => normalizeExtraModels([{ id: 'glm-6', inputPrice: 0, outputPrice: 8 }])).toThrow(ApiError);
    expect(() => normalizeExtraModels([{ id: 'glm-6', inputPrice: -1, outputPrice: 8 }])).toThrow(ApiError);
  });

  it('已收录的 id 与重复 id 直接忽略', () => {
    expect(normalizeExtraModels([{ id: 'hy4', inputPrice: 2, outputPrice: 8 }])).toEqual([]);
    expect(
      normalizeExtraModels([
        { id: 'glm-6', inputPrice: 2, outputPrice: 8 },
        { id: 'glm-6', inputPrice: 3, outputPrice: 9 },
      ])
    ).toEqual([{ id: 'glm-6', inputPrice: 2, outputPrice: 8 }]);
  });

  it('正常补价后返回结构化数据', () => {
    expect(normalizeExtraModels([{ id: 'qwen3-max', inputPrice: 2.5, outputPrice: 10 }])).toEqual([
      { id: 'qwen3-max', inputPrice: 2.5, outputPrice: 10 },
    ]);
  });

  it('没填价格时取静态价目表：token 模型带缓存价，图片模型带按张价', () => {
    expect(normalizeExtraModels([{ id: 'kimi-k2.6' }])).toEqual([
      { id: 'kimi-k2.6', inputPrice: 6.5, outputPrice: 27, cacheRead: 1.1 },
    ]);
    expect(normalizeExtraModels([{ id: 'kling-image-o1' }])).toEqual([
      { id: 'kling-image-o1', inputPrice: 0, outputPrice: 0, imagePrice: 0.2 },
    ]);
  });

  it('视频/3D 等网关表达不了的计费方式给出明确原因，不再要求手填价格', () => {
    expect(() => normalizeExtraModels([{ id: 'kling-video-v4' }])).toThrow(/网关暂无视频生成接口/);
    expect(() => normalizeExtraModels([{ id: 'hy-world2-scene' }])).toThrow(/网关暂无 3D 生成接口/);
  });

  it('完全不在腾讯云目录里的模型直接拒绝', () => {
    expect(() => normalizeExtraModels([{ id: 'qwen3-max' }])).toThrow(/不在腾讯云模型目录/);
  });

  it('本期支持的 TTS 可以导入；预设已收录的 TTS 不再走清单外导入', () => {
    expect(normalizeExtraModels([{ id: 'minimax-speech-2.6-hd' }])).toEqual([
      { id: 'minimax-speech-2.6-hd', inputPrice: 0, outputPrice: 0 },
    ]);
    expect(
      normalizeExtraModels([
        { id: 'minimax-speech-02-hd' },
        { id: 'tenlai-tts-v1.0' },
        { id: 'minimax-speech-2.8-hd' },
        { id: 'minimax-speech-2.8-turbo' },
        { id: 'minimax-speech-2.6-turbo' },
      ])
    ).toEqual([]);
  });

  it('不支持的语音模型报具体原因，不给笼统的「网关暂无语音接口」', () => {
    expect(() => normalizeExtraModels([{ id: 'indextts-2' }])).toThrow(/本期不支持 IndexTTS-2/);
    expect(() => normalizeExtraModels([{ id: 'hy-asr-3.0' }])).toThrow(/语音识别接口/);
    expect(() => normalizeExtraModels([{ id: 'wand-dubbing-clone-v1' }])).toThrow(/配音接口/);
    expect(() => normalizeExtraModels([{ id: 'minimax-voice-clone' }])).toThrow(/音色复刻/);
  });
});

describe('assertExtraPriceWithinLimit', () => {
  const base = { inputPrice: 0, outputPrice: 0, imagePrice: null, characterPrice: null };

  it('字符价同样受上限约束', () => {
    expect(() =>
      assertExtraPriceWithinLimit('tenlai-tts-v1.0', { ...base, characterPrice: 2_000_000 })
    ).toThrow(ApiError);
    expect(() =>
      assertExtraPriceWithinLimit('tenlai-tts-v1.0', { ...base, characterPrice: 0.00025 })
    ).not.toThrow();
  });

  it('token 价与按张价的上限行为不变', () => {
    expect(() => assertExtraPriceWithinLimit('glm-6', { ...base, inputPrice: 2_000_000 })).toThrow(ApiError);
    expect(() => assertExtraPriceWithinLimit('kling-image-o1', { ...base, imagePrice: 2_000_000 })).toThrow(
      ApiError
    );
    expect(() => assertExtraPriceWithinLimit('glm-6', { ...base, inputPrice: 8, outputPrice: 28 })).not.toThrow();
  });
});

describe('assertTtsEndpointsConfigured（R2-13）', () => {
  const TTS = [{ id: 'minimax-speech-02-hd', inputPrice: 0, outputPrice: 0 }];

  function clientWithProviders(providers: unknown[]) {
    return fakeClient((call) => {
      if (call.path === '/api/admin/providers') return wrap(providers);
      throw new Error(`未预期的请求：${call.path}`);
    });
  }

  it('没有 TTS 模型时不读网关', async () => {
    const client = clientWithProviders([]);
    await expect(
      assertTtsEndpointsConfigured([{ id: 'glm-6' }], 'tencent-tokenhub', client)
    ).resolves.toBeUndefined();
    expect(client.calls).toHaveLength(0);
  });

  it('目标供应商没有 tencent 协议时阻断并指向网关管理台', async () => {
    const client = clientWithProviders([
      { id: 'tencent-tokenhub', name: 'Tencent TokenHub', endpoints: { openai: { base: 'https://x/v1' } } },
    ]);
    await expect(assertTtsEndpointsConfigured(TTS, 'tencent-tokenhub', client)).rejects.toThrow(
      /网关管理台/
    );
    await expect(assertTtsEndpointsConfigured(TTS, 'tencent-tokenhub', client)).rejects.toThrow(
      /audio\.speech/
    );
  });

  it('预设 modelIds 里的 TTS 同样受端点校验约束', async () => {
    const client = clientWithProviders([
      { id: 'tencent-tokenhub', name: 'Tencent TokenHub', endpoints: { openai: { base: 'https://x/v1' } } },
    ]);
    await expect(
      assertTtsEndpointsConfigured(['minimax-speech-02-hd', 'tenlai-tts-v1.0'], 'tencent-tokenhub', client)
    ).rejects.toThrow(/audio\.speech/);
  });

  it('只配了 tencent.base、没有 audio.speech 模板时同样阻断', async () => {
    const client = clientWithProviders([
      { id: 'tencent-tokenhub', name: 'Tencent TokenHub', endpoints: { tencent: { base: 'https://x' } } },
    ]);
    await expect(assertTtsEndpointsConfigured(TTS, 'tencent-tokenhub', client)).rejects.toThrow(
      /audio\.speech/
    );
  });

  it('配了显式 audio.speech 模板时放行（对象与 JSON 字符串两种形态）', async () => {
    const endpoints = {
      tencent: { endpoints: { 'audio.speech': 'https://tokenhub.example.com/v1/tts' } },
    };
    await expect(
      assertTtsEndpointsConfigured(
        TTS,
        'tencent-tokenhub',
        clientWithProviders([{ id: 'tencent-tokenhub', name: 'T', endpoints }])
      )
    ).resolves.toBeUndefined();

    await expect(
      assertTtsEndpointsConfigured(
        TTS,
        'tencent-tokenhub',
        clientWithProviders([{ id: 'tencent-tokenhub', name: 'T', endpoints: JSON.stringify(endpoints) }])
      )
    ).resolves.toBeUndefined();
  });

  it('audio.speech 是空串时仍然阻断', async () => {
    const client = clientWithProviders([
      {
        id: 'tencent-tokenhub',
        name: 'T',
        endpoints: { tencent: { endpoints: { 'audio.speech': '   ' } } },
      },
    ]);
    await expect(assertTtsEndpointsConfigured(TTS, 'tencent-tokenhub', client)).rejects.toThrow(
      /audio\.speech/
    );
  });

  it('网关里还没有这个供应商时按 preset 即将写入的端点放行', async () => {
    const client = clientWithProviders([]);
    await expect(
      assertTtsEndpointsConfigured(['minimax-speech-02-hd', 'tenlai-tts-v1.0'], 'tencent-tokenhub', client)
    ).resolves.toBeUndefined();
  });

  it('preset 不含 tencent 端点且网关里没有供应商时仍然阻断', async () => {
    const client = clientWithProviders([]);
    const barePreset = {
      ...CURRENT_PRESET,
      provider: { ...CURRENT_PRESET.provider, endpoints: { openai: { base: 'https://x/v1' } } },
    };
    await expect(
      assertTtsEndpointsConfigured(TTS, 'tencent-tokenhub', client, barePreset)
    ).rejects.toThrow(/网关管理台/);
  });

  it('Tenlai 只配了 MiniMax 的 audio.speech 时阻断并提示 audio.speech.tenlai', async () => {
    const client = clientWithProviders([
      {
        id: 'tencent-tokenhub',
        name: 'T',
        endpoints: {
          tencent: { endpoints: { 'audio.speech': 'https://tokenhub.example.com/v1/wand/minimax-tts/sync_tts' } },
        },
      },
    ]);
    await expect(
      assertTtsEndpointsConfigured(['tenlai-tts-v1.0'], 'tencent-tokenhub', client)
    ).rejects.toThrow(/audio\.speech\.tenlai/);
  });

  it('MiniMax 与 Tenlai 模板分别配齐后放行（对象与 JSON 字符串两种形态）', async () => {
    const endpoints = {
      tencent: {
        endpoints: {
          'audio.speech': 'https://tokenhub.example.com/v1/wand/minimax-tts/sync_tts',
          'audio.speech.tenlai': 'https://tokenhub.example.com/v1/tenlai/ttsproxy/text_to_voice',
        },
      },
    };
    const models = ['minimax-speech-02-hd', 'tenlai-tts-v1.0'];
    await expect(
      assertTtsEndpointsConfigured(
        models,
        'tencent-tokenhub',
        clientWithProviders([{ id: 'tencent-tokenhub', name: 'T', endpoints }])
      )
    ).resolves.toBeUndefined();
    await expect(
      assertTtsEndpointsConfigured(
        models,
        'tencent-tokenhub',
        clientWithProviders([{ id: 'tencent-tokenhub', name: 'T', endpoints: JSON.stringify(endpoints) }])
      )
    ).resolves.toBeUndefined();
  });
});
