import { describe, expect, it } from 'vitest';
import {
  CATALOG_CATEGORY_ORDER,
  PINNED_CATEGORY_KEYS,
  describeModelCapabilities,
  resolveCatalogCategories,
  resolveCatalogCategory,
  resolveModelOperation,
  type CatalogCategoryKey,
} from '@/lib/gateway/catalog-category';
import type { CatalogModel } from '@/lib/gateway/types';

type Fixture = Pick<CatalogModel, 'input_modalities' | 'output_modalities'> & {
  id?: string;
  display_name?: string | null;
};

function fixture(input: string[], output: string[]): Fixture {
  return { input_modalities: input, output_modalities: output };
}

describe('resolveCatalogCategory', () => {
  const cases: Array<[string, Fixture | null, CatalogCategoryKey]> = [
    ['纯文本对话模型 → 大语言模型', fixture(['text'], ['text']), 'chat'],
    ['图片理解模型主分类仍是大语言模型', fixture(['text', 'image'], ['text']), 'chat'],
    ['向量模型', fixture(['text'], ['embedding']), 'embedding'],
    ['图像生成模型', fixture(['text', 'image'], ['image']), 'image'],
    ['视频生成模型', fixture(['text'], ['video']), 'video'],
    ['语音合成模型', fixture(['text'], ['audio']), 'tts'],
    ['没有模态信息按大语言模型处理', null, 'chat'],
  ];

  it.each(cases)('%s', (_name, model, expected) => {
    expect(resolveCatalogCategory(model)).toBe(expected);
  });

  it('分类顺序与设计稿一致', () => {
    expect(CATALOG_CATEGORY_ORDER).toEqual([
      'chat',
      'code',
      'multimodal',
      'image',
      'video',
      'embedding',
      'asr',
      'tts',
    ]);
  });

  it('语音合成分类固定展示，不随当前模型池为空而隐藏', () => {
    expect(PINNED_CATEGORY_KEYS).toEqual(['tts']);
  });
});

describe('resolveCatalogCategories', () => {
  it('多模态模型同时属于大语言模型与多模态理解', () => {
    expect(resolveCatalogCategories(fixture(['text', 'image'], ['text']))).toEqual(['chat', 'multimodal']);
  });

  it('代码模型按 ID 命中', () => {
    const model: Fixture = {
      ...fixture(['text'], ['text']),
      id: 'kimi-k2.7-code',
      display_name: 'Kimi K2.7 Code',
    };
    expect(resolveCatalogCategories(model)).toContain('code');
    expect(resolveCatalogCategories(model)).toContain('chat');
  });

  it('相似词不会误判成代码模型', () => {
    const model: Fixture = { ...fixture(['text'], ['text']), id: 'decode-model', display_name: 'Decode' };
    expect(resolveCatalogCategories(model)).toEqual(['chat']);
  });

  it('纯语音转写模型只归语音识别，不并入大语言模型', () => {
    expect(resolveCatalogCategories(fixture(['audio'], ['text']))).toEqual(['asr']);
  });

  it('图像/视频生成模型是互斥分类', () => {
    expect(resolveCatalogCategories(fixture(['text', 'image'], ['image']))).toEqual(['image']);
    expect(resolveCatalogCategories(fixture(['text'], ['embedding']))).toEqual(['embedding']);
  });
});

describe('describeModelCapabilities', () => {
  it('纯文本对话显示「文本生成」', () => {
    expect(describeModelCapabilities(fixture(['text'], ['text']))).toEqual(['文本生成']);
  });

  it('图片 / 视频输入合并成一个「视觉理解」（对齐腾讯云模型广场）', () => {
    expect(describeModelCapabilities(fixture(['text', 'image'], ['text']))).toEqual(['文本生成', '视觉理解']);
    expect(describeModelCapabilities(fixture(['text', 'image', 'video'], ['text']))).toEqual([
      '文本生成',
      '视觉理解',
    ]);
    expect(describeModelCapabilities(fixture(['text', 'video'], ['text']))).toEqual(['文本生成', '视觉理解']);
  });

  it('支持深度思考时排在「视觉理解」之前', () => {
    expect(describeModelCapabilities(fixture(['text', 'image'], ['text']), true)).toEqual([
      '文本生成',
      '深度思考',
      '视觉理解',
    ]);
    expect(describeModelCapabilities(fixture(['text'], ['text']), true)).toEqual(['文本生成', '深度思考']);
  });

  it('全模态输入按文本、深度思考、视觉、语音的顺序排列', () => {
    expect(describeModelCapabilities(fixture(['audio', 'image', 'text', 'video'], ['text']), true)).toEqual([
      '文本生成',
      '深度思考',
      '视觉理解',
      '语音理解',
    ]);
  });

  it('图像生成显示「图片生成」，有参考图再加「参考生成」（腾讯云叫法）', () => {
    expect(describeModelCapabilities(fixture(['text'], ['image']))).toEqual(['图片生成']);
    expect(describeModelCapabilities(fixture(['image', 'text'], ['image']))).toEqual(['图片生成', '参考生成']);
  });

  it('视频生成显示「视频生成」，有参考图再加「参考生成」', () => {
    expect(describeModelCapabilities(fixture(['text'], ['video']))).toEqual(['视频生成']);
    expect(describeModelCapabilities(fixture(['image', 'text'], ['video']))).toEqual(['视频生成', '参考生成']);
  });

  it('向量模型固定「文本向量化」', () => {
    expect(describeModelCapabilities(fixture(['text'], ['embedding']))).toEqual(['文本向量化']);
  });

  it('语音合成与纯语音转写各自有固定标签', () => {
    expect(describeModelCapabilities(fixture(['text'], ['audio']))).toEqual(['语音合成']);
    expect(describeModelCapabilities(fixture(['audio'], ['text']))).toEqual(['语音识别']);
  });

  it('语音进语音出是「语音同传」，不是语音合成', () => {
    expect(describeModelCapabilities(fixture(['audio'], ['audio', 'text']))).toEqual(['语音同传']);
  });

  it('音乐模型按名称识别成「音乐生成」', () => {
    const music: Fixture = { ...fixture(['text'], ['audio']), id: 'mureka-music-v9.5' };
    expect(describeModelCapabilities(music)).toEqual(['音乐生成']);
  });

  it('3D 模型不会被当成对话模型标「文本生成」', () => {
    expect(describeModelCapabilities(fixture(['text', 'image'], ['model']))).toEqual(['3D生成']);
  });

  it('非对话类别不会被标上「文本生成 / 深度思考」', () => {
    expect(describeModelCapabilities(fixture(['text'], ['embedding']), true)).toEqual(['文本向量化']);
    expect(describeModelCapabilities(fixture(['text'], ['image']), true)).toEqual(['图片生成']);
    expect(describeModelCapabilities(fixture(['text'], ['video']), true)).toEqual(['视频生成']);
  });
});

describe('resolveModelOperation', () => {
  function withInbound(
    input: string[],
    output: string[],
    operations: string[] | null
  ) {
    return {
      ...fixture(input, output),
      inbound: operations?.map((operation) => ({ protocol: 'openai', operation })) ?? null,
    };
  }

  it('inbound 里有非 chat 的 surface 时以它为准', () => {
    expect(resolveModelOperation(withInbound(['text'], ['text'], ['responses']))).toBe('responses');
    expect(resolveModelOperation(withInbound(['text'], ['text'], ['chat', 'messages']))).toBe('messages');
  });

  it('inbound 只有 chat 时按模态推导——生图模型', () => {
    // 回归：网关公开目录对生图模型也只下发 chat，直接取 inbound[0] 会显示成「对话」
    expect(resolveModelOperation(withInbound(['image', 'text'], ['image'], ['chat']))).toBe(
      'images.generations'
    );
  });

  it('inbound 只有 chat 时按模态推导——向量模型', () => {
    expect(resolveModelOperation(withInbound(['text'], ['embedding'], ['chat']))).toBe('embeddings');
  });

  it('inbound 只有 chat 时按模态推导——语音合成与语音识别', () => {
    expect(resolveModelOperation(withInbound(['text'], ['audio'], ['chat']))).toBe('audio.speech');
    expect(resolveModelOperation(withInbound(['audio'], ['text'], ['chat']))).toBe(
      'audio.transcriptions'
    );
  });

  it('inbound 为 null 时仍按模态推导', () => {
    expect(resolveModelOperation(withInbound(['text'], ['image'], null))).toBe('images.generations');
  });

  it('纯对话模型保持 chat', () => {
    expect(resolveModelOperation(withInbound(['text'], ['text'], ['chat']))).toBe('chat');
    expect(resolveModelOperation(withInbound(['image', 'text'], ['text'], ['chat']))).toBe('chat');
  });

  it('文生视频没有对应接口，回落到 chat', () => {
    expect(resolveModelOperation(withInbound(['text'], ['video'], ['chat']))).toBe('chat');
  });

  it('没有模态也没有 inbound 时回落到 chat', () => {
    expect(resolveModelOperation({})).toBe('chat');
    expect(resolveModelOperation(withInbound(['text'], ['text'], []))).toBe('chat');
  });
});
