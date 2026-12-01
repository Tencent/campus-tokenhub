#!/usr/bin/env node
/**
 * 端到端用例（三）：周期额度与重置边界。只在本地 / 测试环境执行。
 *
 * 为什么单独一个套件：`budget_reset_at` 的语义跨了三层——网关算边界、门户展示、
 * 懒重置写回；单测只能覆盖纯函数，这里在真实 HTTP 上把三层串起来验一遍。
 * 覆盖：
 *   Q1 前置：读业务时区 + 清理上次残留
 *   Q2 建号：monthly 的首次重置落在业务时区 0 点
 *   Q3 改周期：daily / weekly / none 的边界与空值
 *   Q4 过期懒重置：到期后 spent 归零、边界收敛回 0 点
 *   Q5 审计：懒重置留下 period_reset 记录
 *   Q6 门户展示：「下次重置」是整点且在未来（与本套件其它用例互补的展示层回归）
 *   Q7 幂等开户：同一外部身份重复开户不重置额度、周期不变
 *   Q8 清理：删除本套件创建的用户
 *
 * 只碰 `external_system=e2e-quota` 的用户；Q7 无论前面是否失败都会兜底清理。
 *
 * 用法：
 *   node e2e/quota-reset.mjs                       # 默认 http://127.0.0.1:8088
 *   node e2e/quota-reset.mjs --origin http://127.0.0.1:8088 --cookie "portal_session=..."
 *   node e2e/quota-reset.mjs --admin-key sk-admin-...   # 覆盖网关 admin 密钥
 *
 * 密钥来源：--admin-key > E2E_ADMIN_API_KEY > 项目根 .env 的 OCTAFUSE_ADMIN_API_KEY >
 * campus-tokenhub-assign/.env 的同名项。缺失时 Q2~Q5/Q7 跳过（Q1/Q6 仍可跑）。
 *
 * 退出码：0 = 全部通过（跳过项不算失败），1 = 有失败项。
 */

import process from 'node:process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hintForStatus, need, parseArgs, resolveTargets, runSuite, skip } from './lib/harness.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const options = parseArgs();
const targets = resolveTargets(options);

const TEST_SYSTEM = 'e2e-quota';
const TEST_EMAIL_PREFIX = 'quota-e2e+';
const TEST_EMAIL_DOMAIN = '@school.local';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0', '[::1]', 'host.docker.internal']);

/** 写入用例只允许打本机，与 write.mjs 同一道护栏 */
function assertLocalTargets() {
  const host = new URL(targets.portal).hostname;
  if (LOCAL_HOSTS.has(host) || options['allow-remote'] === true) return;
  console.error(`\n❌ 额度用例会创建/删除用户，只允许打本机：当前目标 ${host}\n`);
  process.exit(1);
}

function readEnvFile(file) {
  const map = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    map[match[1]] = match[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return map;
}

/** 网关 admin 密钥：命令行 > 环境变量 > 项目根 .env > 门户 .env */
function resolveAdminKey() {
  if (typeof options['admin-key'] === 'string' && options['admin-key']) return options['admin-key'];
  if (process.env.E2E_ADMIN_API_KEY) return process.env.E2E_ADMIN_API_KEY;
  for (const file of [path.join(REPO_ROOT, '.env'), path.join(REPO_ROOT, 'campus-tokenhub-assign', '.env')]) {
    if (!existsSync(file)) continue;
    const map = readEnvFile(file);
    if (map.OCTAFUSE_ADMIN_API_KEY) return map.OCTAFUSE_ADMIN_API_KEY;
  }
  return '';
}

const ADMIN_KEY = resolveAdminKey();

/** 带 admin 凭据调网关管理接口 */
async function admin(ctx, method, apiPath, body) {
  const res = await ctx.http(ctx.gateway(`/admin/api/admin${apiPath}`), {
    method,
    body,
    headers: { authorization: `Bearer ${ADMIN_KEY}`, accept: 'application/json' },
  });
  return res;
}

function needAdmin(ctx) {
  if (!ADMIN_KEY) skip('未找到网关 admin 密钥（--admin-key / E2E_ADMIN_API_KEY / .env 的 OCTAFUSE_ADMIN_API_KEY）');
}

/** 业务时区里的墙钟分量 */
function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const pick = (type) => parts.find((part) => part.type === type)?.value ?? '00';
  let hour = pick('hour');
  if (hour === '24') hour = '00';
  return {
    dateKey: `${pick('year')}-${pick('month')}-${pick('day')}`,
    hh: hour,
    mm: pick('minute'),
    ss: pick('second'),
  };
}

function dateKeyOf(date, timeZone) {
  return zonedParts(date, timeZone).dateKey;
}

function addDays(dateKey, days) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

/** 加月份，月末夹紧（1/31 + 1 月 = 2/28） */
function addMonths(dateKey, months) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const zero = m - 1 + months;
  const targetYear = y + Math.floor(zero / 12);
  const targetMonth = ((zero % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(Math.min(d, maxDay)).padStart(2, '0')}`;
}

/** 业务时区墙钟 → UTC instant（与网关 businessDateKeyStartUtc 同一算法） */
function zonedToUtc(dateKey, timeText, timeZone) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const [hh, mm, ss] = timeText.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm, ss ?? 0);
  const probe = new Date(wall);
  const offsetPart =
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset', hour: '2-digit', hour12: false })
      .formatToParts(probe)
      .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  const match = /^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(offsetPart);
  const offsetMinutes = match
    ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? 0))
    : 0;
  return new Date(wall - offsetMinutes * 60000).toISOString();
}

/** 断言 reset_at 在业务时区里正好是某天 00:00:00；返回该日期 key */
function assertMidnight(resetAt, timeZone, label) {
  need(Boolean(resetAt), `${label}：budget_reset_at 为空`);
  const parts = zonedParts(new Date(resetAt), timeZone);
  need(
    parts.hh === '00' && parts.mm === '00' && parts.ss === '00',
    `${label}：边界不是 ${timeZone} 的 0 点，实际 ${parts.dateKey} ${parts.hh}:${parts.mm}:${parts.ss}`,
    '周期边界应落在业务时区自然日 0 点（见 core/lib/business-timezone.ts 的 advanceByBudgetPeriod）'
  );
  return parts.dateKey;
}

function userBody(suffix, overrides = {}) {
  return {
    email: `${TEST_EMAIL_PREFIX}${suffix}${TEST_EMAIL_DOMAIN}`,
    name: `周期边界 ${suffix}`,
    budget_max: 100,
    budget_base: 100,
    budget_period: 'monthly',
    external_system: TEST_SYSTEM,
    external_user_id: suffix,
    ...overrides,
  };
}

/** 从用户详情响应里取 data（admin 接口统一包一层 { success, data }） */
function dataOf(res, label) {
  need(res.json !== null, `${label} 返回的不是 JSON（HTTP ${res.status}）`, hintForStatus(res.status, '网关'));
  need(res.json.success === true, `${label} 未成功：${res.text.slice(0, 160)}`, hintForStatus(res.status, '网关'));
  return res.json.data;
}

const state = { userId: null, timeZone: null };

const cases = [
  {
    id: 'Q1',
    name: '前置：业务时区 + 清理上次残留',
    run: async (ctx) => {
      needAdmin(ctx);
      const tzRes = await admin(ctx, 'GET', '/business-timezone');
      const tz = dataOf(tzRes, '业务时区').business_timezone;
      need(typeof tz === 'string' && tz.includes('/'), `业务时区异常：${JSON.stringify(tz)}`);
      state.timeZone = tz;

      // 上次跑挂在中间会留下用户：先按 external_system 清掉
      const listRes = await admin(ctx, 'GET', `/users?external_system=${TEST_SYSTEM}&page_size=50`);
      const list = dataOf(listRes, '用户列表');
      const rows = Array.isArray(list) ? list : (list.items ?? []);
      let removed = 0;
      for (const row of rows) {
        if (row.external_system !== TEST_SYSTEM) continue;
        const del = await admin(ctx, 'DELETE', `/users/${row.id}`);
        if (del.status === 200) removed += 1;
      }
      return `tz=${tz}${removed > 0 ? `，清理残留 ${removed} 个` : ''}`;
    },
  },
  {
    id: 'Q2',
    name: '建号：monthly 首次重置落在业务时区 0 点',
    run: async (ctx) => {
      needAdmin(ctx);
      const res = await admin(ctx, 'POST', '/users', userBody('monthly'));
      const user = dataOf(res, '建号');
      state.userId = user.id;
      need(user.budget_period === 'monthly', `周期应为 monthly，实际 ${user.budget_period}`);
      need(Number(user.budget_spent) === 0, `新用户 spent 应为 0，实际 ${user.budget_spent}`);
      const dateKey = assertMidnight(user.budget_reset_at, state.timeZone, '建号');
      const expected = addMonths(dateKeyOf(new Date(), state.timeZone), 1);
      need(
        dateKey === expected,
        `首次重置日期应为 ${expected}（次月同日），实际 ${dateKey}`,
        'monthly 保持「日」不变，月底按目标月天数夹紧'
      );
      return `${dateKey} 00:00 (${state.timeZone})`;
    },
  },
  {
    id: 'Q3',
    name: '改周期：daily / weekly 边界 + none 清空',
    run: async (ctx) => {
      needAdmin(ctx);
      need(state.userId, 'Q2 未建出用户，无法改周期');

      const todayKey = dateKeyOf(new Date(), state.timeZone);

      const daily = dataOf(await admin(ctx, 'PATCH', `/users/${state.userId}`, { budget_period: 'daily' }), '切 daily');
      const dailyKey = assertMidnight(daily.budget_reset_at, state.timeZone, 'daily');
      need(dailyKey === addDays(todayKey, 1), `daily 应重置在 ${addDays(todayKey, 1)}，实际 ${dailyKey}`);

      const weekly = dataOf(await admin(ctx, 'PATCH', `/users/${state.userId}`, { budget_period: 'weekly' }), '切 weekly');
      const weeklyKey = assertMidnight(weekly.budget_reset_at, state.timeZone, 'weekly');
      need(weeklyKey === addDays(todayKey, 7), `weekly 应重置在 ${addDays(todayKey, 7)}，实际 ${weeklyKey}`);

      const none = dataOf(await admin(ctx, 'PATCH', `/users/${state.userId}`, { budget_period: 'none' }), '切 none');
      need(none.budget_reset_at === null, `none 周期应清空 budget_reset_at，实际 ${none.budget_reset_at}`);

      // 回到 monthly，给 Q4/Q5 用
      const back = dataOf(await admin(ctx, 'PATCH', `/users/${state.userId}`, { budget_period: 'monthly' }), '切回 monthly');
      assertMidnight(back.budget_reset_at, state.timeZone, '回 monthly');
      return `daily=${dailyKey} weekly=${weeklyKey} none=null`;
    },
  },
  {
    id: 'Q4',
    name: '过期懒重置：spent 归零 + 边界收敛回 0 点',
    run: async (ctx) => {
      needAdmin(ctx);
      need(state.userId, 'Q2 未建出用户，无法验证懒重置');

      const todayKey = dateKeyOf(new Date(), state.timeZone);
      // 造一条上游风格的脏数据：昨天 14:36、已消费 42
      const dirty = zonedToUtc(addDays(todayKey, -1), '14:36', state.timeZone);
      const patched = dataOf(
        await admin(ctx, 'PATCH', `/users/${state.userId}`, {
          budget_period: 'monthly',
          budget_spent: 42,
          budget_reset_at: dirty,
          // 带 budget_reset_at 时 PATCH 默认 reset_budget=true 会顺手清零 spent，这里必须显式关掉
          reset_budget: false,
        }),
        '造过期数据'
      );
      // PATCH 写完会回读用户行，回读路径本身就会触发懒重置：这里看到 0 是预期，
      // 「42 确实写进去过」由 Q5 的审计 before_spent 证明。
      need(
        Number(patched.budget_spent) === 0,
        `PATCH 回读应已触发懒重置（spent 归零），实际 ${patched.budget_spent}`,
        '写回后回读若绕开了 persistLazyBudgetResetIfNeeded，学生要等下一次请求才清额度'
      );

      // 读详情即触发懒重置（getUserInfo → persistLazyBudgetResetIfNeeded）
      const after = dataOf(await admin(ctx, 'GET', `/users/${state.userId}`), '读详情');
      need(
        Number(after.budget_spent) === 0,
        `到期后 spent 应归零，实际 ${after.budget_spent}`,
        '确认 getUserInfo 走了 persistLazyBudgetResetIfNeeded'
      );
      const dateKey = assertMidnight(after.budget_reset_at, state.timeZone, '懒重置');
      need(new Date(after.budget_reset_at) > new Date(), `懒重置后边界应在未来，实际 ${after.budget_reset_at}`);
      need(Number(after.budget_max) === 100, `重置后上限应回到 base(100)，实际 ${after.budget_max}`);
      return `${dirty} → ${dateKey} 00:00，spent 42→0`;
    },
  },
  {
    id: 'Q5',
    name: '审计：懒重置写入 period_reset',
    run: async (ctx) => {
      needAdmin(ctx);
      need(state.userId, 'Q2 未建出用户');
      const res = await admin(ctx, 'GET', `/users/${state.userId}/audit-logs?page_size=20`);
      need(res.status === 200, `审计接口期望 200，实际 ${res.status}`, hintForStatus(res.status, '网关'));
      const rows = Array.isArray(res.json?.data) ? res.json.data : [];
      const resetRow = rows.find((row) => row.event_type === 'period_reset');
      need(resetRow, '审计里没有 event_type=period_reset 的记录', '懒重置应写 user_audit_logs');
      need(
        Number(resetRow.before_spent) === 42,
        `period_reset 的 before_spent 应为 Q4 写入的 42，实际 ${resetRow.before_spent}`,
        '说明重置前确实有消费被清零，而不是从未写入'
      );
      need(Number(resetRow.after_spent) === 0, `period_reset 后 spent 应为 0，实际 ${resetRow.after_spent}`);
      need(
        Number(resetRow.delta_spent) === -42,
        `delta_spent 应为 -42，实际 ${resetRow.delta_spent}`
      );
      const created = rows.some((row) => row.event_type === 'user_created');
      need(created, '审计里缺少 user_created，开户链路没有留痕');
      return `period_reset：spent ${resetRow.before_spent}→${resetRow.after_spent}，delta ${resetRow.delta_spent}`;
    },
  },
  {
    id: 'Q6',
    name: '门户展示：下次重置是整点且在未来',
    run: async (ctx) => {
      if (!ctx.cookie) skip('未提供会话（--cookie 或 E2E_SESSION_COOKIE）');
      const res = await ctx.http(ctx.portal('/overview'));
      need(res.status === 200, `门户首页期望 200，实际 ${res.status}`, hintForStatus(res.status));
      const match = /下次重置\s*(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})/.exec(res.text);
      need(match, '页面里找不到「下次重置 MM/DD HH:MM」，渲染结构可能变了');
      const [, month, day, hh, mm] = match;
      need(hh === '00' && mm === '00', `「下次重置」显示为 ${hh}:${mm}，不是整点`, '展示应跟随网关业务时区 0 点');
      // 页面按业务时区渲染，这里也按同一时区算「今天」，避免机器时区不同导致误判
      const tz = state.timeZone || 'Asia/Shanghai';
      const [ty, tm, td] = dateKeyOf(new Date(), tz).split('-').map(Number);
      const shownMs = Date.UTC(ty, Number(month) - 1, Number(day));
      const todayMs = Date.UTC(ty, tm - 1, td);
      need(shownMs >= todayMs, `「下次重置」${month}/${day} 已经过去，展示的可能是过期数据`);
      need(shownMs - todayMs <= 400 * 86400000, `「下次重置」${month}/${day} 超过一年，周期配置可能异常`);
      return `${month}/${day} 00:00`;
    },
  },
  {
    id: 'Q7',
    name: '幂等开户：重复开户不重置额度与周期',
    run: async (ctx) => {
      needAdmin(ctx);
      const body = userBody('idempotent');
      const first = dataOf(await admin(ctx, 'POST', '/users', body), '首次开户');
      const beforeReset = first.budget_reset_at;
      need(beforeReset, '首次开户没有 budget_reset_at');

      // 模拟学生已经用掉一部分额度
      const used = dataOf(
        await admin(ctx, 'PATCH', `/users/${first.id}`, { budget_spent: 7, reset_budget: false }),
        '写入消费'
      );
      need(Number(used.budget_spent) === 7, `spent 写入失败：${used.budget_spent}`);

      // 门户每次登录都会发一次开户请求：必须命中已有用户，且不能顺手刷新周期
      const second = dataOf(await admin(ctx, 'POST', '/users', body), '重复开户');
      need(second.id === first.id, `重复开户换了用户：${first.id} → ${second.id}`, '开户必须按外部身份幂等');
      need(
        second.budget_reset_at === beforeReset,
        `重复开户把重置时间改了：${beforeReset} → ${second.budget_reset_at}`,
        '重复开户不能刷新周期，否则学生每次登录都白拿一份额度'
      );
      need(Number(second.budget_spent) === 7, `重复开户把已消费额度清了：${second.budget_spent}`);
      return `id 不变，spent 7 保留，reset_at 未刷新`;
    },
  },
  {
    id: 'Q8',
    name: '清理：删除本套件创建的用户',
    run: async (ctx) => {
      if (!ADMIN_KEY) skip('未配置 admin 密钥，无需清理');
      const listRes = await admin(ctx, 'GET', `/users?external_system=${TEST_SYSTEM}&page_size=50`);
      if (listRes.status !== 200) skip(`用户列表不可读（${listRes.status}），跳过清理`);
      const list = dataOf(listRes, '用户列表');
      const rows = Array.isArray(list) ? list : (list.items ?? []);
      let removed = 0;
      for (const row of rows) {
        if (row.external_system !== TEST_SYSTEM) continue;
        const del = await admin(ctx, 'DELETE', `/users/${row.id}`);
        if (del.status === 200) removed += 1;
      }
      if (state.userId) {
        const stillThere = await admin(ctx, 'GET', `/users/${state.userId}`);
        const gone = stillThere.status === 404 || stillThere.json?.success === false;
        need(gone, `测试用户删不掉（HTTP ${stillThere.status}）`, 'DELETE /admin/users/:id 应为物理删除');
      }
      return `删除 ${removed} 个`;
    },
  },
];

assertLocalTargets();

const { ok } = await runSuite({
  title: '端到端 · 周期额度与重置边界（仅本地 / 测试环境）',
  description: '按真实业务链路验证：建号 → 改周期 → 过期懒重置 → 审计 → 门户展示。',
  targets,
  cases,
});

process.exit(ok ? 0 : 1);
