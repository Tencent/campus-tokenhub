/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-10.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 门户库 schema 的唯一来源。
 *
 * 2026-12-07「双模式合并」之后门户只有 `portal` 一个 schema：拆仓期的共享层
 * 与 assign / member 两个侧 schema 已并入并改名备份，见门户
 * `src/lib/config/tables.ts` 的 `PORTAL_SCHEMA`。
 *
 * 管理台与门户共库，读门户表的地方统一从这里取表名，避免再手写旧 schema：
 * 写死旧名时查询会因 `relation does not exist` 失败，表现为「门户里明明是管理员，
 * 管理台却报无权限」「登录活跃看板永远 0 条」。
 *
 * 刻意不做环境变量覆盖：schema 名不是部署可调项，多一个开关只会让
 * 「迁移没跑完」被误判成「配置错了」。
 */
export const PORTAL_SCHEMA = 'portal';

/** `portal.<name>` 完整限定名；名字来自内部常量，不含外部输入。 */
export function portalTable(name: string): string {
	return `${PORTAL_SCHEMA}.${name}`;
}
