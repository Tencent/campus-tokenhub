/**
 * 门户 → 网关本地账号接口（仅服务端调用）。
 *
 * 浏览器不直接访问网关；这里只转发 SCRAM 公开字段，永远不接触 verifier。
 */

import { getGatewayClient } from './client';

export type LocalAuthStart = {
  state: string;
  serverFirst: string;
  salt: string;
  iterations: number;
};

export type LocalAuthUser = {
  id: string;
  username: string;
  name: string | null;
  email: string | null;
  departmentId: string | null;
  mustChangePassword: boolean;
};

export type LocalAuthFinish = {
  serverSignature: string;
  user: LocalAuthUser;
  changeTicket?: string;
};

export async function startLocalAuth(input: {
  username: string;
  clientNonce: string;
  purpose?: 'login' | 'change';
  sid?: string;
}): Promise<LocalAuthStart> {
  const response = await getGatewayClient().admin<{ success: true } & LocalAuthStart>(
    '/api/admin/local-auth/start',
    {
      method: 'POST',
      body: {
        username: input.username,
        client_nonce: input.clientNonce,
        purpose: input.purpose ?? 'login',
        ...(input.sid ? { sid: input.sid } : {}),
      },
    }
  );
  return response;
}

export async function finishLocalAuth(input: {
  state: string;
  clientFinal: string;
  proof: string;
}): Promise<LocalAuthFinish> {
  return getGatewayClient().admin<{ success: true } & LocalAuthFinish>(
    '/api/admin/local-auth/finish',
    {
      method: 'POST',
      body: {
        state: input.state,
        client_final: input.clientFinal,
        proof: input.proof,
      },
    }
  );
}

export async function changeLocalPassword(input: {
  userId: string;
  changeTicket: string;
  sid: string;
  verifier: { salt: string; iterations: number; storedKey: string; serverKey: string };
}): Promise<void> {
  await getGatewayClient().admin(`/api/admin/users/${encodeURIComponent(input.userId)}/credentials/change`, {
    method: 'PUT',
    body: {
      change_ticket: input.changeTicket,
      sid: input.sid,
      verifier: input.verifier,
    },
  });
}

export async function resetLocalPassword(input: {
  userId: string;
  verifier: { salt: string; iterations: number; storedKey: string; serverKey: string };
}): Promise<void> {
  await getGatewayClient().admin(`/api/admin/users/${encodeURIComponent(input.userId)}/credentials`, {
    method: 'PUT',
    body: { verifier: input.verifier },
  });
}
