#!/usr/bin/env node
/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-30.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */
/**
 * 把存量 `users.budget_reset_at` 对齐到业务时区 0 点（本校定制，与上游差异）。
 *
 * 上游按「建号时刻 + 1 个周期」写首次重置时间，时分秒原样继承：14:36 建号的用户
 * 就永远在每月（或每天）14:36 重置额度。代码侧已改为业务时区自然日 0 点，本脚本
 * 负责把历史行一次性抹平：取锚点所在业务日的 00:00，已过期则按周期推到未来。
 *
 * 只改 `budget_reset_at`，不动 `budget_spent`（不触发额度清零）。
 *
 * 用法：
 *   node scripts/db/backfill-budget-reset-midnight.mjs --dry-run
 *   node scripts/db/backfill-budget-reset-midnight.mjs
 *   node scripts/db/backfill-budget-reset-midnight.mjs --time-zone Asia/Shanghai
 */

import postgres from 'postgres';
import { alignBudgetResetToMidnight } from '../../packages/core/src/lib/business-timezone.ts';

const SEARCH_PATH = 'octafuse_gateway, public';

async function main() {
	const argv = process.argv.slice(2);
	const dryRun = argv.includes('--dry-run');
	const tzIndex = argv.indexOf('--time-zone');
	const explicitTz = tzIndex === -1 ? null : argv[tzIndex + 1];

	const url = process.env.DATABASE_URL;
	if (!url) {
		console.error('❌ DATABASE_URL 未配置');
		process.exit(1);
	}

	const sql = postgres(url, { max: 1, connection: { search_path: SEARCH_PATH } });
	try {
		let timeZone = explicitTz;
		if (!timeZone) {
			const rows = await sql`select value from system_config where key = 'BUSINESS_TIMEZONE'`;
			timeZone = String(rows[0]?.value ?? '').trim() || 'UTC';
		}

		const users = await sql`
			select id, email, budget_period, budget_reset_at
			from users
			where budget_period <> 'none' and budget_reset_at is not null
			order by budget_reset_at
		`;

		const now = new Date();
		let changed = 0;
		for (const user of users) {
			const current = new Date(user.budget_reset_at);
			const next = alignBudgetResetToMidnight(
				user.budget_period,
				current.toISOString(),
				timeZone,
				now
			);
			if (!next || new Date(next).getTime() === current.getTime()) continue;
			changed += 1;
			console.log(
				`${dryRun ? '[dry-run] ' : ''}${user.email ?? user.id} ${user.budget_period}: ${current.toISOString()} → ${next}`
			);
			if (!dryRun) {
				await sql`update users set budget_reset_at = ${next}, updated_at = now() where id = ${user.id}`;
			}
		}

		console.log(
			`${dryRun ? '🔍 预演' : '✅ 完成'}：业务时区 ${timeZone}，扫描 ${users.length} 行，${dryRun ? '将调整' : '已调整'} ${changed} 行`
		);
	} finally {
		await sql.end();
	}
}

main().catch((error) => {
	console.error('❌ 回填失败：', error.message);
	process.exitCode = 1;
});
