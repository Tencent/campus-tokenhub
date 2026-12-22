/**
 * 用户可见模型（`users.visible_models`）在代理入口的准入判定。
 *
 * 语义：`null` / `[]` 表示不限制；非空数组时仅清单内的 `models.id` 可被该账号调用。
 */
import { GatewayErrorCode, type GatewayErrorCodeValue } from './gateway-error-codes';
import { gatewayErrorResponse, type GatewayErrorJsonOptions } from './gateway-error-response';

export const MODEL_NOT_VISIBLE_MESSAGE =
	'Model is not available for this account; contact your administrator to enable it';

/** 账号可见模型清单是否允许调用该模型。 */
export function isModelVisibleToApiKey(
	visibleModels: readonly string[] | null | undefined,
	modelId: string
): boolean {
	if (!visibleModels || visibleModels.length === 0) return true;
	return visibleModels.includes(modelId);
}

export type ModelVisibilityDenial = {
	status: 403;
	code: GatewayErrorCodeValue;
	error: string;
};

/**
 * 路由内部解析器（返回 `{ ok:false, status, code, error }` 风格）使用的判定。
 * 可见时返回 `null`，否则返回统一的 403 拒绝描述。
 */
export function modelVisibilityDenied(
	visibleModels: readonly string[] | null | undefined,
	modelId: string
): ModelVisibilityDenial | null {
	if (isModelVisibleToApiKey(visibleModels, modelId)) return null;
	return {
		status: 403,
		code: GatewayErrorCode.modelNotVisible,
		error: MODEL_NOT_VISIBLE_MESSAGE,
	};
}

/** 统一的 403 错误响应选项（不含 Hono Context 时用 `gatewayErrorResponse`）。 */
export function modelNotVisibleOptions(): GatewayErrorJsonOptions {
	return {
		status: 403,
		code: GatewayErrorCode.modelNotVisible,
		message: MODEL_NOT_VISIBLE_MESSAGE,
	};
}

/** 统一的 403 响应对象（WebSocket / 非 Hono Context 场景可直接返回）。 */
export function modelNotVisibleResponse(): Response {
	return gatewayErrorResponse(modelNotVisibleOptions());
}
