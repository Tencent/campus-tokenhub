import { redirect } from 'next/navigation';
import { getCurrentSession } from '@/lib/auth/current';
import { ChangePasswordForm } from '@/components/auth/ChangePasswordForm';
import { displayUserName } from '@/lib/portal/display-user';

export const dynamic = 'force-dynamic';

function IconLockBadge() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <rect x="4" y="9" width="12" height="8" rx="1.8" stroke="currentColor" strokeWidth="1.7" />
      <path d="M7 9V6.8a3 3 0 016 0V9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export default async function AccountPasswordPage() {
  const session = await getCurrentSession();
  if (!session) redirect('/login?next=/account/password');
  const forced = session.pwd_change_required === true;
  const displayName = displayUserName(session) || '未命名';

  return (
    <div className="mx-auto w-full max-w-[520px]">
      <div className="rounded-card border border-line bg-white p-6 shadow-card sm:p-8">
        <div className="flex items-start gap-3.5">
          <span
            aria-hidden
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-orange-soft text-[#2557D6]"
          >
            <IconLockBadge />
          </span>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-ink-900">修改口令</h1>
            <p className="mt-1 text-sm leading-relaxed text-ink-500">
              {forced
                ? '首次登录需要修改初始口令后才能继续使用。'
                : '修改成功后会自动退出登录，请使用新口令重新登录；其它设备上的会话也会失效。'}
            </p>
          </div>
        </div>

        {forced ? (
          <div className="mt-5 flex items-start gap-2 rounded-control border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[13px] leading-relaxed text-amber-800">
            <span className="mt-0.5 shrink-0">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
                <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.6" />
                <path d="M8 4.9v3.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                <circle cx="8" cy="11" r="0.9" fill="currentColor" />
              </svg>
            </span>
            <span>为了账号安全，请先设置一个新口令；修改后会自动退出，需要用新口令重新登录。</span>
          </div>
        ) : null}

        {/* 当前账号：避免在多个账号间切换时改错人 */}
        <div className="mt-5 flex items-center gap-2.5 rounded-control border border-line bg-cream px-3 py-2.5">
          <span
            aria-hidden
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-[13px] font-semibold text-[#2557D6]"
          >
            {displayName.trim().charAt(0).toUpperCase() || '?'}
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium leading-tight text-ink-900" title={displayName}>
              {displayName}
            </div>
            <div className="mt-0.5 truncate text-[11px] leading-4 text-ink-500" title={session.sub}>
              {session.sub}
            </div>
          </div>
          <span className="shrink-0 rounded-full border border-line bg-white px-2 py-0.5 text-[11px] text-ink-500">
            当前账号
          </span>
        </div>

        <div className="mt-6">
          <ChangePasswordForm />
        </div>
      </div>
    </div>
  );
}
