'use client';

import { GUIDE_TIERS, type GuideTier } from '@/lib/guide/tabs';

/**
 * 页面一级 tab：三层接入方式。
 *
 * 用 `role="tablist"` 而不是一组普通按钮——屏幕阅读器会报「3 个标签页」，
 * 并把当前层作为选中项朗读。箭头键切换由浏览器对 tablist 的默认行为处理，
 * 这里只需保证每个 tab 可聚焦、可回车触发。
 */
export function TierTabs({
  active,
  onSelect,
}: {
  active: GuideTier;
  onSelect: (tier: GuideTier) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="接入方式"
      className="flex gap-1 rounded-full bg-cream-100 p-1"
    >
      {GUIDE_TIERS.map((tier) => {
        const selected = tier.key === active;
        return (
          <button
            key={tier.key}
            type="button"
            role="tab"
            id={`guide-tab-${tier.key}`}
            aria-selected={selected}
            aria-controls={`guide-panel-${tier.key}`}
            title={tier.hint}
            onClick={() => onSelect(tier.key)}
            className={`flex-1 rounded-full px-3 py-1.5 text-xs transition ${
              selected
                ? 'bg-ink-900 font-medium text-white shadow-card'
                : 'text-ink-500 hover:text-ink-900'
            }`}
          >
            {tier.label}
          </button>
        );
      })}
    </div>
  );
}