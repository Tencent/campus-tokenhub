import { describe, expect, it } from 'vitest';
import { buildPlan, type GatewaySnapshot } from '@/lib/onboarding/plan';
import type { OnboardingPreset } from '@/lib/onboarding/types';

const preset: OnboardingPreset = {
  version: 'test',
  generatedAt: '2026-11-09T00:00:00.000Z',
  provider: {
    id: 'tencent-tokenhub',
    name: 'Tencent TokenHub',
    kind: '__custom__',
    endpoints: { openai: { base: 'https://tokenhub.tencentmaas.com/v1' } },
  },
  systemConfig: { BILLING_CURRENCY: 'CNY', BUSINESS_TIMEZONE: 'Asia/Shanghai' },
  models: [
    {
      id: 'hy4',
      displayName: 'Hy4',
      vendor: 'tencent',
      contextWindow: 1024000,
      maxTokens: 64000,
      inputModalities: ['text'],
      outputModalities: ['text'],
      pricingProfile: { tiers: [{ upto: null, input_price: 6, output_price: 18 }] },
      recommended: true,
      needsPostpaid: false,
      route: {
        providerModelName: 'hy4',
        status: 'active',
        priority: 0,
        upstreamProtocol: 'openai',
        upstreamOperation: 'chat',
        priceOverride: { charged_factor: 1, metered_factor: 1 },
      },
    },
    {
      id: 'glm-5.3',
      displayName: 'GLM-5.3',
      vendor: 'zhipu',
      contextWindow: 1024000,
      maxTokens: 128000,
      inputModalities: ['text'],
      outputModalities: ['text'],
      pricingProfile: { tiers: [{ upto: null, input_price: 8, output_price: 28 }] },
      recommended: true,
      needsPostpaid: false,
      route: {
        providerModelName: 'glm-5.3',
        status: 'active',
        priority: 0,
        upstreamProtocol: 'openai',
        upstreamOperation: 'chat',
        priceOverride: { charged_factor: 1, metered_factor: 1 },
      },
    },
  ],
};

function emptySnapshot(): GatewaySnapshot {
  return { provider: null, models: new Map(), routes: new Map(), config: new Map() };
}

function seededSnapshot(): GatewaySnapshot {
  return {
    provider: {
      id: 'tencent-tokenhub',
      name: 'Tencent TokenHub',
      kind: '__custom__',
      endpoints: { openai: { base: 'https://tokenhub.tencentmaas.com/v1' } },
    },
    models: new Map([
      [
        'hy4',
        {
          id: 'hy4',
          display_name: 'Hy4',
          vendor: 'tencent',
          context_window: 1024000,
          max_tokens: 64000,
          pricing_profile: '{}',
          input_modalities: '["text"]',
          output_modalities: '["text"]',
          metadata: JSON.stringify({ reasoning_levels: { enabled: true, levels: [] } }),
        },
      ],
    ]),
    routes: new Map([
      [
        'hy4',
        [
          {
            id: 'route-1',
            model_id: 'hy4',
            provider_id: 'tencent-tokenhub',
            provider_model_name: 'hy4',
            status: 'active',
            priority: 0,
            price_override: '{}',
            upstream_protocol: 'openai',
            upstream_operation: 'chat',
          },
        ],
      ],
    ]),
    config: new Map([
      ['BILLING_CURRENCY', 'CNY'],
      ['BUSINESS_TIMEZONE', 'UTC'],
    ]),
  };
}

describe('buildPlan', () => {
  it('全新实例：provider、模型、路由、缺失配置全部新建', () => {
    const plan = buildPlan({
      preset,
      selectedModelIds: ['hy4', 'glm-5.3'],
      hasApiKey: true,
      forceOverwrite: false,
      snapshot: emptySnapshot(),
    });

    expect(plan.provider.action).toBe('create');
    expect(plan.models.map((item) => item.action)).toEqual(['create', 'create']);
    expect(plan.routes.map((item) => item.action)).toEqual(['create', 'create']);
    expect(plan.config.every((item) => item.action === 'update')).toBe(true);
    expect(plan.summary.create).toBe(5);
    expect(plan.summary.update).toBe(2);
  });

  it('未勾选强制覆盖：已存在的模型与路由跳过，已有配置值不动', () => {
    const plan = buildPlan({
      preset,
      selectedModelIds: ['hy4', 'glm-5.3'],
      hasApiKey: true,
      forceOverwrite: false,
      snapshot: seededSnapshot(),
    });

    expect(plan.provider.action).toBe('update');
    expect(plan.models[0].action).toBe('skip');
    expect(plan.models[1].action).toBe('create');
    expect(plan.routes[0].action).toBe('skip');
    const timezone = plan.config.find((item) => item.key === 'BUSINESS_TIMEZONE');
    expect(timezone?.action).toBe('skip');
  });

  it('勾选强制覆盖：已存在的模型、路由与配置都改为更新', () => {
    const plan = buildPlan({
      preset,
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: true,
      snapshot: seededSnapshot(),
    });

    expect(plan.provider.action).toBe('skip');
    expect(plan.models[0].action).toBe('update');
    expect(plan.routes[0].action).toBe('update');
    const timezone = plan.config.find((item) => item.key === 'BUSINESS_TIMEZONE');
    expect(timezone?.action).toBe('update');
  });

  it('同款模型：未勾强制覆盖也对齐 route_policy 与路由权重', () => {
    const sharedPreset: OnboardingPreset = {
      ...preset,
      models: preset.models.map((model) =>
        model.id === 'hy4'
          ? {
              ...model,
              routePolicy: { strategy: 'weighted_random' },
              route: { ...model.route, weight: 3 },
            }
          : model
      ),
    };

    const plan = buildPlan({
      preset: sharedPreset,
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: false,
      snapshot: seededSnapshot(),
    });

    expect(plan.models[0].action).toBe('update');
    expect(plan.models[0].reasons.join('；')).toContain('加权路由策略');
    expect(plan.routes[0].action).toBe('update');
    expect(plan.routes[0].reasons.join('；')).toContain('权重 1 → 3');
  });

  it('模态与官方目录不一致时也更新（只补能力口径）', () => {
    const withImage = {
      ...preset,
      models: preset.models.map((model) =>
        model.id === 'hy4' ? { ...model, inputModalities: ['text', 'image'] } : model
      ),
    };
    const plan = buildPlan({
      preset: withImage,
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: false,
      snapshot: seededSnapshot(),
    });

    expect(plan.models[0].action).toBe('update');
    expect(plan.models[0].reasons.join('；')).toContain('模态');
    // 路由与配置不受模态对齐影响
    expect(plan.routes[0].action).toBe('skip');
  });

  it('已有模型缺少思考级别配置时补全（不改定价与其它 metadata）', () => {
    const snapshot = seededSnapshot();
    const existing = snapshot.models.get('hy4')!;
    snapshot.models.set('hy4', { ...existing, metadata: JSON.stringify({ custom: true }) });
    const plan = buildPlan({
      preset,
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: false,
      snapshot,
    });

    expect(plan.models[0].action).toBe('update');
    expect(plan.models[0].reasons.join('；')).toContain('思考级别');
    expect(plan.routes[0].action).toBe('skip');
  });

  it('已有模型自带思考级别配置时不自动覆盖', () => {
    const plan = buildPlan({
      preset,
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: false,
      snapshot: seededSnapshot(),
    });

    expect(plan.models[0].action).toBe('skip');
  });

  it('复用已保存的 Key：provider 跳过并说明复用', () => {
    const plan = buildPlan({
      preset,
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: false,
      snapshot: seededSnapshot(),
    });

    expect(plan.provider.action).toBe('skip');
    expect(plan.provider.reasons.join('；')).toContain('复用网关里已保存的 Key');
  });

  it('只处理勾选的模型', () => {
    const plan = buildPlan({
      preset,
      selectedModelIds: ['glm-5.3'],
      hasApiKey: true,
      forceOverwrite: false,
      snapshot: emptySnapshot(),
    });

    expect(plan.models.map((item) => item.id)).toEqual(['glm-5.3']);
    expect(plan.routes.map((item) => item.id)).toEqual(['glm-5.3']);
  });
});

describe('多协议路由', () => {
  /** 造一份只勾了一个模型、且该模型声明了多协议的 preset。 */
  function multiProtocolPreset(protocols: ('chat' | 'responses' | 'messages')[]) {
    return {
      ...preset,
      models: [
        {
          ...preset.models.find((model) => model.id === 'hy4')!,
          route: {
            ...preset.models.find((model) => model.id === 'hy4')!.route,
            protocols,
          },
        },
      ],
    };
  }

  function snapshotWithRoutes(
    routes: { operation: string; protocol: string; weight?: number }[]
  ): GatewaySnapshot {
    return {
      ...emptySnapshot(),
      provider: {
        id: 'tencent-tokenhub',
        name: 'Tencent TokenHub',
        kind: '__custom__',
        endpoints: {},
      },
      models: new Map([
        [
          'hy4',
          {
            id: 'hy4',
            display_name: 'Hy4',
            vendor: 'tencent',
            context_window: 1024000,
            max_tokens: 64000,
            pricing_profile: '{}',
            input_modalities: '["text"]',
            output_modalities: '["text"]',
          },
        ],
      ]),
      routes: new Map([
        [
          'hy4',
          routes.map((route, index) => ({
            id: `route-${index}`,
            model_id: 'hy4',
            provider_id: 'tencent-tokenhub',
            provider_model_name: 'hy4',
            status: 'active',
            priority: 0,
            price_override: '{}',
            upstream_protocol: route.protocol,
            upstream_operation: route.operation,
          })),
        ],
      ]),
    };
  }

  it('声明三个协议、但网关只有 chat 路由时，判定为需要补建', () => {
    const plan = buildPlan({
      preset: multiProtocolPreset(['chat', 'responses', 'messages']),
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: false,
      snapshot: snapshotWithRoutes([{ operation: 'chat', protocol: 'openai' }]),
    });

    const route = plan.routes.find((item) => item.id === 'hy4')!;
    expect(route.action).toBe('create');
    expect(route.reasons.join('')).toContain('responses');
    expect(route.reasons.join('')).toContain('messages');
  });

  it('三条路由都齐且权重一致时跳过', () => {
    const plan = buildPlan({
      preset: multiProtocolPreset(['chat', 'responses', 'messages']),
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: false,
      snapshot: snapshotWithRoutes([
        { operation: 'chat', protocol: 'openai' },
        { operation: 'responses', protocol: 'openai' },
        { operation: 'messages', protocol: 'anthropic' },
      ]),
    });

    expect(plan.routes.find((item) => item.id === 'hy4')!.action).toBe('skip');
  });

  it('协议齐但权重不一致时只对齐权重', () => {
    const withWeight = multiProtocolPreset(['chat', 'messages']);
    withWeight.models[0].route = { ...withWeight.models[0].route, weight: 5 };

    const plan = buildPlan({
      preset: withWeight,
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: false,
      snapshot: snapshotWithRoutes([
        { operation: 'chat', protocol: 'openai', weight: 1 },
        { operation: 'messages', protocol: 'anthropic', weight: 1 },
      ]),
    });

    const route = plan.routes.find((item) => item.id === 'hy4')!;
    expect(route.action).toBe('update');
    expect(route.reasons.join('')).toContain('权重');
  });

  it('没声明 protocols 且供应商只配 openai 端点时保持单条 chat', () => {
    const single = {
      ...preset,
      models: [
        {
          ...preset.models.find((model) => model.id === 'hy4')!,
          route: { ...preset.models.find((model) => model.id === 'hy4')!.route, protocols: undefined },
        },
      ],
    };
    const plan = buildPlan({
      preset: single,
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: false,
      snapshot: snapshotWithRoutes([{ operation: 'chat', protocol: 'openai' }]),
    });
    expect(plan.routes.find((item) => item.id === 'hy4')!.action).toBe('skip');
  });

  it('没声明 protocols 但供应商 openai + anthropic 端点齐备时，默认按三种协议展开', () => {
    const ready = {
      ...preset,
      provider: {
        ...preset.provider,
        endpoints: {
          openai: { base: 'https://tokenhub.tencentmaas.com/v1' },
          anthropic: { base: 'https://tokenhub.tencentmaas.com' },
        },
      },
      models: [
        {
          ...preset.models.find((model) => model.id === 'hy4')!,
          route: {
            ...preset.models.find((model) => model.id === 'hy4')!.route,
            protocols: undefined,
          },
        },
      ],
    };

    const plan = buildPlan({
      preset: ready,
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: false,
      snapshot: snapshotWithRoutes([{ operation: 'chat', protocol: 'openai' }]),
    });

    const route = plan.routes.find((item) => item.id === 'hy4')!;
    expect(route.action).toBe('create');
    expect(route.reasons.join('')).toContain('responses');
    expect(route.reasons.join('')).toContain('messages');
  });

  it('通配 operation 的历史路由视为已覆盖，不重复创建', () => {
    const plan = buildPlan({
      preset: multiProtocolPreset(['chat', 'responses']),
      selectedModelIds: ['hy4'],
      hasApiKey: false,
      forceOverwrite: false,
      snapshot: snapshotWithRoutes([{ operation: '*', protocol: 'openai' }]),
    });
    expect(plan.routes.find((item) => item.id === 'hy4')!.action).toBe('skip');
  });
});
