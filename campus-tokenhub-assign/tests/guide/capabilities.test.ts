import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogModel } from '@/lib/gateway/types';

vi.mock('@/lib/gateway/catalog', () => ({
  getCatalog: vi.fn(),
}));

const { getCatalog } = await import('@/lib/gateway/catalog');
const { CAPABILITY_GROUPS, groupByCapability, loadCapabilityGroups } = await import(
  '@/lib/guide/capabilities'
);

/**
 * 造一条目录模型。
 *
 * 分类走 `resolveCatalogCategory`（与模型广场同一套口径），只看模态字段；
 * `inbound` 一律给 `chat`——这是网关公开目录的真实形态，用它锁住「不得再按
 * operation 分类」这个回归点。
 */
function model(
  id: string,
  modalities: { output?: string[] | null; input?: string[] | null; name?: string | null } = {}
): CatalogModel {
  return {
    id,
    display_name: modalities.name ?? null,
    vendor: null,
    context_window: null,
    max_tokens: null,
    input_modalities: modalities.input ?? ['text'],
    output_modalities: modalities.output ?? ['text'],
    inbound: [{ protocol: 'openai', operation: 'chat' }],
    route_groups: null,
    tags: null,
    pricing_profile: null,
    discounts: null,
  };
}

describe('CAPABILITY_GROUPS', () => {
  it('四组按展示顺序排列，各自带接口地址', () => {
    expect(CAPABILITY_GROUPS.map((group) => group.key)).toEqual([
      'image',
      'embedding',
      'tts',
      'asr',
    ]);
    expect(CAPABILITY_GROUPS.map((group) => group.path)).toEqual([
      '/v1/images/generations',
      '/v1/embeddings',
      '/v1/audio/speech',
      '/v1/audio/transcriptions',
    ]);
  });

  it('语音识别标注 multipart，其余为 json', () => {
    const byKey = Object.fromEntries(CAPABILITY_GROUPS.map((group) => [group.key, group]));
    expect(byKey.asr.bodyKind).toBe('multipart');
    expect(byKey.image.bodyKind).toBe('json');
    expect(byKey.embedding.bodyKind).toBe('json');
    expect(byKey.tts.bodyKind).toBe('json');
  });
});

describe('groupByCapability', () => {
  it('按 output_modalities 归入四组', () => {
    const groups = groupByCapability([
      model('seedream-image-v5.0-flash', { output: ['image'], input: ['image', 'text'] }),
      model('kinfra-text-embedding-4b', { output: ['embedding'], input: ['text'] }),
      model('cosyvoice-v2', { output: ['audio'], input: ['text'] }),
      model('paraformer-v2', { output: ['text'], input: ['audio'] }),
    ]);

    expect(groups.map((group) => group.key)).toEqual(['image', 'embedding', 'tts', 'asr']);
    expect(groups[0].models.map((item) => item.id)).toEqual(['seedream-image-v5.0-flash']);
    expect(groups[1].models.map((item) => item.id)).toEqual(['kinfra-text-embedding-4b']);
    expect(groups[2].models.map((item) => item.id)).toEqual(['cosyvoice-v2']);
    expect(groups[3].models.map((item) => item.id)).toEqual(['paraformer-v2']);
  });

  it('回归：inbound 全是 chat 也要能归组（不得再依赖 operation）', () => {
    const groups = groupByCapability([
      model('seedream-image-v5.0-flash', { output: ['image'], input: ['image', 'text'] }),
      model('kinfra-text-embedding-4b', { output: ['embedding'], input: ['text'] }),
    ]);

    expect(groups.map((group) => group.key)).toEqual(['image', 'embedding']);
    for (const group of groups) {
      expect(group.models).toHaveLength(1);
    }
  });

  it('inbound 为 null 的模型照样按模态归组', () => {
    const image = model('kling-image-v3', { output: ['image'], input: ['image', 'text'] });
    image.inbound = null;
    const groups = groupByCapability([image]);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe('image');
  });

  it('对话模型不进任何能力组', () => {
    const groups = groupByCapability([
      model('glm-5.3', { output: ['text'], input: ['text'] }),
      model('kimi-k3.1-pro', { output: ['text'], input: ['image', 'text', 'video'] }),
      model('kimi-k2.7-code', { output: ['text'], input: ['text'], name: '代码模型' }),
    ]);

    expect(groups).toEqual([]);
  });

  it('文生视频不映射（网关没有 /v1/videos 路由）', () => {
    expect(groupByCapability([model('vid-model', { output: ['video'] })])).toEqual([]);
  });

  it('空组不返回', () => {
    const groups = groupByCapability([model('only-image', { output: ['image'] })]);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe('image');
  });

  it('四组全空时返回空数组', () => {
    expect(groupByCapability([])).toEqual([]);
  });

  it('模态字段为 null 的模型按对话类处理，不入组', () => {
    expect(
      groupByCapability([
        model('no-modalities', { output: null, input: null }),
      ])
    ).toEqual([]);
  });

  it('同组内按模型 ID 排序，保证渲染顺序稳定', () => {
    const groups = groupByCapability([
      model('zeta', { output: ['embedding'] }),
      model('alpha', { output: ['embedding'] }),
      model('mike', { output: ['embedding'] }),
    ]);

    expect(groups[0].models.map((item) => item.id)).toEqual(['alpha', 'mike', 'zeta']);
  });

  it('缺 id 的模型被跳过', () => {
    const broken = model('', { output: ['image'] });
    expect(groupByCapability([broken])).toEqual([]);
  });
});

describe('loadCapabilityGroups', () => {
  beforeEach(() => {
    vi.mocked(getCatalog).mockReset();
  });

  it('正常读取目录并分组', async () => {
    vi.mocked(getCatalog).mockResolvedValue({
      models: [model('seedream-image-v5.0-flash', { output: ['image'] })],
      stale: false,
      fetchedAt: Date.now(),
    });

    const groups = await loadCapabilityGroups();
    expect(groups.map((group) => group.key)).toEqual(['image']);
  });

  it('配置用户可见模型后只保留可见模型再分组', async () => {
    vi.mocked(getCatalog).mockResolvedValue({
      models: [
        model('seedream-image-v5.0-flash', { output: ['image'] }),
        model('kinfra-text-embedding-4b', { output: ['embedding'] }),
      ],
      stale: false,
      fetchedAt: Date.now(),
    });

    const groups = await loadCapabilityGroups(new Set(['kinfra-text-embedding-4b']));
    expect(groups.map((group) => group.key)).toEqual(['embedding']);
    expect(groups[0].models.map((item) => item.id)).toEqual(['kinfra-text-embedding-4b']);
  });

  it('getCatalog 抛错时降级为空数组，不向上抛', async () => {
    vi.mocked(getCatalog).mockRejectedValue(new Error('gateway down'));

    await expect(loadCapabilityGroups()).resolves.toEqual([]);
  });
});
