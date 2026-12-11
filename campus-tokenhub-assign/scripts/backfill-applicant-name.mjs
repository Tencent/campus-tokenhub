#!/usr/bin/env node
/**
 * 回填历史申请单里存成 sub 的申请人姓名。
 *
 * `member_applications.applicant_name` 是登录时落的 SSO 姓名，早期链路拿不到姓名时
 * 会存成 `applicant_sub` 本身，审核列表就出现一串工号。这里按 sub 从共享库
 * `octafuse_gateway.users.name` 取真名回填。
 *
 * 只改三类行：为空、空串、等于 `applicant_sub`。已有有效姓名一行都不动。
 * 可重复执行；无共享库（单站部署）时打印跳过并正常退出。
 *
 * 用法：
 *   node scripts/backfill-applicant-name.mjs            # 实际执行
 *   node scripts/backfill-applicant-name.mjs --dry-run  # 只统计不写库
 */

import pg from 'pg';

const BATCH = 200;

/**
 * 纯决策函数：哪些行需要回填、回填成什么。
 *
 * 抽出来是为了能单测——脚本本体要连库，边界条件（空 / 空串 / 等于 sub / 已有有效姓名）
 * 全压在这里，测试不需要起 PostgreSQL。
 */
export function pickUpdates(rows, names) {
  const updates = [];
  let skipped = 0;
  for (const row of rows) {
    const name = names.get(row.applicant_sub);
    if (!name || name === row.applicant_name) {
      skipped += 1;
      continue;
    }
    updates.push({ id: row.id, name });
  }
  return { updates, skipped };
}


function connectionString() {
  return process.env.PORTAL_DATABASE_URL || process.env.DATABASE_URL || '';
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const url = connectionString();
  if (!url) {
    console.log('⏭  未配置 PORTAL_DATABASE_URL / DATABASE_URL，跳过');
    return;
  }

  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await client.connect();
  let updated = 0;
  let skipped = 0;

  try {
    const { rows } = await client.query(
      `SELECT id, applicant_sub, applicant_name
         FROM portal.member_applications
        WHERE applicant_name IS NULL
           OR applicant_name = ''
           OR applicant_name = applicant_sub`
    );

    // 按 sub 分组，一次查共享库，避免 N+1
    const subs = [...new Set(rows.map((row) => row.applicant_sub).filter(Boolean))];
    const names = new Map();
    for (let i = 0; i < subs.length; i += BATCH) {
      const chunk = subs.slice(i, i + BATCH);
      const shared = await client.query(
        'SELECT external_user_id AS sub, name FROM octafuse_gateway.users WHERE external_user_id = ANY($1::text[])',
        [chunk]
      );
      for (const row of shared.rows) {
        const name = (row.name ?? '').trim();
        if (name) names.set(row.sub, name);
      }
    }

    const decision = pickUpdates(rows, names);
    skipped = decision.skipped;
    for (const change of decision.updates) {
      if (dryRun) {
        updated += 1;
        continue;
      }
      await client.query('UPDATE portal.member_applications SET applicant_name = $1 WHERE id = $2', [
        change.name,
        change.id,
      ]);
      updated += 1;
    }

    console.log(
      `${dryRun ? '🔍 预演' : '✅ 完成'}：扫到 ${rows.length} 行，${dryRun ? '将更新' : '已更新'} ${updated} 行，跳过 ${skipped} 行`
    );
  } finally {
    await client.end();
  }
}

// 只在直接执行时跑主流程：被 import 做单测时绝不能连库（否则 `npm test`
// 会对着 DATABASE_URL 指向的真库执行 UPDATE）
if (process.argv[1] && process.argv[1].endsWith('backfill-applicant-name.mjs')) {
  main().catch((error) => {
    console.error('❌ 回填失败：', error.message);
    process.exitCode = 1;
  });
}
