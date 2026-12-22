'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AdminDialog } from '@/components/admin-dialog';
import { adminApiPath } from '@/lib/admin-browser-path';
import { readApiJson } from '@/lib/api-json';
import {
  DEFAULT_SCRAM_ITERATIONS,
  deriveVerifier,
} from '@/lib/local-auth/scram-client';

type DepartmentNode = {
  id: string;
  name: string;
  path: string;
  children: DepartmentNode[];
};

type Option = { id: string; label: string };

type CredentialsInfo = { exists: boolean; username?: string };

function flatten(nodes: DepartmentNode[], depth = 0): Option[] {
  const options: Option[] = [];
  for (const node of nodes) {
    options.push({ id: node.id, label: `${'　'.repeat(depth)}${node.name}` });
    options.push(...flatten(node.children, depth + 1));
  }
  return options;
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

function validatePassword(password: string): 'length' | 'classes' | null {
  if (password.length < 8 || password.length > 128) return 'length';
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (classes < 2) return 'classes';
  return null;
}

export function UserLocalAccountPanel({ userId }: { userId: string }) {
  const t = useTranslations('users');
  const tCommon = useTranslations('common');
  const [options, setOptions] = useState<Option[]>([]);
  const [departmentId, setDepartmentId] = useState('');
  const [username, setUsername] = useState('');
  const [accountInput, setAccountInput] = useState('');
  // null = 弹窗关闭；reset 只重置口令，create 顺带开通本地账号并设置账号名
  const [dialogMode, setDialogMode] = useState<'reset' | 'create' | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  // null = 还在探测，或探测失败；false 表示纯 SSO 用户，没有本地凭据，口令无法重置
  const [hasCredentials, setHasCredentials] = useState<boolean | null>(null);

  const load = useCallback(async () => {
    try {
      const [treeResponse, currentResponse, credentialsResponse] = await Promise.all([
        fetch(adminApiPath('/api/admin/departments')),
        fetch(adminApiPath(`/api/admin/users/${encodeURIComponent(userId)}/department`)),
        fetch(adminApiPath(`/api/admin/users/${encodeURIComponent(userId)}/credentials`)),
      ]);
      const tree = await readApiJson<DepartmentNode[]>(treeResponse);
      const current = await readApiJson<{ departmentId: string } | null>(currentResponse);
      const credentials = await readApiJson<CredentialsInfo | null>(credentialsResponse);
      setOptions(tree.data ? flatten(tree.data) : []);
      setDepartmentId(current.data?.departmentId ?? '');
      setHasCredentials(credentials.data ? credentials.data.exists : null);
      setUsername(credentials.data?.username ?? '');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '加载部门失败');
    }
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveDepartment = async () => {
    if (!departmentId) return;
    setBusy('department');
    setError('');
    setMessage('');
    try {
      const response = await fetch(adminApiPath(`/api/admin/users/${encodeURIComponent(userId)}/department`), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ department_id: departmentId }),
      });
      const data = await readApiJson<unknown>(response);
      if (!response.ok || !data.success) throw new Error(data.message || '保存失败');
      setMessage(t('saveDepartment'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败');
    } finally {
      setBusy('');
    }
  };

  const openCredentialsDialog = () => {
    setDialogMode(hasCredentials ? 'reset' : 'create');
    setAccountInput(username);
    setDialogError('');
    setNewPassword('');
    setConfirm('');
    setShowNewPassword(false);
    setShowConfirm(false);
    setMessage('');
    setError('');
  };

  const closeCredentialsDialog = () => {
    if (busy === 'password') return;
    setDialogMode(null);
    setDialogError('');
    setShowNewPassword(false);
    setShowConfirm(false);
  };

  const submitCredentials = async () => {
    setDialogError('');
    const creating = dialogMode === 'create';
    const account = accountInput.trim();
    if (creating && !/^[a-z0-9._@-]{1,64}$/i.test(account)) {
      return setDialogError(t('accountInvalid'));
    }
    const policy = validatePassword(newPassword);
    if (policy === 'length') return setDialogError(t('passwordLengthError'));
    if (policy === 'classes') return setDialogError(t('passwordClassesError'));
    if (newPassword !== confirm) return setDialogError(t('passwordMismatch'));
    setBusy('password');
    try {
      const verifier = await deriveVerifier({
        password: newPassword,
        iterations: DEFAULT_SCRAM_ITERATIONS,
      });
      const response = await fetch(
        adminApiPath(`/api/admin/users/${encodeURIComponent(userId)}/credentials`),
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(creating ? { verifier, username: account } : { verifier }),
        }
      );
      const data = await readApiJson<unknown>(response);
      if (!response.ok || !data.success) throw new Error(data.message || (creating ? '配置失败' : '重置失败'));
      if (creating) {
        setUsername(account.toLowerCase());
        setHasCredentials(true);
      }
      setMessage(creating ? t('configureAccountDone') : t('resetPasswordDone'));
      setNewPassword('');
      setConfirm('');
      setShowNewPassword(false);
      setShowConfirm(false);
      setDialogMode(null);
    } catch (cause) {
      setDialogError(cause instanceof Error ? cause.message : '重置失败');
    } finally {
      setBusy('');
    }
  };

  const credentialsMissing = hasCredentials === false;

  return (
    <section className="mb-5 rounded-xl border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-medium text-gray-900">{t('localAccount')}</h2>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <div>
          <label htmlFor="user-department" className="mb-1 block text-xs text-gray-500">
            {t('department')}
          </label>
          <div className="flex gap-2">
            <select
              id="user-department"
              value={departmentId}
              onChange={(event) => setDepartmentId(event.target.value)}
              className="h-9 min-w-0 flex-1 rounded-md border border-gray-300 px-2 text-sm"
            >
              {/* 部门必填：没有归属时只显示占位，不提供可选的「未分配」 */}
              {departmentId ? null : (
                <option value="" disabled>
                  {t('noDepartment')}
                </option>
              )}
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={saveDepartment}
              disabled={!departmentId || busy !== ''}
              className="h-9 rounded-md bg-gray-900 px-3 text-xs text-white disabled:opacity-50"
            >
              {busy === 'department' ? '保存中…' : tCommon('save')}
            </button>
          </div>
        </div>
        <div>
          <span className="mb-1 block text-xs text-gray-500">{t('loginAccount')}</span>
          <div className="flex gap-2">
            <div className="flex h-9 min-w-0 flex-1 items-center rounded-md border border-gray-200 bg-gray-50 px-2">
              <span className="truncate text-sm text-gray-800">
                {username || (credentialsMissing ? t('noLocalAccount') : '—')}
              </span>
            </div>
            <button
              type="button"
              onClick={openCredentialsDialog}
              disabled={busy !== '' || hasCredentials === null}
              className="h-9 shrink-0 rounded-md border border-gray-300 px-3 text-xs text-gray-700 disabled:opacity-50"
            >
              {credentialsMissing ? t('configureAccount') : t('resetPassword')}
            </button>
          </div>
        </div>
      </div>
      {message ? <p className="mt-2 text-xs text-emerald-700">{message}</p> : null}
      {error ? <p className="mt-2 text-xs text-red-600">{error}</p> : null}
      <AdminDialog
        open={dialogMode !== null}
        size="md"
        title={dialogMode === 'create' ? t('configureAccount') : t('resetPassword')}
        hint={
          dialogMode === 'create'
            ? t('configureAccountHint')
            : username
              ? `${t('loginAccount')}：${username}`
              : undefined
        }
        busy={busy === 'password'}
        onClose={closeCredentialsDialog}
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={closeCredentialsDialog}
              disabled={busy === 'password'}
              className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm text-gray-700 disabled:opacity-40"
            >
              {tCommon('cancel')}
            </button>
            <button
              type="button"
              onClick={submitCredentials}
              disabled={
                !newPassword || !confirm || (dialogMode === 'create' && !accountInput.trim()) || busy !== ''
              }
              className="rounded-lg bg-gray-900 px-4 py-2 text-sm text-white disabled:opacity-50"
            >
              {busy === 'password'
                ? '提交中…'
                : dialogMode === 'create'
                  ? t('configureAccount')
                  : t('resetPassword')}
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          {dialogMode === 'create' ? (
            <div>
              <label htmlFor="user-login-account" className="mb-1 block text-xs text-gray-500">
                {t('loginAccount')}
              </label>
              <input
                id="user-login-account"
                type="text"
                value={accountInput}
                onChange={(event) => setAccountInput(event.target.value)}
                placeholder={t('accountPlaceholder')}
                className="h-9 w-full rounded-md border border-gray-300 px-2 text-sm"
                autoComplete="off"
                disabled={busy === 'password'}
              />
            </div>
          ) : null}
          <div>
            <label htmlFor="user-new-password" className="mb-1 block text-xs text-gray-500">
              {t('newPassword')}
            </label>
            <div className="relative">
              <input
                id="user-new-password"
                type={showNewPassword ? 'text' : 'password'}
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                className="h-9 w-full rounded-md border border-gray-300 pl-2 pr-9 text-sm"
                autoComplete="new-password"
                disabled={busy === 'password'}
              />
              <button
                type="button"
                onClick={() => setShowNewPassword((next) => !next)}
                aria-label={showNewPassword ? t('hidePassword') : t('showPassword')}
                aria-pressed={showNewPassword}
                title={showNewPassword ? t('hidePassword') : t('showPassword')}
                className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-gray-400 transition hover:bg-gray-100 hover:text-gray-700"
              >
                <IconEye hidden={showNewPassword} />
              </button>
            </div>
            <p className="mt-1 text-xs text-gray-500">{t('passwordHint')}</p>
          </div>
          <div>
            <label htmlFor="user-confirm-password" className="mb-1 block text-xs text-gray-500">
              {t('confirmPassword')}
            </label>
            <div className="relative">
              <input
                id="user-confirm-password"
                type={showConfirm ? 'text' : 'password'}
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                className="h-9 w-full rounded-md border border-gray-300 pl-2 pr-9 text-sm"
                autoComplete="new-password"
                disabled={busy === 'password'}
              />
              <button
                type="button"
                onClick={() => setShowConfirm((next) => !next)}
                aria-label={showConfirm ? t('hidePassword') : t('showPassword')}
                aria-pressed={showConfirm}
                title={showConfirm ? t('hidePassword') : t('showPassword')}
                className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-gray-400 transition hover:bg-gray-100 hover:text-gray-700"
              >
                <IconEye hidden={showConfirm} />
              </button>
            </div>
          </div>
          {dialogError ? <p className="text-xs text-red-600">{dialogError}</p> : null}
        </div>
      </AdminDialog>
    </section>
  );
}
