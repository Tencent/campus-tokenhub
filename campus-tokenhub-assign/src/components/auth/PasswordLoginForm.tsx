'use client';

import { useEffect, useState } from 'react';
import { appPath } from '@/lib/paths';
import {
  buildClientFinalWithoutProof,
  computeClientProof,
  randomNonce,
} from '@/lib/auth/scram-client';

type Props = {
  next: string;
};

export function PasswordLoginForm({ next }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(true);
  }, []);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    setError('');
    setLoading(true);
    try {
      if (!globalThis.crypto?.subtle) {
        throw new Error('当前浏览器不支持安全登录所需的 Web Crypto');
      }
      const account = username.trim().toLowerCase();
      const nonce = randomNonce(24);
      const startResponse = await fetch(appPath('/api/auth/password/start'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: account, client_nonce: nonce }),
      });
      const start = (await startResponse.json()) as {
        success?: boolean;
        message?: string;
        state?: string;
        serverFirst?: string;
        salt?: string;
        iterations?: number;
      };
      if (!startResponse.ok || !start.success || !start.state || !start.serverFirst || !start.salt) {
        throw new Error(start.message || '登录失败');
      }

      const nonceMatch = /r=([^,]+)/.exec(start.serverFirst);
      if (!nonceMatch) throw new Error('服务端挑战格式不正确');
      const clientFirstBare = `n=${account},r=${nonce}`;
      const clientFinal = buildClientFinalWithoutProof(nonceMatch[1]);
      const proof = await computeClientProof({
        password,
        salt: start.salt,
        iterations: Number(start.iterations),
        clientFirstBare,
        serverFirst: start.serverFirst,
        clientFinalWithoutProof: clientFinal,
      });

      const finishResponse = await fetch(appPath('/api/auth/password/finish'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          state: start.state,
          client_final: clientFinal,
          proof,
          next,
        }),
      });
      const finish = (await finishResponse.json()) as {
        success?: boolean;
        message?: string;
        next?: string;
      };
      if (!finishResponse.ok || !finish.success) {
        throw new Error(finish.message || '账号或口令不正确');
      }
      window.location.assign(appPath(finish.next || '/overview'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '登录失败');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label htmlFor="local-username" className="mb-1.5 block text-[13px] font-medium text-ink-900">
          账号
        </label>
        <input
          id="local-username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          className="h-[46px] w-full rounded-control border border-line bg-white px-3.5 text-[15px] text-ink-900 outline-none transition placeholder:text-ink-400 focus-visible:border-brand-orange focus-visible:ring-4 focus-visible:ring-brand-orange/20"
          placeholder="学号 / 工号"
          required
        />
      </div>
      <div>
        <label htmlFor="local-password" className="mb-1.5 block text-[13px] font-medium text-ink-900">
          口令
        </label>
        <input
          id="local-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className="h-[46px] w-full rounded-control border border-line bg-white px-3.5 text-[15px] text-ink-900 outline-none transition placeholder:text-ink-400 focus-visible:border-brand-orange focus-visible:ring-4 focus-visible:ring-brand-orange/20"
          placeholder="请输入口令"
          required
        />
      </div>
      {error ? (
        <p
          role="alert"
          className="rounded-control border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[13px] leading-relaxed text-rose-700"
        >
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={!ready || loading}
        className="flex h-[54px] w-full items-center justify-center rounded-control bg-brand-orange text-[15px] font-semibold text-white shadow-cta transition hover:bg-brand-orange-dark focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-orange/30 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60"
      >
        {loading ? '登录中…' : '登录'}
      </button>
    </form>
  );
}
