/**
 * 引导管理员（bootstrap admin）的 SCRAM 支持。
 *
 * 现有部署管理员凭据以 AES-GCM 密文存在 `login_config.local_admin_password_enc`。
 * 这里在首次使用时懒迁移成 SCRAM verifier，并删除密文；登录流程与普通本地账号一致，
 * 但身份固定为 `local:<username>`，不经过网关。
 */

import { getDb } from '@/lib/db/portal-db';
import { decryptConfigValue } from '@/lib/config/crypto';
import { LOGIN_CONFIG_TABLE } from '@/lib/config/tables';
import {
  buildServerFirst,
  computeServerSignature,
  deriveVerifier,
  randomNonce,
  verifyClientProof,
  type ScramVerifier,
} from './scram-client';

type Row = {
  username: string | null;
  passwordEnc: Buffer | string | null;
  salt: string | null;
  iterations: number | null;
  storedKey: string | null;
  serverKey: string | null;
};

export type BootstrapStart = {
  username: string;
  state: string;
  serverFirst: string;
  salt: string;
  iterations: number;
};

const encoder = new TextEncoder();

function secret(): string {
  const value = (process.env.SESSION_SECRET ?? '').trim();
  if (value.length < 16) throw new Error('SESSION_SECRET 未配置，无法签署引导管理员挑战');
  return value;
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmac(data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret()),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
  return new Uint8Array(signature);
}

async function sign(payload: Record<string, unknown>): Promise<string> {
  const body = base64url(encoder.encode(JSON.stringify(payload)));
  return `b1.${body}.${base64url(await hmac(body))}`;
}

async function verify(token: string): Promise<Record<string, unknown>> {
  const [prefix, body, signature, extra] = token.split('.');
  if (prefix !== 'b1' || !body || !signature || extra !== undefined) {
    throw new Error('bootstrap_challenge_invalid');
  }
  const expected = base64url(await hmac(body));
  const a = fromBase64url(signature);
  const b = fromBase64url(expected);
  if (a.length !== b.length || a.some((byte, index) => byte !== b[index])) {
    throw new Error('bootstrap_challenge_invalid');
  }
  const payload = JSON.parse(new TextDecoder().decode(fromBase64url(body))) as Record<string, unknown>;
  if (typeof payload.exp !== 'number' || payload.exp < Date.now()) {
    throw new Error('bootstrap_challenge_expired');
  }
  return payload;
}

async function readRow(): Promise<Row | null> {
  const { rows } = await getDb().query<Row>(
    `SELECT local_admin_username AS username,
            local_admin_password_enc AS "passwordEnc",
            local_admin_salt AS salt,
            local_admin_iterations AS iterations,
            local_admin_stored_key AS "storedKey",
            local_admin_server_key AS "serverKey"
       FROM ${LOGIN_CONFIG_TABLE}
      LIMIT 1`
  );
  return rows[0] ?? null;
}

async function migrateIfNeeded(row: Row): Promise<Row> {
  if (row.salt && row.iterations && row.storedKey && row.serverKey) return row;
  if (!row.passwordEnc || !row.username) return row;
  const payload = Buffer.isBuffer(row.passwordEnc)
    ? row.passwordEnc.toString('utf8')
    : String(row.passwordEnc);
  const password = decryptConfigValue(payload, 'auth.localAdmin.password');
  const verifier = await deriveVerifier({ password });
  await getDb().query(
    `UPDATE ${LOGIN_CONFIG_TABLE}
        SET local_admin_salt = $1,
            local_admin_iterations = $2,
            local_admin_stored_key = $3,
            local_admin_server_key = $4,
            local_admin_verifier_updated_at = now(),
            local_admin_password_enc = NULL,
            updated_at = now()
      WHERE singleton`,
    [verifier.salt, verifier.iterations, verifier.storedKey, verifier.serverKey]
  );
  return {
    ...row,
    salt: verifier.salt,
    iterations: verifier.iterations,
    storedKey: verifier.storedKey,
    serverKey: verifier.serverKey,
    passwordEnc: null,
  };
}

function toVerifier(row: Row): ScramVerifier | null {
  if (!row.salt || !row.iterations || !row.storedKey || !row.serverKey) return null;
  return {
    salt: row.salt,
    iterations: Number(row.iterations),
    storedKey: row.storedKey,
    serverKey: row.serverKey,
  };
}

export function isBootstrapState(state: string): boolean {
  return state.startsWith('b1.');
}

export async function startBootstrapScram(input: {
  username: string;
  clientNonce: string;
  sid?: string;
}): Promise<BootstrapStart | null> {
  let row = await readRow();
  if (!row?.username) return null;
  if (row.username.trim().toLowerCase() !== input.username.trim().toLowerCase()) return null;
  row = await migrateIfNeeded(row);
  const verifier = toVerifier(row);
  if (!verifier) return null;

  const serverNonce = randomNonce(24);
  const server = buildServerFirst({
    clientFirstBare: `n=${input.username},r=${input.clientNonce}`,
    salt: verifier.salt,
    iterations: verifier.iterations,
    serverNonce,
  });
  const state = await sign({
    v: 1,
    kind: 'bootstrap',
    u: input.username,
    cn: input.clientNonce,
    sn: serverNonce,
    sid: input.sid,
    exp: Date.now() + 2 * 60 * 1000,
  });
  return {
    username: input.username,
    state,
    serverFirst: server.serverFirst,
    salt: verifier.salt,
    iterations: verifier.iterations,
  };
}

export async function finishBootstrapScram(input: {
  state: string;
  clientFinal: string;
  proof: string;
}): Promise<{ serverSignature: string; username: string }> {
  const payload = await verify(input.state);
  if (payload.kind !== 'bootstrap' || typeof payload.u !== 'string') {
    throw new Error('bootstrap_challenge_invalid');
  }
  const row = await readRow();
  if (!row?.username || row.username.trim().toLowerCase() !== payload.u.toLowerCase()) {
    throw new Error('bootstrap_challenge_invalid');
  }
  const verifier = toVerifier(row);
  if (!verifier) throw new Error('bootstrap_unconfigured');

  const nonce = `${payload.cn}${payload.sn}`;
  const serverFirst = `r=${nonce},s=${verifier.salt},i=${verifier.iterations}`;
  const rawFinal = input.clientFinal.trim();
  const clientFinalWithoutProof = rawFinal.includes(',p=')
    ? rawFinal.slice(0, rawFinal.indexOf(',p='))
    : rawFinal;
  const clientFirstBare = `n=${payload.u},r=${payload.cn}`;
  const ok = await verifyClientProof({
    storedKey: verifier.storedKey,
    clientFirstBare,
    serverFirst,
    clientFinalWithoutProof,
    proof: input.proof,
  });
  if (!ok) throw new Error('invalid_credentials');
  return {
    username: payload.u,
    serverSignature: await computeServerSignature({
      serverKey: verifier.serverKey,
      clientFirstBare,
      serverFirst,
      clientFinalWithoutProof,
    }),
  };
}
