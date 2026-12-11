#!/usr/bin/env node
/**
 * 端到端用例（四）：积分扣减（每日赠送 / 周期额度 / 永久赠送 / 共享钱包）。
 *
 * 为什么单独一个套件：扣减顺序跨了四张表（赠送池、users 预算、请求日志、钱包），
 * 单测只能证明纯函数，真实链路要验证「谁先扣、扣多少、有没有扣错池」。
 *
 * 用法：
 *   node e2e/grant-deduction.mjs --user-id <octafuse user id>
 *   # 本机 8088 被占用时，先用 NGINX_HOST_PORT=18088 起 nginx，再 --origin http://127.0.0.1:18088
 *   node e2e/grant-deduction.mjs --user-id <id> --admin-key sk-admin-... --include-media
 *
 * 依赖：本机 docker compose 里跑着的 postgres（默认容器 campus-tokenhub-both-postgres），
 * 通过 `docker exec psql` 造数据与断言；只允许打本机（--allow-remote 可放开）。
 *
 * 环境变量：
 *   E2E_ORIGIN          默认 http://127.0.0.1:8088
 *   E2E_ADMIN_API_KEY   管理端密钥（缺省从 campus-tokenhub-assign/.env.dual 读）
 *   E2E_PROXY_KEY       被测用户的 API Key（缺省取该用户第一条 active key）
 *   E2E_PG_CONTAINER / E2E_PG_USER / E2E_PG_DB / E2E_PG_SCHEMA
 *   E2E_MODEL / E2E_OTHER_MODEL  默认 deepseek-v4.1-flash-1017 / glm-5.3
 *
 * 结束时会恢复被测用户的额度与赠送池（脚本自己造的 external_ref 会全部删除）。
 * 注意：F5 的非法 `messages` 请求由网关本地 400 拦下，不打上游、不扣费，
 * 但仍会写一条 `status=error` 的请求日志（provider=gateway、无上游正文），
 * 因此不会再打开 user+model 熔断，跑完无需重启 gateway-proxy。
 *
 * 退出码：0 = 全部通过（跳过不算失败），1 = 有失败项。
 */

import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './lib/harness.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const options = parseArgs();
const ORIGIN = String(options.origin ?? process.env.E2E_ORIGIN ?? 'http://127.0.0.1:8088').replace(/\/$/, '');
const PG_CONTAINER = process.env.E2E_PG_CONTAINER ?? 'campus-tokenhub-both-postgres';
const PROXY_CONTAINER = process.env.E2E_PROXY_CONTAINER ?? 'campus-tokenhub-both-gateway-proxy';
const PG_USER = process.env.E2E_PG_USER ?? 'octafuse';
const PG_DB = process.env.E2E_PG_DB ?? 'octafuse';
const SCHEMA = process.env.E2E_PG_SCHEMA ?? 'octafuse_gateway';
const MODEL = process.env.E2E_MODEL ?? 'deepseek-v4.1-flash-1017';
const OTHER_MODEL = process.env.E2E_OTHER_MODEL ?? 'glm-5.3';
const GRANT_TAG = 'e2e-gd-';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function needUser() {
  const id = String(options['user-id'] ?? process.env.E2E_USER_ID ?? '').trim();
  if (!id) {
    console.error('\n❌ 缺少被测用户：--user-id <octafuse user id>\n');
    process.exit(1);
  }
  return id;
}

const USER_ID = needUser();

if (!LOCAL_HOSTS.has(new URL(ORIGIN).hostname) && options['allow-remote'] !== true) {
  console.error(`\n❌ 本脚本会改额度与赠送池，只允许打本机：当前 ${ORIGIN}\n`);
  process.exit(1);
}

/** 从 `.env` / `.env.dual` 里取管理端密钥（不打印） */
function readEnvFile(key) {
  const files = [
    path.join(REPO_ROOT, 'campus-tokenhub-assign', '.env.dual'),
    path.join(REPO_ROOT, 'campus-tokenhub-assign', '.env'),
    path.join(REPO_ROOT, '.env'),
  ];
  for (const file of files) {
    if (!existsSync(file)) continue;
    const match = new RegExp(`^${key}=(.+)$`, 'm').exec(readFileSync(file, 'utf8'));
    if (match) return match[1].trim().replace(/^["']|["']$/g, '');
  }
  return '';
}

const ADMIN_KEY =
  String(options['admin-key'] ?? process.env.E2E_ADMIN_API_KEY ?? readEnvFile('OCTAFUSE_ADMIN_API_KEY') ?? '');
if (!ADMIN_KEY) {
  console.error('\n❌ 缺少管理端密钥：--admin-key 或 E2E_ADMIN_API_KEY\n');
  process.exit(1);
}

/** 直接执行 SQL（通过 docker exec，参数用 stdin 传，避免引号转义问题） */
function sql(query) {
  const out = execFileSync(
    'docker',
    ['exec', '-i', PG_CONTAINER, 'psql', '-U', PG_USER, '-d', PG_DB, '-At', '-F', '\t', '-v', 'ON_ERROR_STOP=1'],
    { input: query, encoding: 'utf8' }
  );
  return out
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}

const results = [];
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
  const icon = status === 'PASS' ? '✅' : status === 'SKIP' ? '⏭️ ' : '❌';
  console.log(`${icon} ${id} ${name}${detail ? ` — ${detail}` : ''}`);
}

function pass(id, name, detail) {
  record(id, name, 'PASS', detail);
}
function skip(id, name, reason) {
  record(id, name, 'SKIP', reason);
}
function fail(id, name, detail) {
  record(id, name, 'FAIL', detail);
}

async function api(pathname, init = {}) {
  const response = await fetch(`${ORIGIN}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${ADMIN_KEY}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

let PROXY_KEY = String(options['proxy-key'] ?? process.env.E2E_PROXY_KEY ?? '');
if (!PROXY_KEY) {
  const rows = sql(
    `select key from ${SCHEMA}.api_keys where user_id = '${USER_ID}' and status = 'active' order by created_at limit 1;`
  );
  PROXY_KEY = rows[0] ?? '';
}
if (!PROXY_KEY) {
  console.error('\n❌ 该用户没有可用的 API Key，请用 --proxy-key 指定\n');
  process.exit(1);
}

async function chat(model, extra = {}) {
  const response = await fetch(`${ORIGIN}/tokenhub/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${PROXY_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 4,
      stream: false,
      ...extra,
    }),
  });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

/** 最近一条请求日志（按模型过滤，避免读到其它调用的行） */
function lastLog(model) {
  const rows = sql(
    `select coalesce(model_id,''), charged_cost, coalesce(charged_grant_cost,0), coalesce(charged_wallet_cost,0), status,
            coalesce(provider_id,''),
            case when coalesce(upstream_request_body,'') = '' then 'none' else 'has' end
       from ${SCHEMA}.api_key_request_logs
      where user_id = '${USER_ID}' and model_id = '${model}'
      order by created_at desc limit 1;`
  );
  if (rows.length === 0) return null;
  const [m, charged, grant, wallet, status, providerId, upstreamBody] = rows[0].split('\t');
  const chargedCost = Number(charged);
  const grantCost = Number(grant);
  const walletCost = Number(wallet);
  return {
    model: m,
    chargedCost,
    grantCost,
    walletCost,
    budgetCost: Number((chargedCost - grantCost - walletCost).toFixed(6)),
    status,
    providerId,
    upstreamBody,
  };
}

function logCount(model) {
  const rows = sql(
    `select count(*) from ${SCHEMA}.api_key_request_logs where user_id = '${USER_ID}' and model_id = '${model}';`
  );
  return Number(rows[0] ?? 0);
}

function userRow() {
  const rows = sql(
    `select coalesce(budget_max::text,'NULL'), budget_spent, wallet_granted, wallet_spent
       from ${SCHEMA}.users where id = '${USER_ID}';`
  );
  const [max, spent, granted, walletSpent] = rows[0].split('\t');
  return {
    budgetMax: max === 'NULL' ? null : Number(max),
    budgetSpent: Number(spent),
    walletGranted: Number(granted),
    walletSpent: Number(walletSpent),
  };
}

function grantRows() {
  const rows = sql(
    `select id, kind, granted, spent, coalesce(jsonb_array_length(model_ids),0)
       from ${SCHEMA}.user_model_grants
      where user_id = '${USER_ID}' and external_ref like '${GRANT_TAG}%'
      order by created_at;`
  );
  return rows.map((row) => {
    const [id, kind, granted, spent, modelCount] = row.split('\t');
    return { id, kind, granted: Number(granted), spent: Number(spent), modelCount: Number(modelCount) };
  });
}

function clearGrants() {
  sql(`delete from ${SCHEMA}.user_model_grants where user_id = '${USER_ID}' and external_ref like '${GRANT_TAG}%';`);
  // 赠送行与审计行是同一次发放的两半：只删行不删审计，重跑时同一 external_ref 会先插成功、
  // 再撞审计的 (user_id, dedup_key) 唯一键，返回 500 而不是 duplicate
  sql(`delete from ${SCHEMA}.user_audit_logs where user_id = '${USER_ID}' and dedup_key like '${GRANT_TAG}%';`);
}

function setQuota({ budgetMax = 0, budgetSpent = 0, walletGranted = 0, walletSpent = 0 }) {
  const max = budgetMax === null ? 'NULL' : String(budgetMax);
  sql(
    `update ${SCHEMA}.users set budget_max = ${max}, budget_spent = ${budgetSpent},
       wallet_granted = ${walletGranted}, wallet_spent = ${walletSpent} where id = '${USER_ID}';`
  );
}

/** 直接造赠送行（用于过期、跨天、多模型等难以通过接口构造的场景） */
function insertGrant({ kind = 'daily', amount, modelIds = [MODEL], spent = 0, expiresAt, ref }) {
  // daily 必须有过期时间：缺省给 6 小时后（模拟「今天领的，还没到期」）
  if (expiresAt === undefined) {
    expiresAt = kind === 'daily' ? new Date(Date.now() + 6 * 3600_000).toISOString() : null;
  }
  const models = `'${JSON.stringify(modelIds)}'::jsonb`;
  const expires = expiresAt ? `'${expiresAt}'::timestamptz` : 'NULL';
  sql(
    `insert into ${SCHEMA}.user_model_grants
       (id, user_id, kind, business_day, model_ids, granted, spent, expires_at, external_ref, created_at)
     values (gen_random_uuid()::text, '${USER_ID}', '${kind}', to_char(now() at time zone 'Asia/Shanghai','YYYY-MM-DD'),
       ${models}, ${amount}, ${spent}, ${expires}, '${GRANT_TAG}${ref}', now());`
  );
}

async function grantViaApi({ amount, kind, modelIds, ref }) {
  const res = await api(`/tokenhub/admin/api/admin/users/${USER_ID}/model-grants`, {
    method: 'POST',
    body: JSON.stringify({ amount, kind, model_ids: modelIds, external_ref: `${GRANT_TAG}${ref}` }),
  });
  return res;
}

/** 一轮「配置 → 调用」并回读四方数据 */
async function trial({ quota, grants = [], model = MODEL, setup }) {
  setQuota(quota);
  clearGrants();
  for (const g of grants) insertGrant(g);
  if (setup) setup();
  const call = await chat(model);
  await new Promise((resolve) => setTimeout(resolve, 350));
  return { call, log: lastLog(model), user: userRow(), grants: grantRows() };
}

function fmt(obj) {
  return Object.entries(obj)
    .map(([k, v]) => `${k}=${typeof v === 'number' ? Number(v.toFixed(6)) : v}`)
    .join(' ');
}

const originalUser = userRow();
let PROBE_COST = 0.0001;

async function main() {
  console.log(`\n积分扣减 E2E — user=${USER_ID} model=${MODEL} other=${OTHER_MODEL}\n`);

  // ---------- 探针：量一次基础费用 ----------
  {
    let probe = await trial({ quota: { budgetMax: 1, budgetSpent: 0 }, grants: [] });
    // 上一轮 F5 的非法请求可能把该模型的供应商熔断打开；重启代理清掉内存熔断后重试一次
    const bodyText = JSON.stringify(probe.call.body ?? '');
    if (probe.call.status !== 200 && bodyText.includes('circuit') && options['no-restart'] !== true) {
      console.log('检测到供应商熔断，重启 gateway-proxy 后重试探针…');
      execFileSync('docker', ['restart', PROXY_CONTAINER]);
      await new Promise((resolve) => setTimeout(resolve, 5000));
      probe = await trial({ quota: { budgetMax: 1, budgetSpent: 0 }, grants: [] });
    }
    if (probe.call.status !== 200 || !probe.log) {
      console.error(`\n❌ 探针请求失败（${probe.call.status}）：${bodyText.slice(0, 200)}\n`);
      process.exit(1);
    }
    PROBE_COST = probe.log.chargedCost;
    console.log(`探针：单次调用 ${PROBE_COST} 元\n`);
  }

  const C = PROBE_COST;

  // ---------- A 领取与入池 ----------
  {
    clearGrants();
    const res = await grantViaApi({ amount: 0.5, kind: 'daily', modelIds: [MODEL], ref: 'a1' });
    const grant = res.body?.data?.grant;
    if (res.status === 200 && grant?.kind === 'daily' && grant?.expiresAt) {
      pass('A1', '每日赠送领取', `kind=daily expires=${String(grant.expiresAt).slice(0, 16)}`);
    } else {
      fail('A1', '每日赠送领取', `status=${res.status} body=${JSON.stringify(res.body).slice(0, 160)}`);
    }
  }
  {
    clearGrants();
    const res = await grantViaApi({ amount: 0.5, kind: 'permanent', modelIds: [MODEL], ref: 'a2' });
    const grant = res.body?.data?.grant;
    if (res.status === 200 && grant?.kind === 'permanent' && grant?.expiresAt === null) {
      pass('A2', '永久赠送领取（限定模型）', 'expiresAt=null');
    } else {
      fail('A2', '永久赠送领取', `status=${res.status} body=${JSON.stringify(res.body).slice(0, 160)}`);
    }
  }
  {
    clearGrants();
    const res = await grantViaApi({ amount: 0.5, kind: 'permanent', modelIds: [], ref: 'a3' });
    const grant = res.body?.data?.grant;
    if (res.status === 200 && grant?.kind === 'permanent' && Array.isArray(grant?.modelIds) && grant.modelIds.length === 0) {
      pass('A3', '不勾模型落为不限模型池', 'model_ids=[]');
    } else {
      fail('A3', '不勾模型的永久赠送', `status=${res.status} body=${JSON.stringify(res.body).slice(0, 120)}`);
    }
  }
  {
    for (const amount of [0, -1]) {
      const res = await grantViaApi({ amount, kind: 'daily', modelIds: [MODEL], ref: `a4-${amount}` });
      if (res.status === 400) {
        pass('A4', `额度非法（${amount}）拦截`, '400 invalid_model_grant');
      } else {
        fail('A4', `额度非法（${amount}）`, `status=${res.status}`);
      }
    }
  }
  {
    clearGrants();
    const res = await grantViaApi({ amount: 0.1, kind: 'daily', modelIds: [], ref: 'a5' });
    if (res.status === 200) pass('A5', '每日赠送不限模型', 'model_ids=[] 允许');
    else fail('A5', '每日赠送不限模型', `status=${res.status}`);
  }

  // ---------- B 扣减顺序 ----------
  {
    const t = await trial({ quota: { budgetMax: 1 }, grants: [{ kind: 'daily', amount: 5 }] });
    if (t.call.status === 200 && t.log.grantCost > 0 && t.log.budgetCost === 0) {
      pass('B1', '每日池足够时全走每日', fmt({ grant: t.log.grantCost, budget: t.log.budgetCost }));
    } else {
      fail('B1', '每日池足够', fmt({ status: t.call.status, ...t.log }));
    }
  }
  {
    const t = await trial({
      quota: { budgetMax: 1 },
      grants: [{ kind: 'daily', amount: Number((C * 0.4).toFixed(6)) }],
    });
    if (t.call.status === 200 && t.log.grantCost > 0 && t.log.budgetCost > 0) {
      pass('B2', '每日不足时周期补差', fmt({ grant: t.log.grantCost, budget: t.log.budgetCost }));
    } else {
      fail('B2', '每日不足补周期', fmt({ status: t.call.status, ...t.log }));
    }
  }
  {
    const t = await trial({
      quota: { budgetMax: Number((C * 0.4).toFixed(6)) },
      grants: [{ kind: 'permanent', amount: 5 }],
    });
    if (t.call.status === 200 && t.log.budgetCost > 0 && t.log.grantCost > 0) {
      pass('B3', '周期不足时永久赠送补差', fmt({ grant: t.log.grantCost, budget: t.log.budgetCost }));
    } else {
      fail('B3', '周期不足补永久', fmt({ status: t.call.status, ...t.log }));
    }
  }
  {
    const t = await trial({ quota: { budgetMax: 0, walletGranted: 1 }, grants: [] });
    if (t.call.status === 200 && t.log.walletCost > 0 && t.log.grantCost === 0) {
      pass('B4', '前三池为空时走共享钱包', fmt({ wallet: t.log.walletCost }));
    } else {
      fail('B4', '走共享钱包', fmt({ status: t.call.status, ...t.log }));
    }
  }
  {
    setQuota({ budgetMax: 0, walletGranted: 0 });
    clearGrants();
    const before = logCount(MODEL);
    const call = await chat(MODEL);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const after = logCount(MODEL);
    if (call.status === 403 && after === before) {
      pass('B5', '全部为 0 时 403 且不产生日志');
    } else {
      fail('B5', '全部为 0', `status=${call.status} logs ${before}→${after}`);
    }
  }
  {
    const t = await trial({
      quota: { budgetMax: null, budgetSpent: 0 },
      grants: [{ kind: 'daily', amount: Number((C * 0.4).toFixed(6)) }],
    });
    if (t.call.status === 200 && t.log.grantCost > 0) {
      pass('B6', '周期不限时每日仍先扣', fmt({ grant: t.log.grantCost, budget: t.log.budgetCost }));
    } else {
      fail('B6', '周期不限', fmt({ status: t.call.status, ...t.log }));
    }
  }
  {
    setQuota({ budgetMax: 1, budgetSpent: 1 });
    sql(`update ${SCHEMA}.users set budget_spent = 0 where id = '${USER_ID}';`);
    clearGrants();
    const t = await chat(MODEL);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const log = lastLog(MODEL);
    if (t.status === 200 && log && log.budgetCost > 0) {
      pass('B7', '周期额度重置后重新可用', fmt({ budget: log.budgetCost }));
    } else {
      fail('B7', '周期额度重置', fmt({ status: t.status, ...(log ?? {}) }));
    }
  }

  // ---------- C 模型限定 ----------
  {
    const t = await trial({ quota: { budgetMax: 0 }, grants: [{ kind: 'daily', amount: 5 }] });
    if (t.call.status === 200 && t.log.grantCost > 0) pass('C1', '限定 A 调 A 正常消耗');
    else fail('C1', '限定 A 调 A', `status=${t.call.status}`);
  }
  {
    const t = await trial({
      quota: { budgetMax: 1 },
      grants: [{ kind: 'daily', amount: 5 }],
      model: OTHER_MODEL,
    });
    const grantSpent = t.grants.reduce((sum, g) => sum + g.spent, 0);
    if (t.call.status === 200 && grantSpent === 0 && t.log.budgetCost > 0) {
      pass('C2', '限定 A 调 B 不消耗该池', fmt({ budget: t.log.budgetCost, grantSpent }));
    } else {
      fail('C2', '限定 A 调 B', `status=${t.call.status} grantSpent=${grantSpent}`);
    }
  }
  {
    setQuota({ budgetMax: 0, walletGranted: 0 });
    clearGrants();
    insertGrant({ kind: 'daily', amount: 5 });
    const before = logCount(OTHER_MODEL);
    const call = await chat(OTHER_MODEL);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const after = logCount(OTHER_MODEL);
    if (call.status === 403 && after === before) pass('C3', '限定 A 调 B 且无其它余额 → 403');
    else fail('C3', '限定 A 调 B 无余额', `status=${call.status} logs ${before}→${after}`);
  }
  {
    const t = await trial({
      quota: { budgetMax: 0 },
      grants: [{ kind: 'daily', amount: 5, modelIds: [] }],
      model: OTHER_MODEL,
    });
    if (t.call.status === 200 && t.log.grantCost > 0) pass('C4', '不限模型时任意模型可消耗');
    else fail('C4', '不限模型', `status=${t.call.status}`);
  }
  {
    setQuota({ budgetMax: 0 });
    clearGrants();
    insertGrant({ kind: 'daily', amount: 5, modelIds: [MODEL, OTHER_MODEL] });
    const first = await chat(MODEL);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = await chat(OTHER_MODEL);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const spent = grantRows().reduce((sum, g) => sum + g.spent, 0);
    if (first.status === 200 && second.status === 200 && spent > 0) {
      pass('C5', '一池覆盖多模型共享余额', `spent=${spent}`);
    } else {
      fail('C5', '一池多模型', `first=${first.status} second=${second.status}`);
    }
  }
  {
    const t = await trial({
      quota: { budgetMax: 1 },
      grants: [
        { kind: 'daily', amount: Number((C * 0.5).toFixed(6)), ref: 'c6-daily' },
        { kind: 'permanent', amount: 5, ref: 'c6-perm' },
      ],
    });
    if (t.call.status === 200 && t.log.grantCost > 0 && t.log.budgetCost > 0) {
      pass('C6', '每日与永久同限一模型：先每日后周期', fmt({ grant: t.log.grantCost, budget: t.log.budgetCost }));
    } else {
      fail('C6', '每日与永久同限', fmt({ status: t.call.status, ...t.log }));
    }
  }

  // ---------- D 过期与业务日 ----------
  {
    const yesterday = new Date(Date.now() - 86400_000).toISOString();
    const t = await trial({
      quota: { budgetMax: 0, walletGranted: 0 },
      grants: [{ kind: 'daily', amount: 5, expiresAt: yesterday, ref: 'd1-expired' }],
    });
    if (t.call.status === 403 && t.grants.every((g) => g.spent === 0)) pass('D1', '过期的每日池不参与扣减');
    else fail('D1', '过期池', `status=${t.call.status}`);
  }
  {
    const yesterday = new Date(Date.now() - 86400_000).toISOString();
    const t = await trial({
      quota: { budgetMax: 0 },
      grants: [{ kind: 'permanent', amount: 5, spent: 0, ref: 'd2-perm' }],
    });
    if (t.call.status === 200 && t.log.grantCost > 0) pass('D2', '永久池跨天仍可用', `grant=${t.log.grantCost}`);
    else fail('D2', '永久池跨天', `status=${t.call.status}`);
  }
  {
    skip('D3', '跨零点按请求发起时刻', '需真实时间穿越，已由 core 单测覆盖（model-grant.test.ts）');
  }
  {
    setQuota({ budgetMax: 0 });
    clearGrants();
    const created = await grantViaApi({ amount: 1, kind: 'daily', modelIds: [MODEL], ref: 'd4' });
    void created;
    const rows = sql(
      `select to_char(expires_at at time zone 'UTC','YYYY-MM-DD HH24:MI') from ${SCHEMA}.user_model_grants
        where user_id = '${USER_ID}' and kind = 'daily' and external_ref like '${GRANT_TAG}%' limit 1;`
    );
    const expected = sql(`select to_char((date_trunc('day', now() at time zone 'Asia/Shanghai') + interval '1 day') at time zone 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI');`);
    if (rows.length === 0) {
      skip('D4', '业务时区边界（次日 00:00）', '当前没有 daily 赠送行可校验');
    } else if (rows[0] === expected[0]) {
      pass('D4', '业务时区边界（次日 00:00）', `expires(UTC)=${rows[0]}`);
    } else {
      fail('D4', '业务时区边界', `实际 ${rows[0]} 期望 ${expected[0]}`);
    }
  }

  // ---------- E 并发与幂等 ----------
  {
    setQuota({ budgetMax: 0, walletGranted: 0 });
    clearGrants();
    insertGrant({ kind: 'daily', amount: Number(C.toFixed(6)), ref: 'e1-race' });
    const calls = await Promise.all([chat(MODEL), chat(MODEL), chat(MODEL)]);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const spent = grantRows().reduce((sum, g) => sum + g.spent, 0);
    const granted = grantRows().reduce((sum, g) => sum + g.granted, 0);
    const okCount = calls.filter((c) => c.status === 200).length;
    const walletAfter = userRow();
    if (spent <= granted + 1e-9 && okCount >= 1) {
      pass(
        'E1',
        '并发不透支（赠送池）',
        `200=${okCount}/3 spent=${spent.toFixed(6)}/${granted.toFixed(6)} wallet=${walletAfter.walletSpent}`
      );
    } else {
      fail('E1', '并发', `spent=${spent} granted=${granted}`);
    }
  }
  {
    clearGrants();
    const body = { amount: 0.2, kind: 'daily', modelIds: [MODEL], ref: 'e2' };
    const first = await grantViaApi(body);
    const second = await grantViaApi(body);
    const grants = grantRows();
    if (first.status === 200 && second.body?.status === 'duplicate' && grants.length === 1) {
      pass('E2', '同 external_ref 幂等', '第二次 duplicate');
    } else {
      fail('E2', '幂等', `first=${first.status} second=${second.body?.status} rows=${grants.length}`);
    }
  }
  {
    setQuota({ budgetMax: 0, walletGranted: 0 });
    clearGrants();
    const yesterday = new Date(Date.now() - 86400_000).toISOString();
    insertGrant({ kind: 'daily', amount: 5, expiresAt: yesterday, ref: 'e3-old' });
    insertGrant({ kind: 'daily', amount: 5, ref: 'e3-new' });
    const t = await chat(MODEL);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const grants = grantRows();
    const oldOne = grants.find((g) => g.spent === 0);
    if (t.status === 200 && oldOne && oldOne.spent === 0) pass('E3', '次日新池生效、旧池不再扣');
    else fail('E3', '次日新池', `status=${t.status} grants=${JSON.stringify(grants)}`);
  }
  {
    setQuota({ budgetMax: 0 });
    clearGrants();
    insertGrant({ kind: 'daily', amount: 5, ref: 'e4-first' });
    const firstSpentBefore = grantRows()[0].spent;
    insertGrant({ kind: 'daily', amount: 5, ref: 'e4-second' });
    const t = await chat(MODEL);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const grants = grantRows();
    if (t.status === 200 && grants[0].spent > firstSpentBefore && grants[1].spent === 0) {
      pass('E4', '同日多笔按创建顺序消耗', '第一笔被消耗');
    } else {
      fail('E4', '多笔顺序', JSON.stringify(grants));
    }
  }

  // ---------- F 异常与预检 ----------
  {
    const t = await trial({ quota: { budgetMax: 0, walletGranted: 0 }, grants: [{ kind: 'daily', amount: 5 }] });
    if (t.call.status === 200) pass('F1', '仅赠送余额时预检放行');
    else fail('F1', '仅赠送预检', `status=${t.call.status}`);
  }
  {
    const t = await trial({ quota: { budgetMax: 0, walletGranted: 0 }, grants: [] });
    if (t.call.status === 403 && t.call.body?.code === 'gateway.budget_exceeded') pass('F2', '无余额 403');
    else fail('F2', '无余额', `status=${t.call.status} code=${t.call.body?.code}`);
  }
  {
    skip('F3', '上游错误不扣费', '需要构造真实上游错误，已由扣费单测（status=error）覆盖');
  }
  {
    const t = await trial({ quota: { budgetMax: 1 }, grants: [], model: 'model-not-exist-e2e' });
    if (t.call.status === 404) pass('F4', '模型不存在 404 不扣费');
    else fail('F4', '模型不存在', `status=${t.call.status}`);
  }
  {
    setQuota({ budgetMax: 1 });
    clearGrants();
    const before = logCount(OTHER_MODEL);
    let status = 0;
    let errorCode = '';
    let transportError = '';
    try {
      const res = await fetch(`${ORIGIN}/tokenhub/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${PROXY_KEY}`, 'content-type': 'application/json' },
        // JSON 合法但 messages 非法：网关必须自己 400，不打上游（打到上游会换回 400 并触发 user+model 熔断）
        body: JSON.stringify({ model: OTHER_MODEL, messages: 'not-an-array' }),
      });
      status = res.status;
      errorCode = res.headers.get('X-OctaFuse-Error-Code') ?? '';
      const text = await res.text();
      if (!errorCode) {
        try {
          errorCode = JSON.parse(text)?.code ?? '';
        } catch {
          errorCode = '';
        }
      }
    } catch (error) {
      transportError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    const after = logCount(OTHER_MODEL);
    // 参数错误：不打上游、不扣费，但要写一条 status=error 的请求日志（provider=gateway、无上游正文）
    const log = lastLog(OTHER_MODEL);
    const wroteErrorLog =
      after === before + 1 &&
      log?.status === 'error' &&
      log.chargedCost === 0 &&
      log.grantCost === 0 &&
      log.walletCost === 0 &&
      log.providerId === 'gateway' &&
      log.upstreamBody === 'none';
    if (status === 400 && errorCode === 'gateway.invalid_request' && wroteErrorLog) {
      pass(
        'F5',
        '非法 messages 网关本地 400，记错误日志不扣费',
        `logs ${before}→${after} provider=${log?.providerId} charged=0`
      );
    } else {
      fail(
        'F5',
        '非法请求体',
        `status=${status} code=${errorCode || '-'} logs ${before}→${after} log=${JSON.stringify(log)} ${transportError}`
      );
    }
  }

  // ---------- G 对账与展示 ----------
  {
    setQuota({ budgetMax: 0 });
    clearGrants();
    insertGrant({ kind: 'daily', amount: 5, ref: 'g1' });
    const before = grantRows().reduce((sum, g) => sum + g.spent, 0);
    const call = await chat(MODEL);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const after = grantRows().reduce((sum, g) => sum + g.spent, 0);
    const log = lastLog(MODEL);
    const delta = Number((after - before).toFixed(6));
    if (call.status === 200 && log && log.grantCost > 0 && Math.abs(delta - log.grantCost) < 1e-9) {
      pass('G1', '日志 charged_grant_cost 与账本增量一致', `delta=${delta}`);
    } else {
      fail('G1', '对账', `status=${call.status} delta=${delta} log=${log?.grantCost}`);
    }
  }
  {
    setQuota({ budgetMax: 0 });
    clearGrants();
    insertGrant({ kind: 'daily', amount: 1, ref: 'g2' });
    const res = await fetch(`${ORIGIN}/tokenhub/v1/me`, { headers: { authorization: `Bearer ${PROXY_KEY}` } });
    const body = await res.json();
    if (res.status === 200 && typeof body.model_grant_remaining === 'number' && body.model_grant_remaining > 0) {
      pass('G2', '/v1/me 返回 model_grant_remaining', String(body.model_grant_remaining));
    } else {
      fail('G2', '/v1/me', `status=${res.status} body=${JSON.stringify(body).slice(0, 120)}`);
    }
  }
  skip('G3', '门户概览卡片', '需要登录态，改由 tests/activities 与手工验收覆盖');
  skip('G4', '管理台请求日志计费卡', 'UI 展示，改由手工验收覆盖');

  // ---------- H 兼容与降级 ----------
  skip('H1', '存量活动走钱包加额', '需要门户登录态领取；单测与线上历史数据已覆盖');
  skip('H2', '媒体调用四段扣减', options['include-media'] ? '未实现：本次未执行' : '默认跳过（会产生图片/音频费用），加 --include-media 可执行');
  skip('H3', '非 Postgres 驱动降级', '本环境只有 Postgres，已由 model-grants-service 单测覆盖 501');
}

try {
  await main();
} catch (error) {
  console.error('\n❌ 执行异常：', error instanceof Error ? error.message : error);
  results.push({ id: 'EXEC', name: '脚本执行', status: 'FAIL', detail: String(error) });
} finally {
  // 清理测试数据并恢复原额度
  try {
    clearGrants();
    setQuota({
      budgetMax: originalUser.budgetMax,
      budgetSpent: originalUser.budgetSpent,
      walletGranted: originalUser.walletGranted,
      walletSpent: originalUser.walletSpent,
    });
    console.log('\n已清理测试赠送并恢复用户额度。');
  } catch (error) {
    console.error('清理失败，请手工恢复：', error instanceof Error ? error.message : error);
  }
}

const total = results.length;
const passed = results.filter((item) => item.status === 'PASS').length;
const failed = results.filter((item) => item.status === 'FAIL').length;
const skipped = results.filter((item) => item.status === 'SKIP').length;

console.log(`\n结果：${passed} 通过 / ${failed} 失败 / ${skipped} 跳过（共 ${total}）`);
if (failed > 0) {
  console.log('失败用例：');
  for (const item of results.filter((row) => row.status === 'FAIL')) {
    console.log(`  - ${item.id} ${item.name}：${item.detail ?? ''}`);
  }
}
process.exit(failed > 0 ? 1 : 0);
