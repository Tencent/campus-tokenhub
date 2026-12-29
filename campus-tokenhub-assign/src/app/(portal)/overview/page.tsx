import Link from 'next/link';
import { Suspense } from 'react';
import { requireCurrentSession } from '@/lib/auth/current';
import { getUser, listUserModelGrants, type GatewayModelGrant } from '@/lib/gateway/users';
import { listKeys } from '@/lib/gateway/keys';
import { budgetPeriodLabel, formatDateTime } from '@/lib/gateway/format';
import { getUsageSummary, type UsageWindow } from '@/lib/gateway/usage-dashboard';
import { getTpmSeries } from '@/lib/gateway/tpm-series';
import type { GatewayUser } from '@/lib/gateway/types';
import { ACTIVITY_TIME_ZONE } from '@/lib/activities/rules';
import { formatPointsConsumed, formatPointsFromYuan } from '@/lib/portal/points';
import { readRateLimit } from '@/lib/portal/rate-limit';
import { KeyManager } from '@/components/keys/KeyManager';
import { ProvisionRetry } from '@/components/portal/ProvisionRetry';
import { SkeletonCard, SkeletonRegion } from '@/components/portal/Skeleton';
import { ActivityRewards } from '@/components/overview/ActivityRewards';
import { getActivityOverview } from '@/lib/activities/overview';

export const dynamic = 'force-dynamic';

/** 业务时区下的当前自然月（YYYY-MM），用来从 30 天序列里筛出「本月」 */
function monthPrefixInTimeZone(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ACTIVITY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
  }).format(new Date());
}

function IconInfo() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden className="shrink-0">
      <ellipse cx="7" cy="7" rx="5.25" ry="5.25" stroke="#86909C" strokeWidth="1.2" />
      <path d="M7 6.4v3.2" stroke="#86909C" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="7" cy="4.6" r="0.6" fill="#86909C" />
    </svg>
  );
}

function IconArrow({ className = '' }: { className?: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden className={className}>
      <path d="M2.5 6h6.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M6.25 3l3 3-3 3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function StatusBanner({ status }: { status: string }) {
  if (status === 'active') return null;
  return (
    <div className="rounded-card border border-[#F5C2BE] bg-[#FDECEA] px-4 py-3 text-sm leading-5 text-danger">
      账号已被停用（状态：{status}），请联系管理员。当前页面仅可查看，无法创建或使用密钥。
    </div>
  );
}

/**
 * 账户卡里的单个指标：标签 / 数值 / 辅助说明固定三行。
 *
 * 四列共用这个结构，是为了让四个数字落在同一条基线上——
 * 之前每列各写一套字号（32 / 24 / 20）和行高，视觉上像四个不同层级的碎片。
 * 数值统一 24px、行高 32；辅助行固定 16px 高，缺内容时也占位，保证栅格不被拉歪。
 */
function MetricCell({
  label,
  value,
  suffix,
  meta,
  metaTitle,
  title,
}: {
  label: string;
  value: string;
  /** 数值后的单位/总量，如「/ 10,000 算力值」 */
  suffix?: string | null;
  /** 数值下方的一行补充，如「今日峰值 33」 */
  meta?: string | null;
  /** 辅助行的完整文案：meta 会被截断到一行，悬停用它展示原文 */
  metaTitle?: string | null;
  title?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="truncate text-xs leading-5 text-ink-500" title={title ?? label}>
        {label}
      </span>
      <p className="mt-1 flex items-baseline gap-1.5">
        <span className="text-2xl font-semibold leading-8 tabular-nums text-ink-900">{value}</span>
        {suffix ? (
          <span className="min-w-0 truncate text-xs leading-5 text-ink-500" title={suffix}>
            {suffix}
          </span>
        ) : null}
      </p>
      {/* 辅助行靠 truncate 收在一行内，鼠标悬停用原生 title 展示完整文案（含被截断的模型列表与清零时间） */}
      <span
        className="mt-0.5 h-4 truncate text-[11px] leading-4 tabular-nums text-ink-500"
        title={metaTitle ?? (meta && meta.length > 0 ? meta : undefined)}
      >
        {meta ?? ''}
      </span>
    </div>
  );
}

/**
 * 算力账户卡：周期额度（含进度） + 永久额度 + 每分钟限流（RPM / TPM，实测峰值 + 上限） + 扣减顺序说明
 */
function AccountCard({
  user,
  failed,
  peakRpm,
  peakTpm,
  grants,
}: {
  user: GatewayUser | null;
  failed: boolean;
  /** 今日每分钟请求峰值；读不到时为 null */
  peakRpm: number | null;
  /** 今日每分钟 token 吞吐峰值；读不到时为 null */
  peakTpm: number | null;
  /** 当日按模型赠送池；null = 读取失败（隐藏区块） */
  grants: GatewayModelGrant[] | null;
}) {
  if (failed || !user) {
    return (
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-card border border-line bg-white p-6">
        <div>
          <h2 className="text-base font-semibold leading-6 text-ink-900">账户未开通</h2>
          <p className="mt-1 text-xs leading-5 text-ink-500">暂时读不到账户信息，可以稍后刷新，或重新尝试开通。</p>
        </div>
      </section>
    );
  }

  const spent = user.budget_spent ?? 0;
  const max = user.budget_max ?? null;
  const remain = max === null ? null : Math.max(0, max - spent);
  const usedPercent = max && max > 0 ? Math.min(100, Math.round((spent / max) * 100)) : 0;
  const remainPercent = max && max > 0 ? Math.max(0, 100 - usedPercent) : null;
  const exhausted = max !== null && spent >= max;
  const nearly = !exhausted && usedPercent >= 90;
  const bar = exhausted ? 'bg-danger' : nearly ? 'bg-brand-yellow' : 'bg-brand-orange';
  /**
   * 钱包余额按 0 兜底展示，不把负数摆给用户。
   *
   * 网关侧 `wallet_balance = wallet_granted - wallet_spent` 是派生值，历史超支或管理端
   * 直接改 `wallet_granted` 都可能让它为负；扣费侧已按余额钳制，这里只兜存量数据，
   * 差额改用「已超额」文案说明。
   */
  const walletRaw = user.wallet_balance ?? (user.wallet_granted ?? 0) - (user.wallet_spent ?? 0);
  const wallet = Math.max(0, walletRaw);
  const walletOverage = walletRaw < 0 ? -walletRaw : 0;
  const grantItems = grants ?? [];
  const sumGrantRemaining = (items: GatewayModelGrant[]): number =>
    items.reduce((sum, grant) => sum + Math.max(0, (grant.granted ?? 0) - (grant.spent ?? 0)), 0);
  /**
   * 赠送池分两种口径，不能混在一起加：
   * - `daily` 当天有效、次日 00:00 清零 → 「今日赠送额度」；
   * - `permanent` 不过期（只限定可用模型）→ 属于永久额度，和共享钱包一起展示。
   */
  const dailyGrants = grantItems.filter((grant) => grant.kind !== 'permanent');
  const permanentGrants = grantItems.filter((grant) => grant.kind === 'permanent');
  const dailyGrantRemaining = sumGrantRemaining(dailyGrants);
  const permanentGrantRemaining = sumGrantRemaining(permanentGrants);
  const dailyGrantModels = [...new Set(dailyGrants.flatMap((grant) => grant.modelIds ?? []))];
  const permanentGrantModels = [...new Set(permanentGrants.flatMap((grant) => grant.modelIds ?? []))];
  const dailyGrantExpiresAt = dailyGrants
    .map((grant) => grant.expiresAt)
    .filter((value): value is string => typeof value === 'string')
    .sort()[0];
  /** 永久额度 = 共享钱包 + 不过期的按模型赠送 */
  const permanentWallet = wallet + permanentGrantRemaining;
  const rateLimit = readRateLimit(user.rate_limit);
  /** 峰值与上限并列展示：上限来自用户级 `rate_limit`，峰值来自今日请求日志 */
  const rateMetrics = [
    {
      key: 'rpm',
      label: 'RPM',
      hint: '每分钟请求数',
      peak: peakRpm,
      limit: rateLimit.rpm,
    },
    {
      key: 'tpm',
      label: 'TPM',
      hint: '每分钟 token 数',
      peak: peakTpm,
      limit: rateLimit.tpm,
    },
  ];

  return (
    <section className="flex flex-col gap-4 rounded-card border border-line bg-white p-6">
      {/* 四个指标同栅格、同三行（标签 / 数值 / 辅助）：数值统一 24px，跨列基线一致 */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-6 lg:grid-cols-4 lg:gap-x-8">
        <MetricCell
          label={`周期额度（${budgetPeriodLabel(user.budget_period)}）`}
          value={remain === null ? '不限' : formatPointsFromYuan(remain)}
          suffix={max === null ? null : `/ ${formatPointsFromYuan(max)} 算力值`}
          meta={`下次重置 ${formatDateTime(user.budget_reset_at)}`}
        />
        <MetricCell
          label="永久额度（加油包）"
          title={
            walletOverage > 0
              ? `永久额度（加油包 · 不限使用时间）：历史超额 ${formatPointsFromYuan(walletOverage)} 算力值，余额按 0 展示`
              : permanentGrantRemaining > 0
                ? `永久额度（加油包 · 不限使用时间）：其中 ${formatPointsFromYuan(permanentGrantRemaining)} 算力值来自活动赠送${permanentGrantModels.length > 0 ? `，仅限 ${permanentGrantModels.join('、')}` : ''}`
                : '永久额度（加油包 · 不限使用时间）'
          }
          value={formatPointsFromYuan(permanentWallet)}
          suffix="算力值"
          meta={
            walletOverage > 0
              ? `已超额 ${formatPointsFromYuan(walletOverage)} 算力值`
              : permanentGrantRemaining > 0 && permanentGrantModels.length > 0
                ? `不限使用时间 · 赠额仅限 ${permanentGrantModels.slice(0, 2).join('、')}${permanentGrantModels.length > 2 ? ` 等 ${permanentGrantModels.length} 个模型` : ''}`
                : '不限使用时间'
          }
          metaTitle={
            walletOverage > 0
              ? `历史超额 ${formatPointsFromYuan(walletOverage)} 算力值，余额按 0 展示`
              : permanentGrantRemaining > 0 && permanentGrantModels.length > 0
                ? `不限使用时间 · 赠额仅限 ${permanentGrantModels.join('、')}`
                : null
          }
        />
        {dailyGrantRemaining > 0 && (
          <MetricCell
            label="今日赠送额度"
            title="运营活动领取的按模型额度，当天有效，次日 00:00 清零"
            value={formatPointsFromYuan(dailyGrantRemaining)}
            suffix="算力值"
            meta={
              dailyGrantModels.length > 0
                ? `可用于 ${dailyGrantModels.slice(0, 2).join('、')}${dailyGrantModels.length > 2 ? ` 等 ${dailyGrantModels.length} 个模型` : ''} · ${formatDateTime(dailyGrantExpiresAt ?? null)} 清零`
                : '今日有效'
            }
            metaTitle={
              dailyGrantModels.length > 0
                ? `可用于 ${dailyGrantModels.join('、')} · ${formatDateTime(dailyGrantExpiresAt ?? null)} 清零`
                : null
            }
          />
        )}
        {rateMetrics.map((metric) => (
          <MetricCell
            key={metric.key}
            label={`${metric.label} 上限`}
            title={metric.hint}
            value={metric.limit === null ? '不限' : metric.limit.toLocaleString('zh-CN')}
            meta={`今日峰值 ${metric.peak === null ? '—' : metric.peak.toLocaleString('zh-CN')}`}
          />
        ))}
      </div>

      <div className="flex flex-col gap-2">
        <div className="h-2 w-full overflow-hidden rounded-[4px] bg-[#EDEFF3]">
          <div className={`h-full rounded-[4px] transition-all ${bar}`} style={{ width: `${usedPercent}%` }} />
        </div>
        <div className="flex items-center justify-between gap-3 text-xs leading-5 text-ink-500">
          <span>{remainPercent === null ? '额度不限' : `周期额度余量 ${remainPercent}%`}</span>
          <span>已用 {formatPointsConsumed(spent)} 算力值</span>
        </div>
      </div>

      <div className="h-px w-full bg-[#EDEFF3]" />

      <p className="flex items-center gap-1.5 text-xs leading-5 text-ink-500">
        <IconInfo />
        {dailyGrantRemaining > 0
          ? '算力值扣减顺序：先扣今日赠送额度，再扣周期额度，最后扣永久额度'
          : exhausted
            ? '周期额度已用尽，后续调用将开始扣减永久额度'
            : '算力值扣减顺序：先扣周期额度，再扣永久额度'}
      </p>
    </section>
  );
}

/** 迷你趋势线：面积 + 折线，只表达形状，不带坐标轴 */
function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return <div className="h-14 w-full" />;

  const width = 320;
  const height = 56;
  /**
   * 峰值取序列自身的最大值，不能再留「至少 1」的下限：
   * 喂进来的是金额（元），单日消耗普遍远小于 1 元（100 算力值才 1 元），
   * 一旦被 1 兜底，所有点都落在基线上方 1%~3%，画出来就是一条直线。
   */
  const peak = Math.max(...values);
  if (!(peak > 0)) return <div className="h-14 w-full" />;
  const step = width / (values.length - 1);
  const coords = values.map((value, index) => {
    const x = index * step;
    const y = height - 4 - (value / peak) * (height - 10);
    return [x, y] as const;
  });
  const line = coords.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${width},${height} L0,${height} Z`;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="h-14 w-full" aria-hidden>
      <path d={area} fill="rgba(37, 87, 214, 0.08)" />
      <path d={line} fill="none" stroke="#2557D6" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** 用量速览：今日 / 本月消耗 + 本月调用 + 迷你趋势线 */
function UsageOverviewCard({ usage }: { usage: UsageWindow | null }) {
  const series = usage?.series ?? [];
  const monthPrefix = monthPrefixInTimeZone();
  const monthSeries = series.filter((item) => item.day.startsWith(monthPrefix));
  const todayCost = series.length > 0 ? series[series.length - 1].cost : null;
  const monthCost = monthSeries.reduce((sum, item) => sum + item.cost, 0);
  const monthRequests = monthSeries.reduce((sum, item) => sum + item.requests, 0);
  const hasData = monthSeries.length > 0 && !usage?.degraded;
  /** 全月零消耗时不画趋势线：一条贴底的折线会被误读成分隔线 */
  const hasTrend = hasData && monthSeries.some((item) => item.cost > 0);

  const metrics = [
    { label: '今日消耗（算力值）', value: todayCost === null ? '—' : formatPointsConsumed(todayCost) },
    { label: '本月消耗（算力值）', value: hasData ? formatPointsConsumed(monthCost) : '—' },
    { label: '本月调用次数（次）', value: hasData ? monthRequests.toLocaleString('zh-CN') : '—' },
  ];

  return (
    <section className="flex flex-col gap-3.5 rounded-card border border-line bg-white p-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold leading-6 text-ink-900">用量速览</h2>
        <Link
          href="/dashboard"
          className="flex items-center gap-1 text-xs font-medium leading-4 text-brand-orange transition hover:text-brand-orange-dark"
        >
          查看更多
          <IconArrow />
        </Link>
      </div>

      <div className="flex flex-wrap items-end gap-x-9 gap-y-4">
        {metrics.map((metric) => (
          <div key={metric.label} className="flex flex-col gap-1">
            <span className="text-xs leading-5 text-ink-500">{metric.label}</span>
            <span className="text-xl font-semibold leading-7 tabular-nums text-ink-900">{metric.value}</span>
          </div>
        ))}
        {hasTrend && (
          <div className="min-w-[160px] flex-1">
            <p className="mb-1 text-right text-[11px] leading-4 text-ink-500">近 30 天消耗趋势（算力值）</p>
            <Sparkline values={monthSeries.map((item) => item.cost)} />
          </div>
        )}
      </div>

      {usage?.degraded && (
        <p className="text-[11px] leading-4 text-ink-500">用量统计暂时读不到，上面的数字仅供参考。</p>
      )}
    </section>
  );
}

/** 无活动时的引导卡（设计稿 P1-B）：把注意力从「领额度」切到「建 Key」 */
function GettingStartedCard({ hasKey }: { hasKey: boolean }) {
  return (
    <section className="flex flex-wrap items-center justify-between gap-6 rounded-card border border-line bg-white p-6">
      <div className="flex min-w-0 flex-col gap-1.5">
        <h2 className="text-base font-semibold leading-6 text-ink-900">开始使用</h2>
        <p className="text-[13px] leading-5 text-ink-700">
          学校已按学期为你的账号分配算力额度。创建一个 API Key，即可接入常用的 AI 工具。
        </p>
      </div>

      <a
        href="#my-api-key"
        className="flex h-10 shrink-0 items-center gap-1.5 rounded-control bg-brand-orange px-4 text-[13px] font-medium text-white transition hover:bg-brand-orange-dark"
      >
        {hasKey ? null : (
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
            <path d="M6 2.5v7M2.5 6h7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        )}
        {hasKey ? '查看密钥' : '创建 API Key'}
      </a>
    </section>
  );
}

/** 数据区：只负责取数，外壳已经先渲染出去了 */
async function OverviewData({ userId }: { userId: string }) {
  const [userResult, keysResult, activityResult, usageResult, tpmResult, grantsResult] =
    await Promise.allSettled([
    getUser(userId),
    listKeys(userId),
    getActivityOverview(userId),
    getUsageSummary(userId, 30),
    // 今日的每分钟请求 / Token 峰值：与看板折线图同源，用于账号卡的 RPM / TPM
    getTpmSeries(userId, '24h'),
    // 当日按模型赠送池（运营活动领取）：非 PG 部署返回空数组
    listUserModelGrants(userId),
  ]);

  const user = userResult.status === 'fulfilled' ? userResult.value : null;
  // 赠送池读取失败只是隐藏区块，不影响主额度与后续调用
  const grants = grantsResult.status === 'fulfilled' ? grantsResult.value : null;
  const keys = keysResult.status === 'fulfilled' ? keysResult.value : [];
  const activities = activityResult.status === 'fulfilled' ? activityResult.value : null;
  const usage = usageResult.status === 'fulfilled' ? usageResult.value : null;
  const tpm = tpmResult.status === 'fulfilled' ? tpmResult.value : null;
  const peakRpm = tpm?.stats.peak_rpm ?? null;
  const peakTpm = tpm?.stats.peak_tpm ?? null;
  const activeKey = keys.find((key) => key.status === 'active') ?? null;

  return (
    <>
      {user && <StatusBanner status={user.status} />}

      <div className="space-y-4">
        <AccountCard
          user={user}
          failed={userResult.status === 'rejected'}
          peakRpm={peakRpm}
          peakTpm={peakTpm}
          grants={grants}
        />
        <UsageOverviewCard usage={usage} />
        {activities && activities.activities.length > 0 ? (
          <ActivityRewards overview={activities} />
        ) : (
          <GettingStartedCard hasKey={Boolean(activeKey)} />
        )}
        {/* 密钥放页面最下面：额度、用量、活动先铺开，取用凭证作为最后一屏的操作 */}
        <KeyManager
          initialKeys={keys}
          ready
          loadFailed={keysResult.status === 'rejected'}
          accountStatus={user?.status ?? null}
        />
      </div>
    </>
  );
}

export default async function OverviewPage() {
  const session = await requireCurrentSession();

  if (!session.octafuse_user_id) {
    return (
      <div className="mx-auto max-w-2xl">
        <section className="rounded-card border border-brand-yellow/40 bg-brand-yellow-soft p-6">
          <h2 className="text-base font-semibold text-ink-900">账号正在开通中</h2>
          <p className="mt-2 text-sm leading-relaxed text-ink-700">
            你的身份已验证，但账号还没有开通（可能是服务暂时不可用）。
            点击下面的按钮重试，开通后会自动刷新本页。
          </p>
          <ProvisionRetry />
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <Suspense
        fallback={
          <SkeletonRegion className="space-y-4">
            <SkeletonCard rows={2} />
            <SkeletonCard rows={2} />
            <SkeletonCard rows={3} />
          </SkeletonRegion>
        }
      >
        <OverviewData userId={session.octafuse_user_id} />
      </Suspense>
    </div>
  );
}
