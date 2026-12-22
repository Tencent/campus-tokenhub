import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogModel } from '@/lib/gateway/types';

vi.mock('@/lib/gateway/catalog', () => ({
  getCatalog: vi.fn(),
  listChatModels: vi.fn(),
}));

const { getCatalog, listChatModels } = await import('@/lib/gateway/catalog');
const { loadChatModels } = await import('@/lib/guide/chat-models');

function catalogModel(id: string, output: string[] = ['text']): CatalogModel {
  return {
    id,
    display_name: id,
    vendor: null,
    context_window: 1000,
    max_tokens: 100,
    input_modalities: ['text'],
    output_modalities: output,
    inbound: [{ protocol: 'openai', operation: 'chat' }],
    route_groups: ['default'],
    tags: null,
    pricing_profile: null,
    discounts: null,
  };
}

beforeEach(() => {
  vi.mocked(getCatalog).mockReset();
  vi.mocked(listChatModels).mockReset();
});

describe('loadChatModels 用户可见模型过滤', () => {
  it('不过滤时返回全部对话模型', async () => {
    vi.mocked(listChatModels).mockResolvedValue([
      { id: 'glm-5.3', name: 'GLM-5.3', inputModalities: ['text'], outputModalities: ['text'] },
      { id: 'hy4', name: 'Hy4', inputModalities: ['text'], outputModalities: ['text'] },
    ]);
    vi.mocked(getCatalog).mockResolvedValue({
      models: [catalogModel('glm-5.3'), catalogModel('hy4')],
      stale: false,
      fetchedAt: 0,
    });

    const models = await loadChatModels(null);
    expect(models.map((m) => m.id)).toEqual(['glm-5.3', 'hy4']);
  });

  it('配置可见模型后只保留可见的对话模型', async () => {
    vi.mocked(listChatModels).mockResolvedValue([
      { id: 'glm-5.3', name: 'GLM-5.3', inputModalities: ['text'], outputModalities: ['text'] },
      { id: 'hy4', name: 'Hy4', inputModalities: ['text'], outputModalities: ['text'] },
      { id: 'kimi-k3.1-pro', name: 'Kimi', inputModalities: ['text'], outputModalities: ['text'] },
    ]);
    vi.mocked(getCatalog).mockResolvedValue({
      models: [catalogModel('glm-5.3'), catalogModel('hy4'), catalogModel('kimi-k3.1-pro')],
      stale: false,
      fetchedAt: 0,
    });

    const models = await loadChatModels(new Set(['hy4']));
    expect(models.map((m) => m.id)).toEqual(['hy4']);
  });
});
