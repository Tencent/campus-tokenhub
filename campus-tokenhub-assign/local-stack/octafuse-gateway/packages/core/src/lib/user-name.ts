/**
 * 用户姓名的清洗与 LIKE 关键字转义。
 *
 * 背景：改造前姓名塞在占位邮箱 `{姓名}.{school_id}-{user_id}@school.local` 里，
 * 受邮箱 local part 合法性约束（不能有空格、冒号要换短横）。姓名独立成列后
 * 这层约束不该再存在——清洗只做「去首尾空白 / 去控制字符 / 截断」，
 * 内部空格与冒号原样保留。
 */

/** 姓名列宽上限；与 MySQL 迁移里的 `VARCHAR(64)` 保持一致。 */
export const USER_NAME_MAX = 64;

/**
 * 转义 SQL `LIKE` 的通配符。
 *
 * 不转义时关键字 `%` 会命中全表、`_` 会变成单字符通配——用户输入一个百分号
 * 就看到所有用户。反斜杠自身必须先转义，否则 `\%` 会被解释成转义后的 `%`。
 */
export function escapeLike(input: string): string {
	return input.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/**
 * 用 `!` 作转义符的版本。
 *
 * MySQL 的 `ESCAPE '\\'` 在 `NO_BACKSLASH_ESCAPES` 模式下会因为
 * "ESCAPE 必须是单字符" 直接报 `ERROR 1210`；`!` 与任何字符串模式无关，
 * 是唯一在两种模式下都安全的选择。SQL 里配套写 `ESCAPE '!'`。
 */
export function escapeLikeBang(input: string): string {
	return String(input ?? '').replace(/[!%_]/g, (match) => `!${match}`);
}

/** `escapeLikeBang` 的 `%…%` 包装。 */
export function userKeywordPatternBang(keyword: string): string {
	return `%${escapeLikeBang(String(keyword ?? '').trim())}%`;
}

/**
 * 关键字 → `LIKE` 通配串（已转义）。默认走反斜杠（PG 的默认转义符、
 * SQLite 显式 `ESCAPE '\'`）；MySQL 用 `userKeywordPatternBang`。
 */
export function userKeywordPattern(keyword: string): string {
	return `%${escapeLike(String(keyword ?? '').trim())}%`;
}

/**
 * 清洗姓名：`trim` → 去控制字符 → 截断 64 → 无意义值归 `null`。
 *
 * 无意义的判定（写进 `name` 只会让界面更难看）：
 *   - 清洗后为空；
 *   - 与 `externalUserId` 完全相同（身份层会把 name 兜底成 sub）；
 *   - 只由数字 / 冒号 / 下划线 / 点 / 短横 / 空白组成（工号或 ID 的形态）。
 */
export function sanitizeUserName(
	raw: string | null | undefined,
	externalUserId?: string | null
): string | null {
	if (raw == null) return null;
	// eslint-disable-next-line no-control-regex
	const cleaned = String(raw)
		.replace(/[\u0000-\u001f\u007f]/g, '')
		.trim();
	if (!cleaned) return null;

	const id = (externalUserId ?? '').trim();
	if (id && cleaned === id) return null;
	if (/^[\d:_.\-\s]+$/.test(cleaned)) return null;

	return Array.from(cleaned).slice(0, USER_NAME_MAX).join('');
}
