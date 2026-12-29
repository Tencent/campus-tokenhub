/**
 * 「当前为不限」的存量用户计数（只读）。
 *
 * 设置页「额度与限流」需要显示「N 个用户当前为不限」并提供需二次确认的显式应用动作，
 * 计数必须来自真实扫描：这些用户的图片 / 语音并发现状是「不限」（未配置 `maxConcurrency`
 * 且两个新维度都未设），自动回填会把并发强度静默收紧，所以只能由管理员显式确认后写入。
 *
 * 扫描要翻完所有用户页，代价与用户量成正比，因此由前端在打开该 tab 时按需拉取，
 * 不塞进设置页的 SSR 载荷（那会让每次打开设置页都扫一遍网关）。
 */

import { NextResponse } from 'next/server';
import { assertMethod, jsonError, requireSession } from '@/lib/api/guard';
import { requireSettingsAdmin } from '@/lib/config/settings-access';
import { countUnlimitedConcurrencyUsers } from '@/lib/gateway/user-defaults';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  try {
    assertMethod(request, ['GET']);
    const session = await requireSession(request);
    await requireSettingsAdmin(session);

    const counts = await countUnlimitedConcurrencyUsers();
    return NextResponse.json(counts, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
