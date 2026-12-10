import { describe, expect, it } from 'vitest';
import { buildActivityViews } from '@/lib/activities/overview';
import {
  creditModelDailyGrant,
} from '@/lib/activities/claims';
import { claimExternalRef } from '@/lib/activities/rules';
import { normalizeActivity } from '@/lib/activities/store';
import type { TokenActivityConfig } from '@/lib/activities/types';
import { GatewayError } from '@/lib/gateway/client';
import { fakeClient, wrap } from '../helpers/fake-client';

const now = Date.parse('2026-12-10T02:00:00Z');

const walletActivity: TokenActivityConfig = {
  id: 'daily-recharge',
  title: '每日加油包',
  points: 500,
  summary: [],
  period: 'daily',
};

const modelDailyActivity: TokenActivityConfig = {
  ...walletActivity,
  id: 'model-daily',
  grantMode: 'modelDaily',
  modelIds: ['deepseek-v3.2', 'glm-4'],
};

describe('normalizeActivity 发放方式', () => {
  it('缺省按永久额度，且不保留模型范围', () => {
    const activity = normalizeActivity({ ...walletActivity });
    // 缺省不落字段：与历史配置逐字段一致
    expect(activity.grantMode).toBeUndefined();
    expect(activity.modelIds).toBeUndefined();
  });

  it('按模型每日赠送必须指定模型', () => {
    expect(() =>
      normalizeActivity({ ...walletActivity, grantMode: 'modelDaily', modelIds: [] })
    ).toThrowError(/适用模型/);
    expect(() =>
      normalizeActivity({ ...walletActivity, grantMode: 'modelDaily' })
    ).toThrowError(/适用模型/);
  });

  it('模型去重并去空白', () => {
    const activity = normalizeActivity({
      ...walletActivity,
      grantMode: 'modelDaily',
      modelIds: [' deepseek-v3.2 ', 'deepseek-v3.2', 'glm-4'],
    });
    expect(activity.modelIds).toEqual(['deepseek-v3.2', 'glm-4']);
  });

  it('永久额度模式带模型范围视为配置错误', () => {
    expect(() => normalizeActivity({ ...walletActivity, modelIds: ['glm-4'] })).toThrowError(/适用模型/);
  });
});

describe('creditModelDailyGrant', () => {
  it('调 model-grants 接口并带幂等键与模型范围', async () => {
    const client = fakeClient(() => wrap({ status: 'applied' }));
    const result = await creditModelDailyGrant('user-1', modelDailyActivity, now, client);

    expect(result.status).toBe('applied');
    expect(result.balanceYuan).toBeNull();
    expect(client.calls[0].path).toBe('/api/admin/users/user-1/model-grants');
    expect(client.calls[0].request?.body).toMatchObject({
      amount: 5,
      model_ids: ['deepseek-v3.2', 'glm-4'],
      external_ref: claimExternalRef('model-daily', 'user-1', 'daily', now),
    });
  });

  it('重复领取返回 duplicate', async () => {
    const client = fakeClient(() => wrap({ status: 'duplicate' }));
    await expect(creditModelDailyGrant('user-1', modelDailyActivity, now, client)).resolves.toEqual({
      status: 'duplicate',
      balanceYuan: null,
    });
  });

  it('非 Postgres 部署（501）转成可读错误', async () => {
    const client = fakeClient(
      () => new GatewayError('unsupported', 501, 'model_grant_unsupported')
    );
    await expect(creditModelDailyGrant('user-1', modelDailyActivity, now, client)).rejects.toMatchObject({
      code: 'model_grant_unsupported',
      status: 501,
    });
  });

  it('未知状态视为失败', async () => {
    const client = fakeClient(() => wrap({}));
    await expect(creditModelDailyGrant('user-1', modelDailyActivity, now, client)).rejects.toThrowError();
  });
});

describe('buildActivityViews 模型范围', () => {
  it('按模型赠送的活动在视图里带出模型列表', () => {
    const views = buildActivityViews([walletActivity, modelDailyActivity], new Set(), 'user-1', now);

    expect(views[0]).toMatchObject({ grantMode: 'wallet', modelIds: [] });
    expect(views[1]).toMatchObject({ grantMode: 'modelDaily', modelIds: ['deepseek-v3.2', 'glm-4'] });
  });
});
