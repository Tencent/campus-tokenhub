#!/usr/bin/env node
/**
 * 给网关用户回填姓名（不依赖登录路径）。
 *
 * 迁移 `0039_user_name.sql` 只覆盖 Postgres 上「邮箱里带姓名」的那批；只用成员站登录的
 * 用户、MySQL/D1 部署上的存量用户永远不会触发开户自愈，姓名会一直是空。
 * 这个脚本从 `users.email` 按旧格式解析姓名回填 `name IS NULL` 的行。
 *
 * 只填空值：已有姓名（含管理员手改的）一行都不动。
 *
 * 用法：
 *   node scripts/db/backfill-user-name.mjs                 # 实际执行
 *   node scripts/db/backfill-user-name.mjs --dry-run       # 只统计
 *   node scripts/db/backfill-user-name.mjs --csv users.csv # 按 external_user_id,name 导入
 *
 * CSV 两列：external_user_id,name（首行可为表头）。CSV 的姓名优先于邮箱解析。
 */

import { readFileSync } from 'node:fs';
import pg from 'pg';
import { sanitizeUserName } from '../../packages/core/src/lib/user-name.ts';

const BATCH = 200;

/**
 * 从占位邮箱 `{姓名}.{school_id}-{user_id}@school.local` 里切出姓名。
 * 真实邮箱与纯 ID 邮箱一律返回 null——与迁移里的 WHERE 条件保持一致。
 */
export function deriveNameFromEmail(email) {
  const value = String(email ?? '').trim();
  if (!value.toLowerCase().endsWith('@school.local')) return null;
  const local = value.slice(0, value.lastIndexOf('@'));
  const match = /^(.*)\.(\d+-\d+)$/.exec(local);
  if (!match) return null;
  const [, name] = match;
  return name.trim() === '' ? null : name.trim();
}

/** 解析 CSV：`external_user_id,name`，跳过表头与空行。 */
export function parseCsv(text) {
  const out = new Map();
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const comma = line.indexOf(',');
    if (comma <= 0) continue;
    const id = line.slice(0, comma).trim();
    if (!id || id === 'external_user_id') continue;
    // 姓名里可能含逗号：只按第一个逗号切
    const name = line.slice(comma + 1).trim().replace(/^"(.*)"$/, '$1');
    if (name) out.set(id, name);
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const csvIndex = args.indexOf('--csv');
  const csvPath = csvIndex === -1 ? null : args[csvIndex + 1];
  const csvNames = csvPath ? parseCsv(readFileSync(csvPath, 'utf8')) : new Map();

  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('❌ DATABASE_URL 未配置');
    process.exit(1);
  }

  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await client.connect();
  let updated = 0;
  let skipped = 0;

  try {
    const { rows } = await client.query(
      `SELECT id, email, external_user_id, name FROM users WHERE name IS NULL OR name = ''`
    );

    for (const row of rows) {
      const fromCsv = csvNames.get(row.external_user_id) ?? null;
      const name = sanitizeUserName(fromCsv ?? deriveNameFromEmail(row.email), row.external_user_id);
      if (!name || name === row.name) {
        skipped += 1;
        continue;
      }
      if (dryRun) {
        updated += 1;
        continue;
      }
      await client.query('UPDATE users SET name = $1, updated_at = NOW() WHERE id = $2', [name, row.id]);
      updated += 1;
    }

    console.log(
      `${dryRun ? '🔍 预演' : '✅ 完成'}：扫到 ${rows.length} 个无姓名用户，${dryRun ? '将回填' : '已回填'} ${updated} 个，跳过 ${skipped} 个`
    );
  } finally {
    await client.end();
  }
}

// 只在直接执行时跑主流程，被 import 做单测时不触发
if (process.argv[1] && process.argv[1].endsWith('backfill-user-name.mjs')) {
  main().catch((error) => {
    console.error('❌ 回填失败：', error.message);
    process.exitCode = 1;
  });
}
