/**
 * 成员站读取共享库里的用户姓名（只读，不引入网关客户端）。
 *
 * 成员站是「零网关」部署：不调网关 API，但两站共库时可以直接读
 * `octafuse_gateway.users.name`。姓名是网关的唯一可信来源，所以登录签会话
 * 时优先用它；读不到（单站部署 / 老库 / 抖动）就回退 SSO 姓名，绝不影响登录。
 */

import { getDb } from '@/lib/db/portal-db';

/** 服务端硬上限：网关库抖动时这条查询最多占 1s，不会长期占着连接。 */
const SHARED_LOOKUP_TIMEOUT_MS = 1000;

export async function readUserNameBySub(sub: string): Promise<string | null> {
  const id = (sub ?? '').trim();
  if (!id) return null;

  let pool;
  try {
    pool = getDb();
  } catch {
    // 单站部署没有共享库配置：直接按"没有姓名"处理
    return null;
  }

  // 用真正的服务端超时（`SET LOCAL statement_timeout`）而不是客户端 Promise.race：
  // race 只是不再等待，查询仍在跑并继续占着连接；池子只有 5 条，抖几次就会把
  // 登录和名单查询一起堵死。事务里 SET LOCAL 会在提交/回滚时自动失效。
  const client = await pool.connect().catch(() => null);
  if (!client) return null;

  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${SHARED_LOOKUP_TIMEOUT_MS}`);
    const result = await client.query<{ name: string | null }>(
      'SELECT name FROM octafuse_gateway.users WHERE external_user_id = $1 LIMIT 1',
      [id]
    );
    await client.query('COMMIT');
    return (result.rows[0]?.name ?? '').trim() || null;
  } catch {
    // 超时 / 表不存在 / 无 name 列（老库）都走这里：回退 SSO 姓名
    await client.query('ROLLBACK').catch(() => {});
    return null;
  } finally {
    client.release();
  }
}
