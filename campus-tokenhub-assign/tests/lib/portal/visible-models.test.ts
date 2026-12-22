import { describe, expect, it, vi } from 'vitest';
import type { GatewayUser } from '@/lib/gateway/types';

const mocks = vi.hoisted(() => ({
  loadPortalUser: vi.fn(),
}));

vi.mock('@/lib/portal/user-modes', () => ({
  loadPortalUser: mocks.loadPortalUser,
}));

const {
  annotateModelsWithVisibility,
  filterModelsByVisible,
  sortModelsAvailableFirst,
  hasVisibleModelFilter,
  isModelVisible,
  loadVisibleModelFilter,
} = await import('@/lib/portal/visible-models');

function gatewayUser(visible_models: GatewayUser['visible_models']): GatewayUser {
  return {
    id: 'user-1',
    email: 'u@example.com',
    name: null,
    budget_max: null,
    budget_base: 0,
    budget_spent: 0,
    budget_period: 'none',
    budget_reset_at: null,
    wallet_granted: 0,
    wallet_spent: 0,
    status: 'active',
    external_system: null,
    external_user_id: null,
    active_keys_count: 0,
    created_at: null,
    visible_models,
  };
}

describe('visible-models filter helpers', () => {
  const models = [{ id: 'glm-5.3' }, { id: 'hy4' }, { id: 'kimi-k3.1-pro' }];

  it('过滤集合为空时不过滤', () => {
    expect(hasVisibleModelFilter(null)).toBe(false);
    expect(filterModelsByVisible(models, null).map((m) => m.id)).toEqual([
      'glm-5.3',
      'hy4',
      'kimi-k3.1-pro',
    ]);
  });

  it('配置了可见模型时只保留集合中的模型', () => {
    const filter = new Set(['hy4']);
    expect(hasVisibleModelFilter(filter)).toBe(true);
    expect(filterModelsByVisible(models, filter).map((m) => m.id)).toEqual(['hy4']);
    expect(isModelVisible('hy4', filter)).toBe(true);
    expect(isModelVisible('glm-5.3', filter)).toBe(false);
  });

  it('annotateModelsWithVisibility 给全量模型标注 available（不过滤）', () => {
    const annotated = annotateModelsWithVisibility(models, new Set(['hy4']));
    expect(annotated.map((m) => ({ id: m.id, available: m.available }))).toEqual([
      { id: 'glm-5.3', available: false },
      { id: 'hy4', available: true },
      { id: 'kimi-k3.1-pro', available: false },
    ]);
    expect(
      annotateModelsWithVisibility(models, null).map((m) => m.available)
    ).toEqual([true, true, true]);
  });

  it('sortModelsAvailableFirst 把已开通模型排到前面且组内顺序不变', () => {
    const annotated = annotateModelsWithVisibility(models, new Set(['hy4', 'kimi-k3.1-pro']));
    expect(sortModelsAvailableFirst(annotated).map((m) => m.id)).toEqual([
      'hy4',
      'kimi-k3.1-pro',
      'glm-5.3',
    ]);
    // 全部开通时保持原顺序
    expect(
      sortModelsAvailableFirst(annotateModelsWithVisibility(models, null)).map((m) => m.id)
    ).toEqual(['glm-5.3', 'hy4', 'kimi-k3.1-pro']);
  });
});

describe('loadVisibleModelFilter', () => {
  it('用户未配置 / 空数组 / 读取失败时都不过滤（null）', async () => {
    mocks.loadPortalUser.mockResolvedValueOnce(gatewayUser(null));
    expect(await loadVisibleModelFilter('user-null')).toBeNull();

    mocks.loadPortalUser.mockResolvedValueOnce(gatewayUser([]));
    expect(await loadVisibleModelFilter('user-empty')).toBeNull();

    mocks.loadPortalUser.mockResolvedValueOnce(null);
    expect(await loadVisibleModelFilter('user-missing')).toBeNull();
  });

  it('配置了可见模型时返回过滤集合（去空白、去重）', async () => {
    mocks.loadPortalUser.mockResolvedValueOnce(gatewayUser([' glm-5.3 ', 'hy4', 'glm-5.3']));
    const filter = await loadVisibleModelFilter('user-configured');
    expect(filter ? [...filter].sort() : null).toEqual(['glm-5.3', 'hy4']);
  });

  it('未登录（无用户 ID）时不过滤', async () => {
    mocks.loadPortalUser.mockClear();
    expect(await loadVisibleModelFilter(null)).toBeNull();
    expect(mocks.loadPortalUser).not.toHaveBeenCalled();
  });
});
