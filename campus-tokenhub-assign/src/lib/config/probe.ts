/**
 * 配置探测：需要外部系统才能确认的事实，统一走这里。
 *
 * 探测只用「草稿值 + 当前已存值」，不写库、不写日志；失败一律映射成可读中文与稳定 code。
 *
 * 合并后只剩两个分组：网关计费币种（currency）与成员服务的腾讯云凭据（tencent）。
 */

import { POINTS_BASE_CURRENCY, POINTS_PER_YUAN } from '@/lib/portal/points';
import type { ProbeGroup } from './fields';

export type { ProbeGroup };

/** 探测入参只列真正需要的字段：腾讯云凭据允许直接用草稿测，不必先保存 */
export type ProbeDraft = {
  secretId?: string;
  secretKey?: string;
};

export type ProbeOutcome = {
  ok: boolean;
  code?: string;
  message?: string;
  detail?: Record<string, unknown>;
};

export type TencentProbeResult = {
  root: { nodeId: number; name: string } | null;
  nodeCount: number;
  multipleRoots: boolean;
};

export type TencentProbeInput = {
  secretId: string;
  secretKey: string;
};

const defaultCurrencyProvider = async (): Promise<string | null> => {
  const [{ readSystemConfig }, { getGatewayClient }] = await Promise.all([
    import('@/lib/onboarding/gateway-state'),
    import('@/lib/gateway/client'),
  ]);
  const config = await readSystemConfig(getGatewayClient());
  return config.get('BILLING_CURRENCY') ?? null;
};

/**
 * 用给定凭据拉一页部门树，作为「凭据是否可用」的探活。
 *
 * 只取一页：探测只需要确认鉴权通过，不需要完整树；完整拉取留给建号流程。
 */
const defaultTencentProbe = async ({
  secretId,
  secretKey,
}: TencentProbeInput): Promise<TencentProbeResult> => {
  const [{ getConfig }, { createOrganizationClient }] = await Promise.all([
    import('@/lib/config'),
    import('@/lib/tencent/organization'),
  ]);
  const cfg = getConfig();
  const client = createOrganizationClient({
    secretId,
    secretKey,
    region: cfg.tencentCloud.region,
    endpoint: cfg.tencentCloud.endpoint,
  });
  const { nodes } = await client.describeNodes({ maxPages: 1 });
  const roots = nodes.filter((node) => node.parentId === 0);
  const root = roots.reduce<{ nodeId: number; name: string } | null>(
    (current, node) =>
      current === null || node.nodeId < current.nodeId
        ? { nodeId: node.nodeId, name: node.name }
        : current,
    null
  );
  return { root, nodeCount: nodes.length, multipleRoots: roots.length > 1 };
};

/** 网关计费币种；读不到返回 null */
let currencyProvider: () => Promise<string | null> = defaultCurrencyProvider;

/** 腾讯云凭据探活；测试注入固定结论，避免真实请求 */
let tencentProbe: (input: TencentProbeInput) => Promise<TencentProbeResult> =
  defaultTencentProbe;

export function setProbeDeps(deps: {
  currencyProvider?: () => Promise<string | null>;
  tencentProbe?: (input: TencentProbeInput) => Promise<TencentProbeResult>;
}): void {
  if (deps.currencyProvider) currencyProvider = deps.currencyProvider;
  if (deps.tencentProbe) tencentProbe = deps.tencentProbe;
}

/** 仅测试用：恢复默认探测依赖 */
export function resetProbeDeps(): void {
  currencyProvider = defaultCurrencyProvider;
  tencentProbe = defaultTencentProbe;
}

function readString(draft: ProbeDraft, key: keyof ProbeDraft): string {
  const raw = draft[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

/** 计费币种探测：只做提示，不阻止保存 */
export async function probeCurrency(): Promise<ProbeOutcome> {
  try {
    const currency = await currencyProvider();
    const effective = (currency ?? POINTS_BASE_CURRENCY).toUpperCase();
    // 门户的「算力值」按 1 元 = 100 算力值固定换算，币种不是人民币时这个比例不成立，
    // 模型价、额度卡、看板会全部按人民币口径显示，必须显式提醒管理员。
    const warning =
      effective === POINTS_BASE_CURRENCY
        ? null
        : `网关计费币种是 ${effective}，默认额度请按该币种填写（不是人民币元）；` +
          `门户算力值按 1 元 = ${POINTS_PER_YUAN} 算力值固定换算，非 ${POINTS_BASE_CURRENCY} 时展示金额会与实际不符`;
    return {
      ok: true,
      message: warning ?? undefined,
      detail: { currency: effective, warning },
    };
  } catch {
    return { ok: false, code: 'probe_failed', message: '读取网关计费配置失败，请稍后重试' };
  }
}

/**
 * 腾讯云凭据探测。
 *
 * 优先级：草稿里的 SecretId/SecretKey → 当前生效配置。草稿只用于本次探测，
 * 不写库；对已保存配置的探测结论由接口层写进分组验证状态（含时间戳）。
 */
export async function probeTencent(draft: ProbeDraft = {}): Promise<ProbeOutcome> {
  const draftId = readString(draft, 'secretId');
  const draftKey = readString(draft, 'secretKey');
  const hasDraft = Boolean(draftId || draftKey);

  if (hasDraft && (!draftId || !draftKey)) {
    return {
      ok: false,
      code: 'not_configured',
      message: 'SecretId 与 SecretKey 必须同时填写后才能检测',
    };
  }

  const { getConfig } = await import('@/lib/config');
  const cfg = getConfig();

  const secretId = draftId || cfg.tencentCloud.secretId;
  const secretKey = draftKey || cfg.tencentCloud.secretKey;
  if (!secretId || !secretKey) {
    return {
      ok: false,
      code: 'not_configured',
      message: '请先填写腾讯云 CAM SecretId 与 SecretKey',
    };
  }

  try {
    const result = await tencentProbe({ secretId, secretKey });
    const extra = result.multipleRoots ? '（检测到多个根节点，已取编号最小者）' : '';
    return {
      ok: true,
      message: result.root
        ? `凭据有效：根节点「${result.root.name}」（ID ${result.root.nodeId}），共 ${result.nodeCount} 个节点${extra}`
        : '凭据有效，但组织下还没有部门节点',
      detail: { ...result, status: 'ok' },
    };
  } catch (error) {
    const reason = error instanceof Error && error.message ? error.message : '未知错误';
    return {
      ok: false,
      code: 'tencent_probe_failed',
      message: `腾讯云凭据校验失败：${reason}`,
      detail: { status: 'failed' },
    };
  }
}
