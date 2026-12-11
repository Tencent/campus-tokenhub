/**
 * 管理路由统一错误响应：将 `AdminServiceError` / `DepartmentError` 映射为 JSON，其余记日志并返回 500。
 */
import type { Context } from 'hono';
import { DepartmentError } from '@/lib/departments/store';
import { isAdminServiceError } from '@/lib/services/admin/errors';

/**
 * 返回 `{ success: false, message, code? }` JSON，不经过 Hono `c.json`（与部分路由错误体一致）。
 *
 * `code` 供前端区分具体失败原因（例如 `local_credentials_missing`），不传则省略该字段。
 */
export function jsonErr(c: Context, status: number, message: string, code?: string) {
	return new Response(JSON.stringify({ success: false as const, message, ...(code ? { code } : {}) }), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8' },
	});
}

/** 部门域错误码 → HTTP status（部门路由与用户部门接口共用同一口径）。 */
export function departmentErrorStatus(code: string): number {
	if (code === 'not_found') return 404;
	if (code === 'conflict' || code === 'root_protected' || code === 'has_children' || code === 'has_users') {
		return 409;
	}
	return 400;
}

/**
 * `AdminServiceError` / `DepartmentError` → 对应 status；否则 500 并打日志。
 */
export function handleAdminRouteError(c: Context, error: unknown, fallbackMessage: string) {
	if (isAdminServiceError(error)) {
		return jsonErr(c, error.status, error.message);
	}
	if (error instanceof DepartmentError) {
		return jsonErr(c, departmentErrorStatus(error.code), error.message);
	}
	console.error('[admin] route error:', error);
	return jsonErr(c, 500, fallbackMessage);
}
