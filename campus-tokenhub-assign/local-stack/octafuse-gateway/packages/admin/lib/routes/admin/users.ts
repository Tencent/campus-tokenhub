/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-24.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 管理路由：`/admin/users` — 用户 CRUD、子资源 keys / logs / audit-logs / display-discounts / models。
 */
import { Hono } from 'hono';
import { parseUserListSortQuery } from '@octafuse/core/db/users-list-sort';
import type { AdminEnv } from '@/lib/admin-env';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import {
	createAdminUser,
	createAdminUserKey,
	creditAdminUserWallet,
	deleteAdminUser,
	deleteAdminUserKey,
	getAdminUserAuditLogs,
	getAdminUserByRouteId,
	getAdminUserLogs,
	listAdminUserKeys,
	listAdminUsers,
	patchAdminUserKey,
	updateAdminUser,
	previewAdminBudgetTransition,
	applyAdminBudgetTransition,
} from '@/lib/services/admin/users-service';
import { issueOAuthAccessToken, listUserOAuthAccessTokens } from '@/lib/services/admin/oauth-access-tokens-service';
import {
	ModelGrantValidationError,
	createAdminModelDailyGrant,
	listAdminModelDailyGrants,
} from '@/lib/services/admin/model-grants-service';
import { ModelGrantUnsupportedError } from '@octafuse/core';
import { revokeUserOAuthGrants } from '@/lib/services/admin/oauth-server-service';
import {
	getAdminUserDisplayDiscounts,
	parseDisplayDiscountRouteGroupsQuery,
} from '@/lib/services/admin/user-display-discounts';
import { getAdminUserModelsPreview } from '@/lib/services/admin/user-models-preview';
import type { AdminUserCreateInput, AdminUserUpdateInput, AdminBudgetTransitionInput } from '@/lib/services/admin/types';
import type { AdminUserKeyPatchInput } from '@/lib/services/admin/users-service';
import { handleAdminRouteError, jsonErr } from './error-response';
import { registerLocalCredentialRoutes } from './local-credentials';
import { recordLocalAudit } from '@/lib/services/admin/local-audit';
import {
	assignUserDepartment,
	departmentSql,
	getUserDepartment,
	listDepartmentRows,
} from '@/lib/departments/store';
import {
	createLocalUser,
	importLocalUsers,
	type LocalUserImportRow,
} from '@/lib/services/admin/local-users-service';
import { normalizeApiTimeFields } from '@octafuse/core/lib/time-format';

export const adminUsersRoutes = new Hono<AdminEnv>();

adminUsersRoutes.use('*', requireAdminPrincipal);

registerLocalCredentialRoutes(adminUsersRoutes);

adminUsersRoutes.get('/', async (c) => {
	try {
		const sortParsed = parseUserListSortQuery(c.req.query('sort'), c.req.query('order'));
		if (!sortParsed.ok) {
			return jsonErr(c, 400, sortParsed.message);
		}
		const repos = c.get('repositories');
		const result = await listAdminUsers(repos, {
			page: parseInt(c.req.query('page') ?? '1', 10),
			page_size: parseInt(c.req.query('page_size') ?? '20', 10),
			// 统一关键字：姓名 OR 邮箱。`email` / `name` 保留为同义别名，老调用方不受影响。
			q: c.req.query('q') ?? c.req.query('name') ?? c.req.query('email') ?? undefined,
			email: c.req.query('email') ?? undefined,
			external_system: c.req.query('external_system') ?? undefined,
			external_user_id: c.req.query('external_user_id') ?? undefined,
			max_budget: c.req.query('max_budget') ?? undefined,
			status: c.req.query('status') ?? undefined,
			department_id: c.req.query('department_id') ?? undefined,
			include_descendants: c.req.query('include_descendants') !== '0',
			sort: sortParsed.value.sort,
			order: sortParsed.value.order,
		});
		return c.json(normalizeApiTimeFields({ success: true as const, ...result }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list users');
	}
});

adminUsersRoutes.post('/', async (c) => {
	let body: AdminUserCreateInput;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const repos = c.get('repositories');
		const local = body as AdminUserCreateInput & {
			username?: string;
			initial_password?: string;
			department_path?: string;
			department_match_only?: boolean;
		};
		if (typeof local.username === 'string' && local.username.trim()) {
			const result = await createLocalUser(
				repos,
				{
					username: local.username,
					name: local.name,
					email: local.email,
					department_path: local.department_path,
					initial_password: local.initial_password,
				},
				c.get('principal').id,
				local.department_match_only === true
			);
			return c.json({ success: true as const, data: result.user, ...result });
		}
		const data = await createAdminUser(repos, body, c.get('principal').id);
		return c.json(
			normalizeApiTimeFields({
				success: true as const,
				message: 'User created or returned (idempotent by external pair)',
				data,
			})
		);
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to create user');
	}
});

adminUsersRoutes.post('/import', async (c) => {
	let body: { rows?: LocalUserImportRow[] };
	try {
		body = (await c.req.json()) as { rows?: LocalUserImportRow[] };
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const results = await importLocalUsers(
			c.get('repositories'),
			body.rows ?? [],
			c.get('principal').id
		);
		return c.json({ success: true as const, results });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to import users');
	}
});

adminUsersRoutes.get('/:id/department', async (c) => {
	try {
		const sql = departmentSql(c.get('repositories'));
		const current = await getUserDepartment(sql, c.req.param('id'));
		const rows = await listDepartmentRows(sql);
		const node = current ? rows.find((row) => row.id === current.departmentId) : null;
		return c.json({
			success: true as const,
			data: current
				? { departmentId: current.departmentId, source: current.source, path: node?.path ?? '' }
				: null,
		});
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get user department');
	}
});

adminUsersRoutes.put('/:id/department', async (c) => {
	let body: { department_id?: string };
	try {
		body = (await c.req.json()) as { department_id?: string };
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	if (!body.department_id) return jsonErr(c, 400, 'department_id is required');
	try {
		await assignUserDepartment(departmentSql(c.get('repositories')), {
			userId: c.req.param('id'),
			departmentId: body.department_id,
			source: 'admin',
		});
		await recordLocalAudit(c.get('repositories'), {
			userId: c.req.param('id'),
			event: 'department_changed',
			actorId: c.get('principal').id,
			source: 'admin_users',
			payload: { departmentId: body.department_id },
		});
		return c.json({ success: true as const });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to update user department');
	}
});

adminUsersRoutes.get('/:id/logs', async (c) => {
	try {
		const repos = c.get('repositories');
		const result = await getAdminUserLogs(repos, c.req.param('id'), {
			page: Math.max(1, parseInt(c.req.query('page') ?? '1', 10)),
			page_size: Math.min(100, Math.max(1, parseInt(c.req.query('page_size') ?? '20', 10))),
			status: c.req.query('status') ?? undefined,
			api_key_id: c.req.query('api_key_id') ?? undefined,
			model_id: c.req.query('model_id') ?? undefined,
			start: c.req.query('start') ?? undefined,
			end: c.req.query('end') ?? undefined,
		});
		return c.json(
			normalizeApiTimeFields({
				success: true as const,
				data: result.logs,
				total: result.total,
				page: result.page,
				page_size: result.page_size,
			})
		);
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get user logs');
	}
});

adminUsersRoutes.get('/:id/audit-logs', async (c) => {
	try {
		const repos = c.get('repositories');
		const page = Math.max(1, parseInt(c.req.query('page') ?? '1', 10));
		const page_size = Math.min(100, Math.max(1, parseInt(c.req.query('page_size') ?? '20', 10)));
		const result = await getAdminUserAuditLogs(repos, c.req.param('id'), {
			page,
			page_size,
			event_type: c.req.query('event_type') ?? undefined,
		});
		return c.json(
			normalizeApiTimeFields({
				success: true as const,
				data: result.logs,
				total: result.total,
				page,
				page_size,
			})
		);
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get user audit logs');
	}
});

adminUsersRoutes.get('/:id/models', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await getAdminUserModelsPreview(repos, c.req.param('id'), {
			routeGroupsRaw: c.req.query('route_groups'),
			kindRaw: c.req.query('kind'),
			modelRaw: c.req.query('model'),
		});
		return c.json({ success: true as const, data });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to preview user models');
	}
});

adminUsersRoutes.get('/:id/display-discounts', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await getAdminUserDisplayDiscounts(repos, c.req.param('id'), {
			routeGroups: parseDisplayDiscountRouteGroupsQuery(c.req.query('route_groups')),
		});
		return c.json({ success: true as const, data });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get user display discounts');
	}
});

adminUsersRoutes.get('/:id/keys', async (c) => {
	try {
		const repos = c.get('repositories');
		const keys = await listAdminUserKeys(repos, c.req.param('id'));
		return c.json(normalizeApiTimeFields({ success: true as const, data: keys }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list user keys');
	}
});

adminUsersRoutes.post('/:id/keys', async (c) => {
	let body: { name?: string | null; metadata?: unknown; reason?: string };
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const repos = c.get('repositories');
		const result = await createAdminUserKey(repos, c.req.param('id'), body, c.get('principal').id);
		return c.json(
			normalizeApiTimeFields({
				success: true as const,
				message: 'Key created successfully',
				data: result,
			})
		);
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to create user key');
	}
});

adminUsersRoutes.get('/:id/oauth-access-tokens', async (c) => {
	try {
		const data = await listUserOAuthAccessTokens(c.get('repositories'), c.req.param('id'));
		return c.json(normalizeApiTimeFields({ success: true as const, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list user access tokens');
	}
});

adminUsersRoutes.post('/:id/oauth-access-tokens/revoke', async (c) => {
	try {
		const data = await revokeUserOAuthGrants(c.get('repositories'), c.req.param('id'));
		return c.json({ success: true as const, data });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to revoke user access tokens');
	}
});

adminUsersRoutes.post('/:id/oauth-access-tokens', async (c) => {
	let body: Record<string, unknown>;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const data = await issueOAuthAccessToken(c.get('repositories'), c.req.param('id'), body ?? {});
		return c.json(normalizeApiTimeFields({ success: true as const, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to issue access token');
	}
});

adminUsersRoutes.patch('/:id/keys/:keyId', async (c) => {
	let body: AdminUserKeyPatchInput;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const repos = c.get('repositories');
		const data = await patchAdminUserKey(repos, c.req.param('id'), c.req.param('keyId'), body, c.get('principal').id);
		return c.json(normalizeApiTimeFields({ success: true as const, message: 'Key updated', data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to update user key');
	}
});

adminUsersRoutes.delete('/:id/keys/:keyId', async (c) => {
	try {
		const repos = c.get('repositories');
		await deleteAdminUserKey(repos, c.req.param('id'), c.req.param('keyId'), c.get('principal').id);
		return c.json({ success: true as const, message: 'Key deleted successfully' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to delete user key');
	}
});

adminUsersRoutes.post('/:id/budget/transition/preview', async (c) => {
	let body: AdminBudgetTransitionInput;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const repos = c.get('repositories');
		const data = await previewAdminBudgetTransition(repos, c.req.param('id'), body);
		return c.json(normalizeApiTimeFields({ success: true as const, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to preview budget transition');
	}
});

adminUsersRoutes.post('/:id/budget/transition', async (c) => {
	let body: AdminBudgetTransitionInput;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const repos = c.get('repositories');
		const data = await applyAdminBudgetTransition(repos, c.req.param('id'), body, c.get('principal').id);
		return c.json(
			normalizeApiTimeFields({
				success: true as const,
				message: 'Budget transition applied',
				data,
			})
		);
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to apply budget transition');
	}
});

adminUsersRoutes.post('/:id/wallet/credit', async (c) => {
	let body: { amount?: unknown; kind?: unknown; external_ref?: unknown; reason?: unknown };
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const repos = c.get('repositories');
		const data = await creditAdminUserWallet(repos, c.req.param('id'), body, c.get('principal').id);
		return c.json(
			normalizeApiTimeFields({
				success: true as const,
				status: data.status,
				message: data.status === 'applied' ? 'Wallet credit applied' : 'Wallet credit already applied',
				data,
			})
		);
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to credit wallet');
	}
});

adminUsersRoutes.post('/:id/model-grants', async (c) => {
	let body: Record<string, unknown>;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const data = await createAdminModelDailyGrant(c.get('repositories'), c.req.param('id'), body);
		return c.json(
			normalizeApiTimeFields({
				success: true as const,
				status: data.status,
				message: data.status === 'applied' ? 'Model grant applied' : 'Model grant already applied',
				data,
			})
		);
	} catch (error) {
		if (error instanceof ModelGrantUnsupportedError) {
			return c.json({ success: false as const, message: error.message, code: error.code }, 501);
		}
		if (error instanceof ModelGrantValidationError) {
			return c.json({ success: false as const, message: error.message, code: error.code }, 400);
		}
		return handleAdminRouteError(c, error, 'Failed to create model grant');
	}
});

adminUsersRoutes.get('/:id/model-grants', async (c) => {
	try {
		const data = await listAdminModelDailyGrants(c.get('repositories'), c.req.param('id'));
		return c.json(normalizeApiTimeFields({ success: true as const, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to list model grants');
	}
});

adminUsersRoutes.get('/:id', async (c) => {
	try {
		const repos = c.get('repositories');
		const data = await getAdminUserByRouteId(repos, c.req.param('id'));
		return c.json(normalizeApiTimeFields({ success: true as const, data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to get user');
	}
});

adminUsersRoutes.patch('/:id', async (c) => {
	let body: AdminUserUpdateInput;
	try {
		body = await c.req.json();
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const repos = c.get('repositories');
		const data = await updateAdminUser(repos, c.req.param('id'), body, c.get('principal').id);
		return c.json(normalizeApiTimeFields({ success: true as const, message: 'User updated successfully', data }));
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to update user');
	}
});

adminUsersRoutes.delete('/:id', async (c) => {
	try {
		const repos = c.get('repositories');
		await deleteAdminUser(repos, c.req.param('id'), c.get('principal').id);
		return c.json({ success: true as const, message: 'User deleted successfully' });
	} catch (error) {
		return handleAdminRouteError(c, error, 'Failed to delete user');
	}
});
