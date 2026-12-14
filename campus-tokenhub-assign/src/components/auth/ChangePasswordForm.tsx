'use client';

import { useState } from 'react';
import { appPath } from '@/lib/paths';
import {
  DEFAULT_SCRAM_ITERATIONS,
  buildClientFinalWithoutProof,
  computeClientProof,
  deriveVerifier,
  randomNonce,
} from '@/lib/auth/scram-client';

function validateNewPassword(password: string): string | null {
  if (password.length < 8 || password.length > 128) return '新口令长度必须在 8–128 之间';
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (classes < 2) return '新口令至少包含两类字符';
  return null;
}

export function ChangePasswordForm() {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    setError('');
    const policyError = validateNewPassword(newPassword);
    if (policyError) return setError(policyError);
    if (newPassword !== confirm) return setError('两次输入的新口令不一致');
    if (newPassword === oldPassword) return setError('新口令不能与旧口令相同');
    setLoading(true);
    try {
      if (!globalThis.crypto?.subtle) throw new Error('当前浏览器不支持安全改密所需的 Web Crypto');
      const nonce = randomNonce(24);
      const challengeResponse = await fetch(appPath('/api/portal/account/password/challenge'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_nonce: nonce }),
      });
      const challenge = (await challengeResponse.json()) as {
        success?: boolean;
        message?: string;
        username?: string;
        state?: string;
        serverFirst?: string;
        salt?: string;
        iterations?: number;
      };
      if (!challengeResponse.ok || !challenge.success || !challenge.username || !challenge.state || !challenge.serverFirst || !challenge.salt) {
        throw new Error(challenge.message || '改密失败');
      }
      const nonceMatch = /r=([^,]+)/.exec(challenge.serverFirst);
      if (!nonceMatch) throw new Error('服务端挑战格式不正确');
      const clientFirstBare = `n=${challenge.username},r=${nonce}`;
      const clientFinal = buildClientFinalWithoutProof(nonceMatch[1]);
      const proof = await computeClientProof({
        password: oldPassword,
        salt: challenge.salt,
        iterations: Number(challenge.iterations),
        clientFirstBare,
        serverFirst: challenge.serverFirst,
        clientFinalWithoutProof: clientFinal,
      });
      const verifier = await deriveVerifier({
        password: newPassword,
        iterations: DEFAULT_SCRAM_ITERATIONS,
      });
      const response = await fetch(appPath('/api/portal/account/password'), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          state: challenge.state,
          client_final: clientFinal,
          proof,
          verifier,
        }),
      });
      const result = (await response.json()) as { success?: boolean; message?: string };
      if (!response.ok || !result.success) throw new Error(result.message || '改密失败');
      // 改密成功后服务端已吊销会话并清掉 Cookie，这里回到登录页用新密码重新登录
      window.location.assign(appPath('/login?error=password_changed'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '改密失败');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label htmlFor="old-password" className="mb-1.5 block text-sm font-medium text-ink-900">旧口令</label>
        <input id="old-password" type="password" value={oldPassword} onChange={(e) => setOldPassword(e.target.value)}
          className="h-11 w-full rounded-[10px] border border-line px-3 text-sm" autoComplete="current-password" required />
      </div>
      <div>
        <label htmlFor="new-password" className="mb-1.5 block text-sm font-medium text-ink-900">新口令</label>
        <input id="new-password" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)}
          className="h-11 w-full rounded-[10px] border border-line px-3 text-sm" autoComplete="new-password" required />
        <p className="mt-1 text-xs text-ink-500">8–128 个字符，至少包含两类字符</p>
      </div>
      <div>
        <label htmlFor="confirm-password" className="mb-1.5 block text-sm font-medium text-ink-900">确认新口令</label>
        <input id="confirm-password" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)}
          className="h-11 w-full rounded-[10px] border border-line px-3 text-sm" autoComplete="new-password" required />
      </div>
      {error ? <p role="alert" className="rounded-[8px] bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      <button type="submit" disabled={loading}
        className="h-11 w-full rounded-[10px] bg-brand-orange text-sm font-semibold text-white disabled:opacity-60">
        {loading ? '提交中…' : '修改口令'}
      </button>
    </form>
  );
}
