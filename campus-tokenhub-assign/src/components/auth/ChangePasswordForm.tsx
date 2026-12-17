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

function lengthOk(password: string): boolean {
  return password.length >= 8 && password.length <= 128;
}

function classesOk(password: string): boolean {
  return [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length >= 2;
}

function IconEye({ hidden }: { hidden: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8" r="1.9" stroke="currentColor" strokeWidth="1.6" />
      {hidden ? (
        <path d="M2.6 2.6L13.4 13.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      ) : null}
    </svg>
  );
}

function IconAlert() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.6" />
      <path d="M8 4.9v3.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="8" cy="11" r="0.9" fill="currentColor" />
    </svg>
  );
}

function IconCheck({ met }: { met: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden className="shrink-0">
      <circle cx="7" cy="7" r="5.6" stroke="currentColor" strokeWidth="1.4" />
      {met ? (
        <path d="M4.5 7.1l1.7 1.7 3.3-3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      ) : null}
    </svg>
  );
}

function Spinner() {
  return (
    <svg className="h-4 w-4 animate-spin" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.8" />
      <path d="M13.6 8A5.6 5.6 0 008 2.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function PasswordInput({
  id,
  label,
  value,
  onChange,
  placeholder,
  autoComplete,
  autoFocus,
  invalid,
  describedBy,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  autoComplete: string;
  autoFocus?: boolean;
  invalid?: boolean;
  describedBy?: string;
  children?: React.ReactNode;
}) {
  const [visible, setVisible] = useState(false);

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-ink-900">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          required
          className={`h-11 w-full rounded-control border bg-white pl-3 pr-11 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 focus:ring-2 ${
            invalid
              ? 'border-danger focus:border-danger focus:ring-danger/15'
              : 'border-line focus:border-brand-orange focus:ring-brand-orange/20'
          }`}
        />
        <button
          type="button"
          onClick={() => setVisible((next) => !next)}
          aria-label={visible ? `隐藏${label}` : `显示${label}`}
          aria-pressed={visible}
          title={visible ? '隐藏' : '显示'}
          className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-control text-ink-400 transition hover:bg-cream-100 hover:text-ink-700"
        >
          <IconEye hidden={visible} />
        </button>
      </div>
      {children}
    </div>
  );
}

export function ChangePasswordForm() {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const confirmMismatch = confirm.length > 0 && confirm !== newPassword;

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
    <form onSubmit={onSubmit} className="space-y-5">
      <PasswordInput
        id="old-password"
        label="旧口令"
        value={oldPassword}
        onChange={setOldPassword}
        placeholder="请输入当前口令"
        autoComplete="current-password"
        autoFocus
      />

      <PasswordInput
        id="new-password"
        label="新口令"
        value={newPassword}
        onChange={setNewPassword}
        placeholder="设置新口令"
        autoComplete="new-password"
        describedBy="new-password-rules"
      >
        <ul id="new-password-rules" className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
          <li className={`flex items-center gap-1.5 ${lengthOk(newPassword) ? 'text-success' : 'text-ink-500'}`}>
            <IconCheck met={lengthOk(newPassword)} />
            8–128 个字符
          </li>
          <li className={`flex items-center gap-1.5 ${classesOk(newPassword) ? 'text-success' : 'text-ink-500'}`}>
            <IconCheck met={classesOk(newPassword)} />
            至少两类字符（字母 / 数字 / 符号）
          </li>
        </ul>
      </PasswordInput>

      <PasswordInput
        id="confirm-password"
        label="确认新口令"
        value={confirm}
        onChange={setConfirm}
        placeholder="再次输入新口令"
        autoComplete="new-password"
        invalid={confirmMismatch}
        describedBy={confirmMismatch ? 'confirm-password-error' : undefined}
      >
        {confirmMismatch ? (
          <p id="confirm-password-error" className="mt-1.5 text-xs text-danger">
            两次输入的新口令不一致
          </p>
        ) : null}
      </PasswordInput>

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-control border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[13px] leading-relaxed text-rose-700"
        >
          <span className="mt-0.5 shrink-0">
            <IconAlert />
          </span>
          <span>{error}</span>
        </div>
      ) : null}

      <button
        type="submit"
        disabled={loading}
        className="flex h-11 w-full items-center justify-center gap-2 rounded-control bg-brand-orange text-sm font-semibold text-white transition hover:bg-brand-orange-dark disabled:cursor-not-allowed disabled:opacity-60"
      >
        {loading ? (
          <>
            <Spinner />
            提交中…
          </>
        ) : (
          '修改口令'
        )}
      </button>
    </form>
  );
}
