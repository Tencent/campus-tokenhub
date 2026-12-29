/**
 * 初始化计划：把 preset 与网关现状比对，产出 create / update / skip。
 *
 * 纯函数，不发起请求——先让管理员看清「会改什么」再执行，
 * 也方便单测覆盖「已存在/已改价/强制覆盖」这些分支。
 */

import type { GatewayClient } from '@/lib/gateway/client';
import { getGatewayClient } from '@/lib/gateway/client';
import type { AdminModelRow, AdminProviderRow, AdminRouteRow } from './gateway-state';
import {
  listModels,
  listProviders,
  listRoutesByProvider,
  parseJsonField,
  readSystemConfig,
} from './gateway-state';
import { CURRENT_PRESET } from './preset';
import {
  PROTOCOL_WIRE,
  resolveRouteWires,
  type OnboardingModelProtocol,
  type OnboardingPlan,
  type OnboardingPreset,
  type OnboardingRouteWire,
  type PlanAction,
  type PlanItem,
} from './types';
import { metadataHasReasoningLevels, resolveReasoningLevels } from './reasoning-levels';

export type GatewaySnapshot = {
  provider: AdminProviderRow | null;
  models: Map<string, AdminModelRow>;
  /** 一个模型可挂多条路由（一条一种协议），所以按 model_id 分组而不是一对一。 */
  routes: Map<string, AdminRouteRow[]>;
  config: Map<string, string>;
};

export async function loadSnapshot(
  client: GatewayClient = getGatewayClient(),
  preset: OnboardingPreset = CURRENT_PRESET
): Promise<GatewaySnapshot> {
  const [providers, models, routes, config] = await Promise.all([
    listProviders(client),
    listModels(client),
    listRoutesByProvider(preset.provider.id, client),
    readSystemConfig(client),
  ]);

  const routesByModel = new Map<string, AdminRouteRow[]>();
  for (const route of routes) {
    const list = routesByModel.get(route.model_id);
    if (list) list.push(route);
    else routesByModel.set(route.model_id, [route]);
  }

  return {
    provider: providers.find((item) => item.id === preset.provider.id) ?? null,
    models: new Map(models.map((model) => [model.id, model])),
    routes: routesByModel,
    config,
  };
}

export type PlanInput = {
  preset?: OnboardingPreset;
  selectedModelIds: string[];
  hasApiKey: boolean;
  forceOverwrite: boolean;
  snapshot: GatewaySnapshot;
};

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function count(action: PlanAction | undefined, summary: { create: number; update: number; skip: number }): void {
  if (action === 'create') summary.create += 1;
  else if (action === 'update') summary.update += 1;
  else if (action === 'skip') summary.skip += 1;
}

/**
 * 写回供应商端点时保留网关里已配置的 `tencent` 协议。
 *
 * 推荐清单（preset）不含 TokenHub 语音端点——它必须由管理员在网关管理台显式配置
 * （网关不做路径猜测）。门户重跑初始化时若整份覆盖 `endpoints`，会把这份配置抹掉，
 * 表现为「TTS 导入成功但每次调用都在网关侧抛运行期配置错误」。
 */
export function mergeProviderEndpoints(
  presetEndpoints: Record<string, unknown>,
  existingEndpoints: unknown
): Record<string, unknown> {
  const current = parseJsonField(existingEndpoints);
  const tencent = (current as Record<string, unknown> | null)?.tencent;
  if (presetEndpoints.tencent !== undefined || tencent === undefined) return presetEndpoints;
  return { ...presetEndpoints, tencent };
}

function planProvider(
  preset: OnboardingPreset,
  snapshot: GatewaySnapshot,
  hasApiKey: boolean
): PlanItem & { id: string } {
  const id = preset.provider.id;
  const existing = snapshot.provider;
  if (!existing) {
    return { id, action: 'create', reasons: ['网关中还没有这个供应商'] };
  }

  const reasons: string[] = [];
  if (hasApiKey) reasons.push('写入学校自己的 Key');
  const currentEndpoints = parseJsonField(existing.endpoints);
  const targetEndpoints = mergeProviderEndpoints(preset.provider.endpoints, existing.endpoints);
  const endpointsChanged = !sameJson(currentEndpoints, targetEndpoints);
  if (endpointsChanged) reasons.push('上游地址与推荐清单不一致');
  if (!hasApiKey && endpointsChanged) reasons.push('保留网关里已有的 Key');

  if (reasons.length === 0) {
    return {
      id,
      action: 'skip',
      reasons: [hasApiKey ? '已存在且无需变更' : '复用网关里已保存的 Key，不修改供应商配置'],
    };
  }
  return { id, action: 'update', reasons };
}

/** 模态是官方能力口径，与定价无关：字符串 JSON 与数组都按集合比较，顺序不同不算差异。 */
function sameModalities(current: unknown, next: string[] | null | undefined): boolean {
  if (!next) return true;
  const parsed = parseJsonField(current);
  if (!Array.isArray(parsed)) return false;
  const a = parsed.map((item) => String(item)).sort();
  const b = next.map((item) => String(item)).sort();
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function modalitiesDiffer(existing: AdminModelRow, model: OnboardingPreset['models'][number]): boolean {
  return (
    !sameModalities(existing.input_modalities, model.inputModalities) ||
    !sameModalities(existing.output_modalities, model.outputModalities)
  );
}

function planModel(
  preset: OnboardingPreset,
  modelId: string,
  snapshot: GatewaySnapshot,
  forceOverwrite: boolean
): PlanItem & { id: string } {
  const model = preset.models.find((item) => item.id === modelId);
  if (!model) return { id: modelId, action: 'skip', reasons: ['推荐清单里没有这个模型'] };

  const existing = snapshot.models.get(modelId);
  if (!existing) return { id: modelId, action: 'create', reasons: ['网关中还没有这个模型'] };

  // 能力口径（输入/输出模态）始终对齐：老版本清单漏标的图片/视频输入，重跑初始化就能补上，
  // 不需要勾「强制覆盖」，也不会因此改动定价、上下文与折扣。
  const modalityDrift = modalitiesDiffer(existing, model);
  // 同款模型跨厂商共用路由池时，模型级策略必须一致；这项也不涉及定价，始终对齐。
  const policyDrift =
    model.routePolicy !== undefined &&
    model.routePolicy !== null &&
    !sameJson(parseJsonField(existing.route_policy), model.routePolicy);
  // 思考级别默认配置只在「已有模型完全没有 reasoning_levels」时补齐；
  // 管理员在后台改过（只要该键存在）就保留现状，除非勾了「强制覆盖」。
  const reasoningDrift =
    resolveReasoningLevels(modelId) !== null && !metadataHasReasoningLevels(existing.metadata);

  if (modalityDrift || policyDrift || reasoningDrift) {
    const reasons: string[] = [];
    if (modalityDrift) reasons.push('对齐输入/输出模态（不改定价、上下文与折扣）');
    if (policyDrift) reasons.push('对齐同款模型加权路由策略（不改定价与上下文）');
    if (reasoningDrift) reasons.push('补全模型思考级别配置（不改定价、上下文与既有 metadata）');
    return { id: modelId, action: 'update', reasons };
  }

  if (!forceOverwrite) {
    return { id: modelId, action: 'skip', reasons: ['已存在且模态一致；未勾选「强制覆盖」时保留网关里现有的定价与配置'] };
  }
  return { id: modelId, action: 'update', reasons: ['按推荐清单覆盖定价与上下文'] };
}

/**
 * 找出某条路由线对应的已有路由。
 *
 * 老数据里 `upstream_operation` 可能是 `*`（通配），视为能覆盖任意路由——
 * 这类路由不再重复创建，保持既有行为。
 */
export function findRouteForWire(
  routes: readonly AdminRouteRow[] | undefined,
  wire: Pick<OnboardingRouteWire, 'upstreamOperation'>
): AdminRouteRow | undefined {
  return routes?.find(
    (route) =>
      route.upstream_operation === wire.upstreamOperation ||
      route.upstream_operation === '*' ||
      route.upstream_operation == null
  );
}

export function findRouteForProtocol(
  routes: readonly AdminRouteRow[] | undefined,
  protocol: OnboardingModelProtocol
): AdminRouteRow | undefined {
  return findRouteForWire(routes, { upstreamOperation: PROTOCOL_WIRE[protocol].upstreamOperation });
}

function planRoute(
  preset: OnboardingPreset,
  modelId: string,
  snapshot: GatewaySnapshot,
  forceOverwrite: boolean
): PlanItem & { id: string } {
  const model = preset.models.find((item) => item.id === modelId);
  if (!model) return { id: modelId, action: 'skip', reasons: ['推荐清单里没有这个模型'] };

  const wires = resolveRouteWires(model, preset.provider.endpoints);
  const existingRoutes = snapshot.routes.get(modelId);
  const missing = wires.filter((wire) => !findRouteForWire(existingRoutes, wire));

  if (missing.length > 0) {
    const labels = missing.map((wire) => wire.label).join(' / ');
    return {
      id: modelId,
      action: 'create',
      reasons: [
        existingRoutes && existingRoutes.length > 0
          ? `补建缺失协议的路由：${labels}`
          : '还没有指向该供应商的路由',
      ],
    };
  }

  // 权重是路由池分流的核心配置：不勾「强制覆盖」也要对齐，但只改 weight，不碰定价与折扣。
  const presetWeight = model.route.weight ?? 1;
  const weightDrift = wires
    .map((wire) => findRouteForWire(existingRoutes, wire))
    .filter((route): route is AdminRouteRow => route != null)
    .filter((route) => (route.weight ?? 1) !== presetWeight);

  if (!forceOverwrite) {
    if (weightDrift.length > 0) {
      const current = weightDrift[0]?.weight ?? 1;
      return {
        id: modelId,
        action: 'update',
        reasons: [`对齐路由权重 ${current} → ${presetWeight}（不改定价与折扣）`],
      };
    }
    return { id: modelId, action: 'skip', reasons: ['路由已存在且权重一致；未勾选「强制覆盖」时不改动'] };
  }
  return { id: modelId, action: 'update', reasons: ['按推荐清单覆盖路由配置、权重与折扣'] };
}

export function buildPlan(input: PlanInput): OnboardingPlan {
  const preset = input.preset ?? CURRENT_PRESET;
  const summary = { create: 0, update: 0, skip: 0 };

  const provider = planProvider(preset, input.snapshot, input.hasApiKey);
  count(provider.action, summary);

  const selected = preset.models.filter((model) => input.selectedModelIds.includes(model.id));
  const models = selected.map((model) => {
    const item = planModel(preset, model.id, input.snapshot, input.forceOverwrite);
    count(item.action, summary);
    return item;
  });

  const routes = selected.map((model) => {
    const item = planRoute(preset, model.id, input.snapshot, input.forceOverwrite);
    count(item.action, summary);
    return item;
  });

  const config = Object.entries(preset.systemConfig).map(([key, value]) => {
    const current = input.snapshot.config.get(key);
    if (current === value) {
      const item = { key, value, action: 'skip' as const, reasons: ['与推荐值一致'] };
      count(item.action, summary);
      return item;
    }
    const item = {
      key,
      value,
      action: current === undefined || input.forceOverwrite ? ('update' as const) : ('skip' as const),
      reasons: [current === undefined ? '缺失，按推荐值写入' : '当前值不同；需要勾选「强制覆盖」才会改写'],
    };
    count(item.action, summary);
    return item;
  });

  return { provider, models, routes, config, summary };
}
