import { redirect } from 'next/navigation';
import { getCurrentSession } from '@/lib/auth/current';
import { ChangePasswordForm } from '@/components/auth/ChangePasswordForm';

export const dynamic = 'force-dynamic';

export default async function AccountPasswordPage() {
  const session = await getCurrentSession();
  if (!session) redirect('/login?next=/account/password');
  return (
    <div className="mx-auto max-w-[520px] px-5 py-10">
      <div className="rounded-2xl border border-line bg-white p-8 shadow-sm">
        <h1 className="text-xl font-semibold text-ink-900">修改口令</h1>
        <p className="mt-2 text-sm text-ink-500">
          {session.pwd_change_required
            ? '首次登录需要修改初始口令后才能继续使用。'
            : '修改成功后会自动退出登录，请使用新口令重新登录；其它设备上的会话也会失效。'}
        </p>
        <div className="mt-6">
          <ChangePasswordForm />
        </div>
      </div>
    </div>
  );
}
