/**
 * 管理路由：`/admin/departments` — 部门树查询与维护。
 */
import { Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { requireAdminPrincipal } from '@/lib/middleware/admin-auth';
import { handleAdminRouteError, jsonErr, departmentErrorStatus } from './error-response';
import {
	DepartmentError,
	createDepartment,
	deleteDepartment,
	departmentSql,
	listDepartmentTree,
	moveDepartment,
	renameDepartment,
} from '@/lib/departments/store';
import { applySchoolRootName } from '@/lib/departments/tree';
import { readPortalSchoolName } from '@/lib/portal-school-name';

export const adminDepartmentsRoutes = new Hono<AdminEnv>();

adminDepartmentsRoutes.use('*', requireAdminPrincipal);

function departmentError(error: unknown): Response | null {
	if (!(error instanceof DepartmentError)) return null;
	return new Response(JSON.stringify({ success: false, message: error.message, code: error.code }), {
		status: departmentErrorStatus(error.code),
		headers: { 'content-type': 'application/json; charset=utf-8' },
	});
}

adminDepartmentsRoutes.get('/', async (c) => {
	try {
		const repositories = c.get('repositories');
		const tree = await listDepartmentTree(departmentSql(repositories));
		const schoolName = await readPortalSchoolName(repositories.client);
		return c.json({ success: true as const, data: applySchoolRootName(tree, schoolName) });
	} catch (error) {
		return departmentError(error) ?? handleAdminRouteError(c, error, 'Failed to list departments');
	}
});

adminDepartmentsRoutes.post('/', async (c) => {
	let body: { parent_id?: string | null; name?: string };
	try {
		body = (await c.req.json()) as { parent_id?: string | null; name?: string };
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	try {
		const created = await createDepartment(departmentSql(c.get('repositories')), {
			parentId: body.parent_id ?? 'root',
			name: String(body.name ?? ''),
		});
		return c.json({ success: true as const, data: created }, 201);
	} catch (error) {
		return departmentError(error) ?? handleAdminRouteError(c, error, 'Failed to create department');
	}
});

adminDepartmentsRoutes.patch('/:id', async (c) => {
	let body: { name?: string; parent_id?: string | null };
	try {
		body = (await c.req.json()) as { name?: string; parent_id?: string | null };
	} catch {
		return jsonErr(c, 400, 'Invalid JSON body');
	}
	const id = c.req.param('id');
	try {
		const sql = departmentSql(c.get('repositories'));
		let updated = null;
		if (typeof body.name === 'string') {
			updated = await renameDepartment(sql, id, body.name);
		}
		if (body.parent_id !== undefined) {
			updated = await moveDepartment(sql, id, body.parent_id);
		}
		if (!updated) return jsonErr(c, 400, 'name or parent_id is required');
		return c.json({ success: true as const, data: updated });
	} catch (error) {
		return departmentError(error) ?? handleAdminRouteError(c, error, 'Failed to update department');
	}
});

adminDepartmentsRoutes.delete('/:id', async (c) => {
	try {
		await deleteDepartment(departmentSql(c.get('repositories')), c.req.param('id'));
		return c.json({ success: true as const });
	} catch (error) {
		return departmentError(error) ?? handleAdminRouteError(c, error, 'Failed to delete department');
	}
});
