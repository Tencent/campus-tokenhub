import { describe, expect, it } from 'vitest';
import { buildActivityViews } from '@/lib/activities/overview';
import { creditModelGrant } from '@/lib/activities/claims';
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

const modelWalletActivity: TokenActivityConfig = {
  ...walletActivity,
  id: 'model-wallet',
  grantMode: 'wallet',
  modelIds: ['deepseek-v3.2'],
};

describe('normalizeActivity 发放方式与适用模型', () => {
  it('缺省按永久额度且不限模型', () => {
    const activity = normalizeActivity({ ...walletActivity });
    // 缺省不落字段：与历史配置逐字段一致
    expect(activity.grantMode).toBeUndefined();
    expect(activity.modelIds).toBeUndefined();
  });

  it('永久额度也允许限定模型', () => {
    const activity = normalizeActivity({ ...walletActivity, modelIds: ['glm-4'] });
    expect(activity.grantMode).toBeUndefined();
    expect(activity.modelIds).toEqual(['glm-4']);
  });

  it('按模型每日赠送允许留空表示不限模型', () => {
    const activity = normalizeActivity({ ...walletActivity, grantMode: 'modelDaily' });
    expect(activity.grantMode).toBe('modelDaily');
    expect(activity.modelIds).toBeUndefined();
  });

  it('模型去重并去空白', () => {
    const activity = normalizeActivity({
      ...walletActivity,
      grantMode: 'modelDaily',
      modelIds: [' deepseek-v3.2 ', 'deepseek-v3.2', 'glm-4'],
    });
    expect(activity.modelIds).toEqual(['deepseek-v3.2', 'glm-4']);
  });
});

describe('creditModelGrant', () => {
  it('每日赠送带 kind=daily 与模型范围', async () => {
    const client = fakeClient(() => wrap({ status: 'applied' }));
    const result = await creditModelGrant('user-1', modelDailyActivity, 'daily', now, client);

    expect(result.status).toBe('applied');
    expect(result.balanceYuan).toBeNull();
    expect(client.calls[0].path).toBe('/api/admin/users/user-1/model-grants');
    expect(client.calls[0].request?.body).toMatchObject({
      amount: 5,
      kind: 'daily',
      model_ids: ['deepseek-v3.2', 'glm-4'],
      external_ref: claimExternalRef('model-daily', 'user-1', 'daily', now),
    });
  });

  it('限定模型的永久额度带 kind=permanent', async () => {
    const client = fakeClient(() => wrap({ status: 'applied' }));
    await creditModelGrant('user-1', modelWalletActivity, 'permanent', now, client);

    expect(client.calls[0].request?.body).toMatchObject({
      kind: 'permanent',
      model_ids: ['deepseek-v3.2'],
    });
  });

  it('不限模型的每日赠送传空数组', async () => {
    const client = fakeClient(() => wrap({ status: 'applied' }));
    const activity: TokenActivityConfig = {
      ...walletActivity,
      id: 'daily-all',
      grantMode: 'modelDaily',
    };
    await creditModelGrant('user-1', activity, 'daily', now, client);

    expect(client.calls[0].request?.body).toMatchObject({ kind: 'daily', model_ids: [] });
  });

  it('重复领取返回 duplicate', async () => {
    const client = fakeClient(() => wrap({ status: 'duplicate' }));
    await expect(creditModelGrant('user-1', modelDailyActivity, 'daily', now, client)).resolves.toEqual({
      status: 'duplicate',
      balanceYuan: null,
    });
  });

  it('非 Postgres 部署（501）转成可读错误', async () => {
    const client = fakeClient(() => new GatewayError('unsupported', 501, 'model_grant_unsupported'));
    await expect(creditModelGrant('user-1', modelDailyActivity, 'daily', now, client)).rejects.toMatchObject({
      code: 'model_grant_unsupported',
      status: 501,
    });
  });

  it('未知状态视为失败', async () => {
    const client = fakeClient(() => wrap({}));
    await expect(creditModelGrant('user-1', modelDailyActivity, 'daily', now, client)).rejects.toThrowError();
  });
});

describe('buildActivityViews 模型范围', () => {
  it('两种发放方式都带出模型列表', () => {
    const views = buildActivityViews(
      [walletActivity, modelDailyActivity, modelWalletActivity],
      new Set(),
      'user-1',
      now
    );

    expect(views[0]).toMatchObject({ grantMode: 'wallet', modelIds: [] });
    expect(views[1]).toMatchObject({ grantMode: 'modelDaily', modelIds: ['deepseek-v3.2', 'glm-4'] });
    expect(views[2]).toMatchObject({ grantMode: 'wallet', modelIds: ['deepseek-v3.2'] });
  });
});
