#!/usr/bin/env node
/**
 * 端到端用例（四）：临时账号全生命周期。只在本地 / 测试环境执行。
 *
 * 为什么单独建号：密钥 CRUD、领取算力、成员申请这些动作会真实改数据。用独立账号跑，
 * 跑完连号带数据一起删，不碰任何真实用户（尤其是本人手上那把在用的 Key）。
 *
 * 覆盖：
 *   A1 准备：建临时网关账号 + 签发门户会话（本地 SESSION_SECRET 自签）
 *   A2 密钥：创建 → 列表可见 → 明文能调通网关 → 吊销 → 列表消失
 *   A3 每日加油包：领取成功入账 + 重复领取被拒（409）
 *   A4 新模型尝鲜：领取一次入账 + 第二次被拒（409）
 *   A5 成员申请单：提交 → 读回 pending（环境未配置腾讯云账号时跳过）
 *   A6 真实模型调用：拿临时 Key 打 /v1/chat/completions，核对 usage 与延迟
 *   A7 清理：吊销密钥 + 删除账号（并校验确实删掉）
 *
 * 用法：
 *   node e2e/account-flows.mjs                        # 默认 http://127.0.0.1:8088
 *   node e2e/account-flows.mjs --admin-cookie "portal_session=..."   # 额外跑管理员驳回
 *   node e2e/account-flows.mjs --chat-model deepseek-v4.1-flash-1017 --chat-max-tokens 16
 *
 * 密钥来源：--admin-key > E2E_ADMIN_API_KEY > 项目根 .env 的 OCTAFUSE_ADMIN_API_KEY。
 * 会话密钥：E2E_SESSION_SECRET > 项目根 .env 的 SESSION_SECRET（用于自签临时会话）。
 *
 * 退出码：0 = 全部通过（跳过项不算失败），1 = 有失败项。
 */

import process from 'node:process';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hintForStatus, need, parseArgs, resolveTargets, runSuite, skip } from './lib/harness.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const options = parseArgs();
const targets = resolveTargets(options);

const TEST_SYSTEM = 'e2e-account';
const TEST_SUB = '100051:990777';
const TEST_EMAIL = 'acct-e2e+flows@school.local';
const SCHOOL_NAME = '腾讯教育演示校';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0', '[::1]', 'host.docker.internal']);

function assertLocalTargets() {
  const host = new URL(targets.portal).hostname;
  if (LOCAL_HOSTS.has(host) || options['allow-remote'] === true) return;
  console.error(`\n❌ 本套件会建号、发额度、删号，只允许打本机：当前目标 ${host}\n`);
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

function envFromProject(name, envName) {
  if (process.env[envName]) return process.env[envName];
  for (const file of [path.join(REPO_ROOT, '.env'), path.join(REPO_ROOT, 'campus-tokenhub-assign', '.env')]) {
    if (!existsSync(file)) continue;
    const map = readEnvFile(file);
    if (map[name]) return map[name];
  }
  return '';
}

const ADMIN_KEY = (typeof options['admin-key'] === 'string' && options['admin-key']) ||
  envFromProject('OCTAFUSE_ADMIN_API_KEY', 'E2E_ADMIN_API_KEY');
const SESSION_SECRET = envFromProject('SESSION_SECRET', 'E2E_SESSION_SECRET');
const ADMIN_COOKIE = typeof options['admin-cookie'] === 'string' ? options['admin-cookie'] : '';
const CHAT_MODEL = typeof options['chat-model'] === 'string' ? options['chat-model'] : '';
// 推理模型会把 token 先花在 reasoning 上：给太小会出现「200 但 content 为空」
const CHAT_MAX_TOKENS = Number(options['chat-max-tokens'] ?? 128) || 128;

const state = { userId: null, cookie: '', keyId: null, key: '' };

function b64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** 与门户 lib/auth/session.ts 的 signSession 对齐：HS256 + purpose=portal-session */
function signSession(payload, secret) {
  const header = b64url(JSON.stringify({ alg: 'HS256' }));
  const body = b64url(JSON.stringify(payload));
  const signature = b64url(createHmac('sha256', secret).update(`${header}.${body}`).digest());
  return `portal_session=${header}.${body}.${signature}`;
}

function mintCookie(octafuseUserId) {
  const now = Math.floor(Date.now() / 1000);
  return signSession(
    {
      purpose: 'portal-session',
      sub: TEST_SUB,
      email: TEST_EMAIL,
      name: 'E2E 临时账号',
      school_name: SCHOOL_NAME,
      octafuse_user_id: octafuseUserId,
      iat: now,
      exp: now + 3600,
    },
    SESSION_SECRET
  );
}

async function admin(ctx, method, apiPath, body) {
  return ctx.http(ctx.gateway(`/admin/api/admin${apiPath}`), {
    method,
    body,
    headers: { authorization: `Bearer ${ADMIN_KEY}`, accept: 'application/json' },
  });
}

function needAdmin() {
  if (!ADMIN_KEY) skip('未找到网关 admin 密钥（--admin-key / E2E_ADMIN_API_KEY / .env）');
}

function needSecret() {
  if (!SESSION_SECRET) skip('未找到 SESSION_SECRET，无法为临时账号签发会话（--admin-key 之外的 E2E_SESSION_SECRET）');
}

function dataOf(res, label) {
  need(res.json !== null, `${label} 返回的不是 JSON（HTTP ${res.status}）`, hintForStatus(res.status, '网关'));
  need(res.json.success === true, `${label} 未成功：${res.text.slice(0, 200)}`, hintForStatus(res.status, '网关'));
  return res.json.data;
}

/** 用临时账号的会话调门户接口 */
function portalFetch(ctx, apiPath, init = {}) {
  return ctx.http(ctx.portal(apiPath), { ...init, cookie: state.cookie });
}

/** 读网关用户（钱包/额度在 users 行上） */
async function readAccount(ctx) {
  return dataOf(await admin(ctx, 'GET', `/users/${state.userId}`), '读账号');
}

/**
 * 读「按模型赠送池」当前可用额度合计（每日 + 永久，只算未过期未花完的）。
 *
 * 活动可按模型发放（`grant_mode=modelDaily` 或配了 `model_ids`），这类领取进赠送池，
 * 不会体现在 `users.wallet_granted` 上，所以入账断言要两边都看。
 */
async function readGrantTotal(ctx) {
  const rows = dataOf(await admin(ctx, 'GET', `/users/${state.userId}/model-grants`), '读赠送池');
  const list = Array.isArray(rows) ? rows : [];
  return list.reduce((sum, row) => sum + Number(row?.granted ?? 0), 0);
}

/** 从密钥列表里找指定 id（列表字段 id / status） */
async function listKeyIds(ctx) {
  const res = await portalFetch(ctx, '/api/portal/keys');
  need(res.status === 200, `密钥列表期望 200，实际 ${res.status}`, hintForStatus(res.status));
  need(res.json !== null, `密钥列表不是 JSON：${res.text.slice(0, 120)}`);
  const keys = res.json.keys ?? [];
  return keys.map((item) => item.id);
}

const cases = [
  {
    id: 'A1',
    name: '准备：建临时账号 + 签发会话',
    run: async (ctx) => {
      needAdmin();
      needSecret();

      // 清上一次中断留下的账号（按 external_system 精确匹配，不会误伤真实用户）
      const list = await admin(ctx, 'GET', `/users?external_system=${TEST_SYSTEM}&page_size=20`);
      if (list.status === 200) {
        const payload = list.json?.data;
        const rows = Array.isArray(payload) ? payload : (payload?.items ?? []);
        for (const row of rows) {
          if (row.external_system === TEST_SYSTEM) await admin(ctx, 'DELETE', `/users/${row.id}`);
        }
      }

      const created = dataOf(
        await admin(ctx, 'POST', '/users', {
          email: TEST_EMAIL,
          name: 'E2E 临时账号',
          budget_max: 1000,
          budget_base: 1000,
          budget_period: 'none',
          external_system: TEST_SYSTEM,
          external_user_id: TEST_SUB,
        }),
        '建临时账号'
      );
      state.userId = created.id;
      state.cookie = mintCookie(created.id);

      const keys = await portalFetch(ctx, '/api/portal/keys');
      need(
        keys.status === 200,
        `自签会话未被接受（HTTP ${keys.status}）：${keys.text.slice(0, 120)}`,
        '核对 SESSION_SECRET 与门户一致、payload 里 purpose=portal-session 且未过期'
      );
      return `user=${created.id.slice(0, 8)}… 会话可用`;
    },
  },
  {
    id: 'A2',
    name: '密钥：创建 → 可见 → 明文可调 → 吊销 → 消失',
    run: async (ctx) => {
      need(state.userId, 'A1 未建出账号');

      const created = await portalFetch(ctx, '/api/portal/keys', { method: 'POST' });
      need(
        created.status === 201,
        `创建密钥期望 201，实际 ${created.status}：${created.text.slice(0, 140)}`,
        created.status === 409 ? '临时账号名下已有有效密钥，本用例要求干净账号' : hintForStatus(created.status)
      );
      const body = created.json ?? {};
      need(body.key && body.key_id, `创建响应缺少 key / key_id：${created.text.slice(0, 160)}`);
      state.key = body.key;
      state.keyId = body.key_id;
      need(/^sk-/.test(body.key), `密钥前缀不对：${String(body.key).slice(0, 6)}…`);

      const ids = await listKeyIds(ctx);
      need(ids.includes(state.keyId), '创建后在列表里看不到这把密钥');

      // 明文是否可用：拿它去打网关只读接口
      const models = await ctx.http(ctx.gateway('/v1/models'), {
        headers: { authorization: `Bearer ${state.key}`, accept: 'application/json' },
      });
      need(
        models.status === 200,
        `密钥调 /v1/models 期望 200，实际 ${models.status}：${models.text.slice(0, 120)}`,
        hintForStatus(models.status, '网关')
      );
      const modelIds = (models.json?.data ?? []).map((item) => item.id);
      need(modelIds.length > 0, '/v1/models 返回空列表，后续模型调用无从下手');

      const revoked = await portalFetch(ctx, `/api/portal/keys/${state.keyId}`, { method: 'DELETE' });
      need(
        revoked.status === 200,
        `吊销期望 200，实际 ${revoked.status}：${revoked.text.slice(0, 140)}`,
        hintForStatus(revoked.status)
      );

      const after = await listKeyIds(ctx);
      need(!after.includes(state.keyId), '吊销后列表里还能看到这把密钥');
      state.keyId = null;
      return `创建→调通(${modelIds.length} 个模型)→吊销`;
    },
  },
  {
    id: 'A3',
    name: '每日加油包：入账一次，重复领取被拒',
    run: async (ctx) => {
      need(state.userId, 'A1 未建出账号');
      const before = await readAccount(ctx);
      const grantsBefore = await readGrantTotal(ctx);
      const claimed = await portalFetch(ctx, '/api/portal/activities', {
        method: 'POST',
        body: { activityId: 'daily-recharge' },
      });
      need(
        claimed.status === 200,
        `领取期望 200，实际 ${claimed.status}：${claimed.text.slice(0, 160)}`,
        claimed.status === 502 ? '门户调不通网关加额接口，检查集成密钥权限' : hintForStatus(claimed.status)
      );
      const payload = claimed.json ?? {};
      need(payload.points === 500, `每日加油包应为 500 算力值，实际 ${payload.points}`);
      need(Number(payload.amount_yuan) > 0, `入账金额异常：${payload.amount_yuan}`);

      const after = await readAccount(ctx);
      const grantsAfter = await readGrantTotal(ctx);
      const walletGrew = Number(after.wallet_granted) - Number(before.wallet_granted);
      const grantGrew = grantsAfter - grantsBefore;
      const expected = Number(payload.amount_yuan);
      // 未限定模型的活动进钱包；配了 model_ids / grant_mode=modelDaily 的进按模型赠送池
      need(
        Math.abs(walletGrew - expected) < 1e-6 || Math.abs(grantGrew - expected) < 1e-6,
        `领取未入账：响应 ${expected}，钱包 +${walletGrew}，赠送池 +${grantGrew}`,
        '按模型发放的活动进赠送池而非 wallet_granted，两边必须有一边按领取金额增长'
      );

      const again = await portalFetch(ctx, '/api/portal/activities', {
        method: 'POST',
        body: { activityId: 'daily-recharge' },
      });
      need(again.status === 409, `重复领取期望 409，实际 ${again.status}`);
      need(again.json?.code === 'activity_already_claimed', `重复领取错误码不对：${again.json?.code}`);
      return `+${payload.amount_yuan} 元（钱包 +${walletGrew} / 赠送池 +${grantGrew}），重复领取 409`;
    },
  },
  {
    id: 'A4',
    name: '新模型尝鲜：入账一次，第二次被拒',
    run: async (ctx) => {
      need(state.userId, 'A1 未建出账号');
      const before = await readAccount(ctx);
      const grantsBefore = await readGrantTotal(ctx);
      const claimed = await portalFetch(ctx, '/api/portal/activities', {
        method: 'POST',
        body: { activityId: 'new-model-trial' },
      });
      // 活动有起止日期：不在窗口内属于环境问题而不是缺陷
      if (claimed.status === 409 && /activity_(not_started|ended)/.test(claimed.json?.code ?? '')) {
        skip(`活动不在可领取窗口（${claimed.json?.code}）`);
      }
      need(claimed.status === 200, `领取期望 200，实际 ${claimed.status}：${claimed.text.slice(0, 160)}`);
      const payload = claimed.json ?? {};
      need(payload.points === 2000, `尝鲜额度应为 2000 算力值，实际 ${payload.points}`);

      const after = await readAccount(ctx);
      const grantsAfter = await readGrantTotal(ctx);
      const walletGrew = Number(after.wallet_granted) - Number(before.wallet_granted);
      const grantGrew = grantsAfter - grantsBefore;
      const expected = Number(payload.amount_yuan);
      need(
        Math.abs(walletGrew - expected) < 1e-6 || Math.abs(grantGrew - expected) < 1e-6,
        `领取未入账：响应 ${expected}，钱包 +${walletGrew}，赠送池 +${grantGrew}`
      );

      const again = await portalFetch(ctx, '/api/portal/activities', {
        method: 'POST',
        body: { activityId: 'new-model-trial' },
      });
      need(again.status === 409, `第二次领取期望 409，实际 ${again.status}`);
      need(
        again.json?.code === 'activity_already_claimed',
        `一次性活动的重复领取错误码不对：${again.json?.code}`
      );
      return `+${payload.amount_yuan} 元（钱包 +${walletGrew} / 赠送池 +${grantGrew}），二次领取 409`;
    },
  },
  {
    id: 'A5',
    name: '成员申请单：提交 → 读回 pending',
    run: async (ctx) => {
      need(state.userId, 'A1 未建出账号');
      // 申请单以 sub 为键且 pending/rejected 无法通过 API 删除（DELETE 要 UIN），
      // 有历史单据时直接说明，避免把「重复跑」误判成功能坏了
      const mine0 = await ctx.http(ctx.member('/api/portal/members'), { cookie: state.cookie });
      if (mine0.status === 200 && mine0.json?.application) {
        skip(
          `该身份已有历史申请单（${mine0.json.application.id} / ${mine0.json.application.status}），` +
            '需先清理 portal.member_applications 再跑'
        );
      }
      const submit = await ctx.http(ctx.member('/api/portal/members'), {
        method: 'POST',
        cookie: state.cookie,
        body: {
          email: 'e2e-member@example.edu',
          countryCode: '86',
          phone: '13800001234',
          departmentPath: 'E2E测试部',
          remark: '临时账号端到端创建，跑完即删',
        },
      });
      if (submit.status === 503) skip('成员账号申请未开放（腾讯云成员账号未配置）');
      need(
        submit.status === 201 || submit.status === 200,
        `提交申请期望 201，实际 ${submit.status}：${submit.text.slice(0, 160)}`,
        hintForStatus(submit.status, '成员模式')
      );
      const app = submit.json?.application;
      need(app?.id, '提交后没有返回申请单 id');
      state.applicationId = app.id;
      need(app.status === 'pending', `新单据应为 pending，实际 ${app.status}`);

      const mine = await ctx.http(ctx.member('/api/portal/members'), { cookie: state.cookie });
      need(mine.status === 200, `读回申请单期望 200，实际 ${mine.status}`);
      need(mine.json?.application?.id === app.id, '读回的单据与刚提交的不是同一张');
      return `申请单 ${app.id.slice(0, 8)}… pending`;
    },
  },
  {
    id: 'A6',
    name: '管理员驳回申请单（需 --admin-cookie）',
    enabled: () => Boolean(state.applicationId),
    skipReason: 'A5 未产生申请单（环境未开放或已跳过）',
    run: async (ctx) => {
      if (!ADMIN_COOKIE) skip('未提供 --admin-cookie，无法以管理员身份驳回');
      const res = await ctx.http(ctx.member(`/api/portal/members/${state.applicationId}/review`), {
        method: 'POST',
        cookie: ADMIN_COOKIE,
        body: { action: 'reject', note: '端到端用例，跑完即删' },
      });
      need(
        res.status === 200,
        `驳回期望 200，实际 ${res.status}：${res.text.slice(0, 160)}`,
        res.status === 403 ? '--admin-cookie 不是管理员会话' : hintForStatus(res.status, '成员模式')
      );
      need(res.json?.application?.status === 'rejected', `驳回后状态应为 rejected，实际 ${res.json?.application?.status}`);
      return 'rejected';
    },
  },
  {
    id: 'A7',
    name: '真实模型调用：chat/completions 通不通',
    run: async (ctx) => {
      need(state.userId, 'A1 未建出账号');
      // 单独建一把，避免和 A2 的吊销链路耦合
      const created = await portalFetch(ctx, '/api/portal/keys', { method: 'POST' });
      if (created.status === 409) skip('账号名下已有密钥（A2 未清理干净），跳过模型调用');
      need(created.status === 201, `建密钥失败：${created.status} ${created.text.slice(0, 120)}`);
      state.key = created.json.key;
      state.keyId = created.json.key_id;

      const models = await ctx.http(ctx.gateway('/v1/models'), {
        headers: { authorization: `Bearer ${state.key}`, accept: 'application/json' },
      });
      need(models.status === 200, `/v1/models 期望 200，实际 ${models.status}`);
      const ids = (models.json?.data ?? []).map((item) => item.id);
      const model = CHAT_MODEL || ids.find((id) => /deepseek/i.test(id)) || ids[0];
      need(model, '/v1/models 没有可用模型，无法调用');

      const startedAt = Date.now();
      const chat = await ctx.http(ctx.gateway('/v1/chat/completions'), {
        method: 'POST',
        headers: { authorization: `Bearer ${state.key}`, accept: 'application/json' },
        body: {
          model,
          messages: [{ role: 'user', content: '只回一个词：pong' }],
          max_tokens: CHAT_MAX_TOKENS,
          stream: false,
        },
      });
      const elapsed = Date.now() - startedAt;
      const message = chat.json?.choices?.[0]?.message ?? {};
      // 推理模型可能只给 reasoning_content，content 为空且 finish_reason=length
      const text = String(message.content ?? '').trim() || String(message.reasoning_content ?? '').trim();
      need(
        chat.status === 200,
        `模型调用失败 HTTP ${chat.status}（${elapsed}ms）：${chat.text.slice(0, 220)}`,
        chat.status === 402 || chat.status === 403
          ? '额度或权限被拦：确认临时账号 budget_max / 用户倍率'
          : chat.status >= 500
            ? '上游或网关异常：看 gateway-proxy 日志里的 upstream 报错'
            : hintForStatus(chat.status, '网关')
      );
      need(text.length > 0, `200 但 content 与 reasoning_content 都是空的：${chat.text.slice(0, 200)}`);
      const usage = chat.json?.usage ?? {};
      need(
        Number(usage.total_tokens) > 0,
        `响应缺少 usage（计费依赖它）：${JSON.stringify(usage).slice(0, 120)}`,
        '网关按上游 usage 扣费，缺失会导致漏计'
      );
      const finish = chat.json?.choices?.[0]?.finish_reason ?? '—';
      return `${model} ${elapsed}ms，finish=${finish}，回复「${text.slice(0, 14)}」，tokens ${usage.total_tokens}`;
    },
  },
  {
    id: 'A8',
    name: '清理：吊销密钥 + 删除账号',
    run: async (ctx) => {
      if (!state.userId) skip('A1 未建出账号，无需清理');
      const notes = [];
      if (state.keyId) {
        const revoked = await portalFetch(ctx, `/api/portal/keys/${state.keyId}`, { method: 'DELETE' });
        notes.push(`吊销 ${revoked.status}`);
        state.keyId = null;
      }
      if (state.applicationId && ADMIN_COOKIE) {
        const dropped = await ctx.http(ctx.member(`/api/portal/members/${state.applicationId}`), {
          method: 'DELETE',
          cookie: ADMIN_COOKIE,
        });
        // pending / rejected 单据没有腾讯云 UIN，DELETE 会 409 no_uin：
        // 这类记录只能落库清理，这里把 id 打出来交给操作者
        notes.push(
          dropped.status === 200
            ? '删申请单 200'
            : `申请单 ${state.applicationId} 需手工清理（DELETE ${dropped.status} ${dropped.json?.code ?? ''}）`
        );
      }
      const removed = await admin(ctx, 'DELETE', `/users/${state.userId}`);
      notes.push(`删号 ${removed.status}`);
      const after = await admin(ctx, 'GET', `/users/${state.userId}`);
      const gone = after.status === 404 || after.json?.success === false;
      need(gone, `临时账号删不掉（HTTP ${after.status}）`, 'DELETE /admin/users/:id 应物理删除');
      state.userId = null;
      return notes.join('，');
    },
  },
];

assertLocalTargets();

const { ok } = await runSuite({
  title: '端到端 · 临时账号全生命周期（仅本地 / 测试环境）',
  description: '独立建号跑密钥 / 领额度 / 真实模型调用，跑完删号，不碰真实用户。',
  targets,
  cases,
});

process.exit(ok ? 0 : 1);
