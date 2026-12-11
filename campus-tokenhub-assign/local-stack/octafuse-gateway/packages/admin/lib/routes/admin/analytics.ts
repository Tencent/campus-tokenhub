/**
 * 管理路由：`/admin/analytics/*` — 按模型、用户、供应商/模型维度的用量与可靠性统计。
 */
import { Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import {
	getKeyAnalyticsService,
	getModelAnalyticsService,
	getProviderAnalyticsService,
	getReliabilityAnalyticsService,
	getUserAnalyticsService,
} from '@/lib/services/admin/dashboard-service';
import { handleAdminRouteError } from './error-response';
import { normalizeApiTimeFields } from '@octafuse/core/lib/time-format';
export const adminAnalyticsRoutes = new Hono<AdminEnv>();

adminAnalyticsRoutes.use('*', requireAdminPrincipal);

/** 查询参数：start_date、end_date、tag（模型标签筛选）、provider_id（供应商筛选）、user_email（用户邮箱精确匹配）、user_id、api_key_id。 */
adminAnalyticsRoutes.get('/models', async (c) => {
	try {
		const repos = c.get('repositories');
		const result = await getModelAnalyticsService(repos, {
			start_date: c.req.query('start_date') ?? undefined,
			end_date: c.req.query('end_date') ?? undefined,
			tag: c.req.query('tag') ?? undefined,
			provider_id: c.req.query('provider_id') ?? undefined,
			user_email: c.req.query('user_email') ?? undefined,
			user_id: c.req.query('user_id') ?? undefined,
			api_key_id: c.req.query('api_key_id') ?? undefined,
		});
		return c.json(normalizeApiTimeFields({ success: true, data: result.data, tags: result.tags }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get model analytics');
	}
});

/** 查询参数：start_date、end_date、tag（模型标签筛选）、model_id、route_group。 */
adminAnalyticsRoutes.get('/providers', async (c) => {
	try {
		const repos = c.get('repositories');
		const result = await getProviderAnalyticsService(repos, {
			start_date: c.req.query('start_date') ?? undefined,
			end_date: c.req.query('end_date') ?? undefined,
			tag: c.req.query('tag') ?? undefined,
			model_id: c.req.query('model_id') ?? undefined,
			route_group: c.req.query('route_group') ?? undefined,
		});
		return c.json(normalizeApiTimeFields({ success: true, data: result.data, tags: result.tags }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get provider analytics');
	}
});

/** 查询参数：start_date、end_date、email（模糊）。 */
adminAnalyticsRoutes.get('/users', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await getUserAnalyticsService(repos, {
			start_date: c.req.query('start_date') ?? undefined,
			end_date: c.req.query('end_date') ?? undefined,
			// 统一关键字：姓名 OR 邮箱；`email` 保留为同义别名
			email: c.req.query('q') ?? c.req.query('email') ?? undefined,
			department_id: c.req.query('department_id') ?? undefined,
		});
		return c.json(normalizeApiTimeFields({ success: true, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get user analytics');
	}
});

/** 查询参数：start_date、end_date、user_id（必填，UUID 或 ext: 路由）。 */
adminAnalyticsRoutes.get('/keys', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await getKeyAnalyticsService(repos, {
			start_date: c.req.query('start_date') ?? undefined,
			end_date: c.req.query('end_date') ?? undefined,
			user_id: c.req.query('user_id') ?? undefined,
		});
		return c.json(normalizeApiTimeFields({ success: true, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get key analytics');
	}
});

/** 查询参数：start_date、end_date。 */
adminAnalyticsRoutes.get('/reliability', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await getReliabilityAnalyticsService(repos, {
			start_date: c.req.query('start_date') ?? undefined,
			end_date: c.req.query('end_date') ?? undefined,
		});
		return c.json(normalizeApiTimeFields({ success: true, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get reliability analytics');
	}
});

// ---------------------------------------------------------------- 部门用量

adminAnalyticsRoutes.get('/departments', async (c) => {
	try {
		const repos = c.get('repositories');
		const { getBusinessTimezone, businessDateKeyOf, addDaysToBusinessDateKey } = await import(
			'@octafuse/core/lib/business-timezone'
		);
		const tz = await getBusinessTimezone(repos);
		const today = businessDateKeyOf(new Date(), tz);
		const startDay = c.req.query('start_date') ?? addDaysToBusinessDateKey(today, -6);
		const endDay = c.req.query('end_date') ?? today;
		if (!/^\d{4}-\d{2}-\d{2}$/.test(startDay) || !/^\d{4}-\d{2}-\d{2}$/.test(endDay)) {
			return c.json({ success: false as const, message: 'start_date / end_date must be YYYY-MM-DD' }, 400);
		}
		const { getDepartmentAnalytics } = await import(
			'@/lib/services/admin/department-analytics-service'
		);
		const data = await getDepartmentAnalytics(repos, {
			startDay,
			endDay,
			departmentId: c.req.query('department_id') ?? null,
		});
		return c.json(normalizeApiTimeFields({ success: true as const, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get department analytics');
	}
});

adminAnalyticsRoutes.post('/departments/refresh', async (c) => {
	try {
		const { refreshDepartmentUsageToday } = await import(
			'@/lib/services/admin/department-usage-worker'
		);
		const data = await refreshDepartmentUsageToday(
			c.get('repositories'),
			c.get('principal').id
		);
		return c.json({ success: true as const, ...data }, 202);
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to refresh department usage');
	}
});

adminAnalyticsRoutes.get('/departments/refresh', async (c) => {
	try {
		const { getDepartmentUsageRefreshStatus } = await import(
			'@/lib/services/admin/department-usage-worker'
		);
		const data = await getDepartmentUsageRefreshStatus(
			c.get('repositories'),
			c.req.query('day') ?? undefined
		);
		return c.json({ success: true as const, data });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get refresh status');
	}
});

adminAnalyticsRoutes.post('/departments/rebuild', async (c) => {
	let body: { start_date?: string; end_date?: string };
	try {
		body = (await c.req.json()) as { start_date?: string; end_date?: string };
	} catch {
		return c.json({ success: false as const, message: 'Invalid JSON body' }, 400);
	}
	if (!body.start_date || !body.end_date) {
		return c.json({ success: false as const, message: 'start_date and end_date are required' }, 400);
	}
	try {
		const { rebuildDepartmentUsageRange } = await import(
			'@/lib/services/admin/department-usage-worker'
		);
		const data = await rebuildDepartmentUsageRange(c.get('repositories'), {
			startDay: body.start_date,
			endDay: body.end_date,
			requestedBy: c.get('principal').id,
		});
		return c.json({ success: true as const, ...data }, 202);
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to rebuild department usage');
	}
});

adminAnalyticsRoutes.get('/departments/rebuild', async (c) => {
	const start = c.req.query('start_date');
	const end = c.req.query('end_date');
	if (!start || !end) {
		return c.json({ success: false as const, message: 'start_date and end_date are required' }, 400);
	}
	try {
		const { getDepartmentUsageRefreshStatus } = await import(
			'@/lib/services/admin/department-usage-worker'
		);
		const { addDaysToBusinessDateKey } = await import('@octafuse/core/lib/business-timezone');
		const days: string[] = [];
		for (let cursor = start; cursor <= end; ) {
			days.push(cursor);
			cursor = addDaysToBusinessDateKey(cursor, 1);
			if (days.length > 31) break;
		}
		const data = await Promise.all(
			days.map(async (day) => ({
				day,
				run: await getDepartmentUsageRefreshStatus(c.get('repositories'), day),
			}))
		);
		return c.json({ success: true as const, data });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get rebuild status');
	}
});
