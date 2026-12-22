/*
 * Modified by the campus-tokenhub project (Tencent), 2026-11-24.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickChangedUserFields, buildUserCreatePayload, type UserCreateDraft } from './user-detail-form';

test('profile edits do not overwrite budget and wallet usage loaded earlier', () => {
  const saved = { email: 'old@example.com', budget_spent: '2', wallet_spent: '3', wallet_granted: '10' };
  const current = { ...saved, email: 'new@example.com' };
  assert.deepEqual(
    pickChangedUserFields(
      { email: current.email, budget_spent: 2, wallet_spent: 3, wallet_granted: 10, reason: 'edit' },
      current,
      saved
    ),
    { email: 'new@example.com', reason: 'edit' }
  );
});

test('cycle edits preserve usage unless the spent field was explicitly edited', () => {
  const saved = { budget_period: 'none', budget_spent: '2' };
  assert.deepEqual(
    pickChangedUserFields(
      { budget_period: 'monthly', budget_spent: 0 },
      { budget_period: 'monthly', budget_spent: '0' },
      saved
    ),
    { reason: undefined, budget_period: 'monthly', budget_spent: 0, reset_budget: false }
  );
  assert.deepEqual(
    pickChangedUserFields(
      { budget_period: 'monthly', budget_spent: 2 },
      { ...saved, budget_period: 'monthly' },
      saved
    ),
    { reason: undefined, budget_period: 'monthly', reset_budget: false }
  );
});

test('clearing limits and removing all model multipliers sends explicit null', () => {
  const saved = {
    budget_max: '10',
    rateLimitRpm: '20',
    chargedCostFactorRows: [{ modelId: 'model', routeGroup: '*', factor: '0.5' }],
  };
  const current = { budget_max: '', rateLimitRpm: '', chargedCostFactorRows: [] };
  assert.deepEqual(
    pickChangedUserFields({ budget_max: null, rate_limit: null, charged_cost_factors: null }, current, saved),
    { reason: undefined, budget_max: null, rate_limit: null, charged_cost_factors: null }
  );
});

test('zero RPM and metadata replacement survive alongside a wallet correction', () => {
  const saved = { rateLimitRpm: '', metadata: '{}', wallet_granted: '10' };
  const current = { rateLimitRpm: '0', metadata: '{"team":"ops"}', wallet_granted: '15' };
  assert.deepEqual(
    pickChangedUserFields(
      { rate_limit: { rpm: 0 }, metadata_replace: current.metadata, wallet_granted: 15 },
      current,
      saved
    ),
    { reason: undefined, rate_limit: { rpm: 0 }, metadata_replace: current.metadata, wallet_granted: 15 }
  );
});

test('tpm-only edits also send rate_limit, and unchanged tpm stays silent', () => {
  const saved = { rateLimitRpm: '60', rateLimitTpm: '' };
  const current = { rateLimitRpm: '60', rateLimitTpm: '200000' };
  assert.deepEqual(
    pickChangedUserFields({ rate_limit: { rpm: 60, tpm: 200000 }, reason: 'edit' }, current, saved),
    { reason: 'edit', rate_limit: { rpm: 60, tpm: 200000 } }
  );
  // 两维都没变 → 不发 rate_limit
  assert.deepEqual(
    pickChangedUserFields(
      { rate_limit: { rpm: 60, tpm: 200000 }, reason: 'edit' },
      current,
      { ...current }
    ),
    { reason: 'edit' }
  );
});

test('blank metadata remains unchanged and equal multiplier drafts are omitted', () => {
  const saved = {
    metadata: '{}',
    chargedCostFactorRows: [{ modelId: 'model', routeGroup: '*', factor: '0.5' }],
  };
  const current = {
    metadata: '',
    chargedCostFactorRows: [{ modelId: 'model', routeGroup: '*', factor: '0.5' }],
  };
  assert.deepEqual(
    pickChangedUserFields({ charged_cost_factors: { model: 0.5 }, reason: 'edit' }, current, saved),
    {
      reason: 'edit',
    }
  );
});

const newUser: UserCreateDraft = {
  email: ' person@example.com ',
  external_system: '',
  external_user_id: '',
  budget_max: '',
  budget_base: '',
  budget_period: 'none',
  metadata: '',
};
test('user creation keeps unlimited quota and server-derived reset base semantics', () => {
  assert.deepEqual(buildUserCreatePayload(newUser), {
    email: 'person@example.com',
    external_system: null,
    external_user_id: null,
    budget_period: 'none',
    budget_max: null,
  });
  const result = buildUserCreatePayload({
    ...newUser,
    budget_max: '10.25',
    budget_base: '0',
    metadata: '{"plan":"trial"}',
  });
  assert.equal(result.budget_max, 10.25);
  assert.equal(result.budget_base, 0);
  assert.deepEqual(result.metadata, { plan: 'trial' });
});
test('user creation validates email and paired external identity', () => {
  assert.throws(() => buildUserCreatePayload({ ...newUser, email: '' }), /emailRequired/);
  assert.throws(() => buildUserCreatePayload({ ...newUser, email: 'not-an-email' }), /emailInvalid/);
  assert.throws(() => buildUserCreatePayload({ ...newUser, external_system: 'app' }), /externalPair/);
  assert.equal(
    buildUserCreatePayload({ ...newUser, external_system: ' app ', external_user_id: ' id ' })
      .external_user_id,
    'id'
  );
});
test('user creation rejects invalid financial values and non-object metadata before posting', () => {
  for (const budget_max of ['Infinity', 'NaN', '12oops'])
    assert.throws(() => buildUserCreatePayload({ ...newUser, budget_max }), /amountInvalid/);
  for (const metadata of ['{', '[]', 'null', '4', '"plan"'])
    assert.throws(() => buildUserCreatePayload({ ...newUser, metadata }), /metadataObject/);
});

test('姓名改动会进入 PATCH（否则后端只收到 reason，回 400）', () => {
  const saved = { email: 'a@example.com', name: '张亮' };
  assert.deepEqual(
    pickChangedUserFields(
      { email: 'a@example.com', name: '张 亮', reason: 'gwui:user-plan' },
      { email: 'a@example.com', name: '张 亮' },
      saved
    ),
    { reason: 'gwui:user-plan', name: '张 亮' }
  );
});

test('姓名清空（空串）也会进入 PATCH', () => {
  const saved = { email: 'a@example.com', name: '张亮' };
  assert.deepEqual(
    pickChangedUserFields(
      { email: 'a@example.com', name: null, reason: 'gwui:user-plan' },
      { email: 'a@example.com', name: '' },
      saved
    ),
    { reason: 'gwui:user-plan', name: null }
  );
});

test('姓名未变时不发该字段', () => {
  const saved = { email: 'a@example.com', name: '张亮' };
  assert.deepEqual(
    pickChangedUserFields(
      { email: 'a@example.com', name: '张亮', reason: 'gwui:user-plan' },
      { email: 'a@example.com', name: '张亮' },
      saved
    ),
    { reason: 'gwui:user-plan' }
  );
});

test('visible model edits send the array; unchanged lists stay silent', () => {
  const saved = { visibleModels: ['glm-5.3'] };
  const current = { visibleModels: ['glm-5.3', 'hy4'] };
  assert.deepEqual(
    pickChangedUserFields({ visible_models: ['glm-5.3', 'hy4'], reason: 'edit' }, current, saved),
    { reason: 'edit', visible_models: ['glm-5.3', 'hy4'] }
  );
  assert.deepEqual(
    pickChangedUserFields({ visible_models: ['glm-5.3'], reason: 'edit' }, saved, saved),
    { reason: 'edit' }
  );
  // 清空可见模型发 null（恢复不过滤）
  assert.deepEqual(
    pickChangedUserFields({ visible_models: null, reason: 'edit' }, { visibleModels: [] }, saved),
    { reason: 'edit', visible_models: null }
  );
});
