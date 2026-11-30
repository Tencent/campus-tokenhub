/**
 * 门户里"这是谁"的唯一展示口径：**姓名 → 工号（sub）**。
 *
 * 姓名是网关的唯一可信来源（登录时同步进会话）。邮箱不再作为人名的替身——
 * 新开户的占位邮箱是纯 ID，展示出来只是一串数字，比工号还难认。
 */
export function displayUserName(session: { name?: string | null; sub?: string | null }): string {
	const name = (session.name ?? '').trim();
	if (name) return name;
	const sub = (session.sub ?? '').trim();
	return sub;
}
