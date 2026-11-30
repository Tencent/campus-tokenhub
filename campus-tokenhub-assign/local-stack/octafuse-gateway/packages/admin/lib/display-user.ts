/**
 * 管理端"这是谁"的统一展示口径：**姓名 → 邮箱 → ID**。
 *
 * 姓名来自网关 `users.name`（唯一可信来源）。旧代码在多处直接渲染 `user_email`，
 * 导致"人名"位置出现 `100094-17908@school.local` 这种占位邮箱。所有用户身份列
 * 都走这里，避免每处各写一遍 `name || email || id` 且回退顺序不一致。
 */
export function displayUserName(user: {
	name?: string | null;
	/**
	 * **必填（可为 null）**：这是有意的。
	 *
	 * 三个字段都设成可选时，任何带 `id` 的对象都能传进来——`GatewayRequestLog`
	 * 就是这样被误传的（它的 `id` 是请求 ID，于是"用户"列显示成了请求 ID）。
	 * 要求调用方显式给出 `email`，形状不对就变成编译错误。
	 */
	email: string | null;
	id?: string | null;
}): string {
	const name = (user.name ?? '').trim();
	if (name) return name;
	const email = (user.email ?? '').trim();
	if (email) return email;
	return (user.id ?? '').trim();
}
