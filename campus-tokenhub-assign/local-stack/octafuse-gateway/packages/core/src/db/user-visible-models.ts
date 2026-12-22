/**
 * 用户可见模型：`users.visible_models` JSON 字符串数组。
 *
 * 语义：
 * - `NULL` / `[]`：不过滤（该用户可见全部模型，所有存量用户默认如此）；
 * - 非空数组：仅这些 `models.id` 对该用户在门户可见。
 *
 * 读写口径独立于此模块：网关只负责存取，展示层按自己的页面形态过滤。
 */

/** 单用户可见模型清单上限，避免把超长 JSON 写进列里。 */
export const USER_VISIBLE_MODELS_MAX = 500;

export type NormalizeUserVisibleModelsResult =
	| { ok: true; value: string[] | null; json: string | null }
	| { ok: false; message: string };

function cleanModelIdList(items: readonly unknown[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of items) {
		if (typeof item !== 'string') continue;
		const id = item.trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		out.push(id);
	}
	return out;
}

/**
 * 从库里的 JSON 文本解析可见模型列表（读侧容错）。
 *
 * 损坏的 JSON、非数组、全部无效时返回 `null`（按不过滤处理，避免脏数据把用户页面清空）。
 */
export function parseUserVisibleModels(raw: string | null | undefined): string[] | null {
	if (raw == null) return null;
	const text = String(raw).trim();
	if (!text) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed)) return null;
	const ids = cleanModelIdList(parsed);
	return ids.length > 0 ? ids : null;
}

/** 把已解析的可见模型列表序列化为入库 JSON；空列表归一为 `null`（不过滤）。 */
export function serializeUserVisibleModels(value: readonly string[] | null | undefined): string | null {
	if (!value || value.length === 0) return null;
	const ids = cleanModelIdList(value);
	return ids.length > 0 ? JSON.stringify(ids) : null;
}

/**
 * 管理端写入前的严格校验：接受 `null` / 字符串数组，拒绝非字符串元素与超长列表。
 *
 * 空数组与 `null` 都归一为「不过滤」（`value: null`、`json: null`）。
 */
export function normalizeUserVisibleModelsInput(input: unknown): NormalizeUserVisibleModelsResult {
	if (input === null || input === undefined) {
		return { ok: true, value: null, json: null };
	}
	if (typeof input === 'string') {
		const text = input.trim();
		if (!text) return { ok: true, value: null, json: null };
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			return { ok: false, message: 'visible_models must be an array of model ids' };
		}
		return normalizeUserVisibleModelsInput(parsed);
	}
	if (!Array.isArray(input)) {
		return { ok: false, message: 'visible_models must be an array of model ids' };
	}
	if (input.some((item) => typeof item !== 'string')) {
		return { ok: false, message: 'visible_models must be an array of non-empty model ids' };
	}
	const ids = cleanModelIdList(input);
	if (ids.length > USER_VISIBLE_MODELS_MAX) {
		return {
			ok: false,
			message: `visible_models supports at most ${USER_VISIBLE_MODELS_MAX} models`,
		};
	}
	if (ids.length === 0) {
		return { ok: true, value: null, json: null };
	}
	return { ok: true, value: ids, json: JSON.stringify(ids) };
}
