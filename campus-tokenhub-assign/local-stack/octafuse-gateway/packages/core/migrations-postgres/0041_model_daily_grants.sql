-- 按模型每日赠送池（Postgres-only）
--
-- Modified by the campus-tokenhub project (Tencent), 2026-12-10.
-- This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
--
-- 设计要点：
-- - 一条记录 = 用户 × 业务日 × 一组模型 × 一笔金额；同一活动的多个模型共享这笔钱；
-- - `expires_at` 是绝对时间（业务日次日 00:00），判定用请求发起时刻而不是记账时刻；
-- - `(user_id, external_ref)` 唯一：门户领取重放只落一条，与 wallet_credit 的判重口径一致；
-- - 扣减必须条件更新（`spent + x <= granted`），并发下不允许透支；
-- - 只在 Postgres 部署启用，不进入 D1 / MySQL 迁移链（与 request_content 同口径）。

CREATE TABLE IF NOT EXISTS user_model_daily_grants (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_day  TEXT NOT NULL,
  model_ids     JSONB NOT NULL DEFAULT '[]'::jsonb,
  granted       NUMERIC(18,6) NOT NULL DEFAULT 0,
  spent         NUMERIC(18,6) NOT NULL DEFAULT 0,
  expires_at    TIMESTAMPTZ NOT NULL,
  external_ref  TEXT NOT NULL,
  reason        TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_model_daily_grants_user_ref
  ON user_model_daily_grants (user_id, external_ref);

CREATE INDEX IF NOT EXISTS idx_model_daily_grants_user_day
  ON user_model_daily_grants (user_id, business_day);

ALTER TABLE api_key_request_logs
  ADD COLUMN IF NOT EXISTS charged_grant_cost NUMERIC(18,6) NOT NULL DEFAULT 0;
