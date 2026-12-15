import { requireCurrentSession } from '@/lib/auth/current';

export default async function UnavailablePage() {
  await requireCurrentSession();
  return (
    <main className="mx-auto max-w-lg px-6 py-20 text-center">
      <h1 className="text-xl font-semibold">暂无可用服务</h1>
      <p className="mt-3 text-sm text-gray-600">学校配额暂未开放，请联系学校管理员。</p>
    </main>
  );
}
