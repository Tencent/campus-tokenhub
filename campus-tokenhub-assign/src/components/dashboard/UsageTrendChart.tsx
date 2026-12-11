'use client';

import { useCallback, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { formatPointsConsumed } from '@/lib/portal/points';
import { formatTokens } from '@/lib/portal/usage-format';
import { ChartTooltip } from './ChartTooltip';

/** 趋势点：value 是网关金额（元），提示框里统一折算成算力值展示 */
export type TrendChartPoint = {
  label: string;
  value: number;
  /** 未按模型/密钥筛选时附带的明细，用于提示框展示更多口径 */
  requests?: number;
  tokens?: number;
};

const WIDTH = 720;
const HEIGHT = 240;

/** 算力值：与看板明细共用一套量级精度，避免单日消耗很小时全变成 0 */
function formatPointsValue(yuan: number): string {
  return formatPointsConsumed(yuan);
}

/** 只取 MM-DD：年份对看板的 24 小时 / 30 天窗口没有信息量，横轴要短 */
function shortDay(label: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(label) ? label.slice(5) : label;
}

/** 消耗趋势：折线 + 面积，带 Y 轴数值刻度与 X 轴日期锚点 */
export function UsageTrendChart({
  points,
  className = 'h-full',
}: {
  points: TrendChartPoint[];
  className?: string;
}) {
  const count = points.length;
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const active = activeIndex !== null && activeIndex >= 0 && activeIndex < count ? activeIndex : null;

  const handlePointer = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      if (rect.width <= 0 || count === 0) return;
      const ratio = (event.clientX - rect.left) / rect.width;
      const nearest = count > 1 ? Math.round(ratio * (count - 1)) : 0;
      setActiveIndex(Math.min(count - 1, Math.max(0, nearest)));
    },
    [count]
  );

  const hasData = points.some((item) => item.value > 0);
  if (count === 0 || !hasData) {
    return (
      <div className={`flex w-full flex-col items-center justify-center gap-1 rounded-control bg-cream/50 ${className}`}>
        <p className="text-xs font-medium text-ink-700">这段时间没有消耗记录</p>
        <p className="text-[11px] text-ink-500">去「接入指南」发一条测试请求，这里就会出现趋势。</p>
      </div>
    );
  }

  const peak = Math.max(...points.map((item) => Math.max(0, item.value)), 1);
  const step = count > 1 ? WIDTH / (count - 1) : WIDTH;
  const xOf = (index: number): number => (count > 1 ? index * step : WIDTH / 2);
  /** 绘图区铺满容器：Y 轴标签按同一比例定位，才能和网格线对齐 */
  const yOf = (value: number): number => HEIGHT - (Math.max(0, value) / peak) * HEIGHT;

  const coords = points.map((item, index) => [xOf(index), yOf(item.value)] as const);
  // 只有一个点时（「今日」区间）画一条水平线，别画成三角形
  const singleY = count === 1 ? yOf(points[0].value) : null;
  const line =
    singleY === null
      ? coords.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
      : `M0,${singleY.toFixed(1)} L${WIDTH},${singleY.toFixed(1)}`;
  const area = singleY === null ? `${line} L${WIDTH},${HEIGHT} L0,${HEIGHT} Z` : '';

  const activePoint = active === null ? null : points[active];
  const activeXPercent = active === null ? 0 : (xOf(active) / WIDTH) * 100;
  const activeYPercent = active === null ? 0 : (yOf(points[active].value) / HEIGHT) * 100;
  /** 点靠下时提示框向上展开，靠上时向下展开；左右同理，避免溢出卡片 */
  const tooltipTransform = `translate(${activeXPercent > 55 ? 'calc(-100% - 8px)' : '8px'}, ${
    activeYPercent >= 45 ? 'calc(-100% - 8px)' : '8px'
  })`;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      setActiveIndex(null);
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const stepDirection = event.key === 'ArrowRight' ? 1 : -1;
    setActiveIndex((previous) => {
      const base = previous === null ? (stepDirection > 0 ? -1 : count) : previous;
      return Math.min(count - 1, Math.max(0, base + stepDirection));
    });
  };

  /** Y 轴刻度：峰值 / 半峰 / 0，与 0%、50%、100% 三条网格线对齐 */
  const yTicks = [
    { ratio: 0, label: formatPointsValue(peak) },
    { ratio: 0.5, label: formatPointsValue(peak / 2) },
    { ratio: 1, label: '0' },
  ];

  /** X 轴日期锚点：点少时全标，点多时只标首 / 中 / 尾，避免标签挤在一起 */
  const xTickIndexes =
    count <= 4 ? points.map((_, index) => index) : [0, Math.floor((count - 1) / 2), count - 1];

  return (
    <div className={`flex w-full flex-col ${className}`}>
      <div className="flex min-h-0 flex-1 gap-2">
        <div className="relative w-11 shrink-0 text-[10px] leading-none tabular-nums text-ink-400">
          {yTicks.map((tick) => (
            <span
              key={tick.ratio}
              className={`absolute right-0 ${
                tick.ratio === 0 ? '' : tick.ratio === 1 ? '-translate-y-full' : '-translate-y-1/2'
              }`}
              style={{ top: `${tick.ratio * 100}%` }}
            >
              {tick.label}
            </span>
          ))}
        </div>

        <div className="relative min-h-[120px] min-w-0 flex-1">
          <div
            className="absolute inset-0 cursor-crosshair rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-brand-orange/30"
            tabIndex={0}
            role="group"
            aria-label="消耗趋势折线图，可悬停或按左右方向键查看每天的具体数值"
            onPointerMove={handlePointer}
            onPointerDown={handlePointer}
            onPointerLeave={() => setActiveIndex(null)}
            onBlur={() => setActiveIndex(null)}
            onKeyDown={handleKeyDown}
          >
            <svg
              viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
              preserveAspectRatio="none"
              className="h-full w-full"
              role="img"
              aria-label="消耗趋势折线图"
            >
              {[0, 0.25, 0.5, 0.75, 1].map((ratio) => (
                <line
                  key={ratio}
                  x1={0}
                  x2={WIDTH}
                  y1={HEIGHT * ratio}
                  y2={HEIGHT * ratio}
                  stroke="#EDEFF3"
                  strokeWidth="1"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {area && <path d={area} fill="rgba(37, 87, 214, 0.08)" />}
              <path d={line} fill="none" stroke="#2557D6" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
            </svg>

            {active !== null && (
              <>
                <span
                  className="pointer-events-none absolute inset-y-0 border-l border-dashed border-ink-300"
                  style={{ left: `${activeXPercent}%` }}
                  aria-hidden
                />
                <span
                  className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-[#2557D6]"
                  style={{ left: `${activeXPercent}%`, top: `${activeYPercent}%` }}
                  aria-hidden
                />
              </>
            )}
          </div>

          {activePoint && (
            <ChartTooltip
              className="min-w-[8rem] max-w-[12rem]"
              style={{ left: `${activeXPercent}%`, top: `${activeYPercent}%`, transform: tooltipTransform }}
            >
              <p className="flex items-baseline justify-between gap-2 text-[10px] text-ink-500 tabular-nums">
                <span className="font-medium text-ink-700">{activePoint.label}</span>
                <span>算力值</span>
              </p>
              <p className="mt-0.5 text-[13px] font-semibold leading-5 text-ink-900 tabular-nums">
                {formatPointsValue(activePoint.value)}
              </p>
              {(activePoint.requests !== undefined || activePoint.tokens !== undefined) && (
                <dl className="mt-1 space-y-0.5 border-t border-line/70 pt-1 text-[10px] text-ink-500 tabular-nums">
                  {activePoint.requests !== undefined && (
                    <div className="flex items-baseline justify-between gap-3">
                      <dt>调用次数</dt>
                      <dd className="font-medium text-ink-700">{activePoint.requests.toLocaleString('zh-CN')} 次</dd>
                    </div>
                  )}
                  {activePoint.tokens !== undefined && (
                    <div className="flex items-baseline justify-between gap-3">
                      <dt>Token</dt>
                      <dd className="font-medium text-ink-700">{formatTokens(activePoint.tokens)}</dd>
                    </div>
                  )}
                </dl>
              )}
            </ChartTooltip>
          )}
        </div>
      </div>

      {/* X 轴日期：左侧留出 Y 轴刻度宽度，与绘图区左边界对齐 */}
      <div className="mt-1 flex h-4 justify-between pl-[3.25rem] text-[10px] leading-4 text-ink-400">
        {xTickIndexes.map((index) => (
          <span key={points[index].label} title={points[index].label}>
            {shortDay(points[index].label)}
          </span>
        ))}
      </div>
    </div>
  );
}
