import { describe, expect, it } from 'vitest';
import {
  MODEL_CATALOG,
  SUPPORTED_TTS_MODEL_IDS,
  catalogPriceText,
  catalogUnsupportedReason,
  getCatalogEntry,
  isCatalogImportable,
  type ModelCatalogEntry,
} from '@/lib/onboarding/model-catalog';

/** 本期支持的 TTS：网关 core 注册的两个适配器覆盖的模型（与 D2 的 upstreamModels 一致）。 */
const SUPPORTED_TTS = [
  'minimax-speech-02-hd',
  'minimax-speech-02-turbo',
  'minimax-speech-2.6-hd',
  'minimax-speech-2.6-turbo',
  'minimax-speech-2.8-hd',
  'minimax-speech-2.8-turbo',
  'tenlai-tts-v1.0',
];

function entry(id: string): ModelCatalogEntry {
  const found = getCatalogEntry(id);
  if (!found) throw new Error(`目录缺少模型：${id}`);
  return found;
}

describe('本期支持的 TTS 可导入', () => {
  it('支持清单就是这 7 个模型 id', () => {
    expect([...SUPPORTED_TTS_MODEL_IDS].sort()).toEqual([...SUPPORTED_TTS].sort());
  });

  it('MiniMax Speech 系列与 tenlai-tts-v1.0 可导入且没有不支持原因', () => {
    for (const id of SUPPORTED_TTS) {
      expect(isCatalogImportable(entry(id))).toBe(true);
      expect(catalogUnsupportedReason(entry(id))).toBeNull();
    }
  });
});

describe('本期不支持的语音模型给出具体原因', () => {
  it('语音识别', () => {
    for (const id of ['hy-asr-3.0', 'tenlai-asr-v1.0', 'wand-asr-v1']) {
      expect(isCatalogImportable(entry(id))).toBe(false);
      expect(catalogUnsupportedReason(entry(id))).toContain('网关暂无 OpenAI 兼容语音识别接口');
    }
  });

  it('配音', () => {
    for (const id of ['wand-dubbing-clone-v1', 'wand-dubbing-clone-v2', 'wand-dubbing-sts-v1']) {
      expect(isCatalogImportable(entry(id))).toBe(false);
      expect(catalogUnsupportedReason(entry(id))).toContain('网关暂无配音接口');
    }
  });

  it('音色复刻与设计', () => {
    for (const id of ['minimax-voice-clone', 'minimax-voice-design']) {
      expect(isCatalogImportable(entry(id))).toBe(false);
      expect(catalogUnsupportedReason(entry(id))).toContain('网关暂无音色复刻 / 音色设计接口');
    }
  });

  it('IndexTTS-2', () => {
    expect(isCatalogImportable(entry('indextts-2'))).toBe(false);
    expect(catalogUnsupportedReason(entry('indextts-2'))).toContain('本期不支持 IndexTTS-2');
  });

  it('不可导入的语音模型不再只有笼统的「网关暂无语音接口」', () => {
    const generic = '网关暂无 OpenAI 兼容语音接口，只展示参数与价格';
    for (const model of Object.values(MODEL_CATALOG).filter((item) => item.category === 'audio')) {
      const reason = catalogUnsupportedReason(model);
      if (reason === null) continue;
      expect(reason).not.toBe(generic);
      expect(reason.length).toBeGreaterThan(0);
    }
  });

  it('可导入性只看显式模型 id 清单，计价字段不参与判定', () => {
    const unlisted: ModelCatalogEntry = {
      id: 'brand-new-tts',
      name: 'Brand New TTS',
      vendor: 'other',
      category: 'audio',
      input: ['text'],
      output: ['audio'],
      pricing: { mode: 'per_call', min: 1, max: 1, unit: '万字符' },
    };
    expect(isCatalogImportable(unlisted)).toBe(false);
    const reason = catalogUnsupportedReason(unlisted);
    expect(reason).not.toBeNull();
    expect(reason).not.toContain('语音识别接口');

    // 上游把计价改成按秒：仍然是「本期不支持」，不能被误判成语音识别。
    const perSecond: ModelCatalogEntry = {
      ...unlisted,
      id: 'brand-new-tts-per-second',
      pricing: { mode: 'per_second', min: 0.001, max: 0.001 },
    };
    expect(isCatalogImportable(perSecond)).toBe(false);
    expect(catalogUnsupportedReason(perSecond)).not.toContain('语音识别接口');

    // 清单内的模型即使上游改了计价单位也仍然可导入。
    const listed: ModelCatalogEntry = {
      ...unlisted,
      id: 'tenlai-tts-v1.0',
      pricing: { mode: 'per_second', min: 0.001, max: 0.001 },
    };
    expect(isCatalogImportable(listed)).toBe(true);
    expect(catalogUnsupportedReason(listed)).toBeNull();
  });
});

describe('既有计费方式行为不变', () => {
  it('token 与按张仍可导入，离线与视频 / 3D / 音乐仍不可导入且文案不变', () => {
    expect(isCatalogImportable(entry('glm-5.3'))).toBe(true);
    expect(catalogUnsupportedReason(entry('glm-5.3'))).toBeNull();
    expect(isCatalogImportable(entry('seedream-image-v5.0-flash'))).toBe(true);
    expect(catalogUnsupportedReason(entry('seedream-image-v5.0-flash'))).toBeNull();

    expect(isCatalogImportable(entry('deepseek-v4-flash-202605'))).toBe(false);
    expect(catalogUnsupportedReason(entry('deepseek-v4-flash-202605'))).toContain('下线');
    expect(catalogUnsupportedReason(entry('kling-video-v4'))).toContain('网关暂无视频生成接口');
    expect(catalogUnsupportedReason(entry('hy-world2-scene'))).toContain('网关暂无 3D 生成接口');
    expect(catalogUnsupportedReason(entry('minimax-music-v2.6'))).toContain('网关暂无音乐生成接口');
  });
});

describe('catalogPriceText 支持按万字符计价', () => {
  it('TTS 展示 元/万字符 与 算力值/万字符', () => {
    expect(catalogPriceText(entry('tenlai-tts-v1.0'), 'yuan')).toBe('2.5 元/万字符');
    expect(catalogPriceText(entry('tenlai-tts-v1.0'))).toContain('算力值/万字符');
    expect(catalogPriceText(entry('minimax-speech-02-hd'), 'yuan')).toBe('3.5 元/万字符');
    expect(catalogPriceText(entry('minimax-speech-02-turbo'), 'yuan')).toBe('2 元/万字符');
  });
});
