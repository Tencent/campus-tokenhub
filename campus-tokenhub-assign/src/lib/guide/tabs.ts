/**
 * 「接入指南」的三层标识与 URL hash 的双向映射。
 *
 * 三层是并列关系，不是浏览路径：所以切换用 `history.replaceState` 写 hash
 * （不产生历史记录），而不是 `pushState`。用户按一次后退应该回到进入
 * `/guide` 之前的页面，而不是在三个 tab 之间来回走。
 *
 * 这里只做纯字符串处理，不碰 `window`——组件层负责读写 hash，
 * 数据层可在 node 环境单测（`vitest.config.ts` 是 `environment: 'node'`）。
 */

export type GuideTier = 'code' | 'ai-tools' | 'capabilities';

export type GuideTierMeta = {
  key: GuideTier;
  /** 写进地址栏的 hash，含 `#` */
  hash: string;
  /** tab 上的短名 */
  label: string;
  /** 一层的用途说明，用于 tab 的 title 与无障碍描述 */
  hint: string;
};

/** 展示顺序即 tab 顺序。 */
export const GUIDE_TIERS: readonly GuideTierMeta[] = [
  {
    key: 'code',
    hash: '#code',
    label: '代码接入',
    hint: '在自己的代码里调用对话模型：cURL / Python / Node 示例与接入参数。',
  },
  {
    key: 'ai-tools',
    hash: '#ai-tools',
    label: 'AI 工具接入',
    hint: 'WorkBuddy、Zotero AI 管家、Claude Code、Codex、OpenClaw、Hermes 等客户端的接入配置。',
  },
  {
    key: 'capabilities',
    hash: '#capabilities',
    label: '能力接口',
    hint: '文生图、向量嵌入、语音合成、语音识别等无法接入图形化客户端的接口。',
  },
];

/** 无 hash 或 hash 无法识别时落到这一层。 */
export const DEFAULT_TIER: GuideTier = 'code';

const HASH_TO_TIER = new Map<string, GuideTier>(GUIDE_TIERS.map((tier) => [tier.hash, tier.key]));

/**
 * 把 `window.location.hash` 解析成层级。
 *
 * 容错优先：空值、`#`、无法识别的值一律回退 `DEFAULT_TIER`，
 * 绝不抛错——地址栏是用户可以随便改的，不能因为一个错字就白屏。
 *
 * 只剥**一层** `#`：`##code` 不是合法 hash（浏览器不会产生这种值，
 * 只有手改地址栏才可能出现），剥完得到 `#code` 后再查表若命中就认，
 * 与 `#code` 等价处理，避免用户少打一个字符就看到默认层。
 */
export function parseTier(hash: string | null | undefined): GuideTier {
  const normalized = (hash ?? '').trim().toLowerCase();
  if (normalized.startsWith('#')) {
    return HASH_TO_TIER.get(normalized) ?? DEFAULT_TIER;
  }
  // 兼容不带 # 的写法（用户可能手写成 /guide#code 之外的形态）
  return HASH_TO_TIER.get(`#${normalized}`) ?? DEFAULT_TIER;
}

/** 层级 → 写进地址栏的 hash（含 `#`）。 */
export function tierToHash(tier: GuideTier): string {
  return `#${tier}`;
}
