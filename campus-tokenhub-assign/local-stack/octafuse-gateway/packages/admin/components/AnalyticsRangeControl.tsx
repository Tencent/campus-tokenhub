'use client';
import { useTranslations } from 'next-intl';
import { DashboardRangeControl } from './dashboard/DashboardRangeControl';
import { useBusinessTimezone } from './BusinessTimezoneProvider';
import {
	formatGatewayRangeSummary,
	type GatewayRangeGranularity,
	type GatewayTimeRangeValue,
} from '@/lib/analytics-range';
export function AnalyticsRangeControl({
	value,
	onChange,
	granularity = 'minute',
}: {
	value: GatewayTimeRangeValue;
	onChange: (next: GatewayTimeRangeValue) => void;
	/** `day` 只允许选到日期（按天汇总的页面用），默认精确到分钟。 */
	granularity?: GatewayRangeGranularity;
}) {
	const t = useTranslations('timeRange');
	const timeZone = useBusinessTimezone();
	const label = formatGatewayRangeSummary(
		value,
		(preset) =>
			t(`${['today', 'this_week', 'this_month'].includes(preset) ? 'calendar' : 'presets'}.${preset}`),
		t('custom'),
		timeZone,
		granularity
	);
	return (
		<DashboardRangeControl
			value={value}
			label={label}
			timeZone={timeZone}
			onChange={onChange}
			granularity={granularity}
		/>
	);
}
