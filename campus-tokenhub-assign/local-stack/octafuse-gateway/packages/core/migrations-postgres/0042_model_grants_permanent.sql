-- 赠送池通用化：支持「永久 + 限定模型」
--
-- Modified by the campus-tokenhub project (Tencent), 2026-12-11.
-- This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
--
-- 0041 只做了「按模型每日赠送」，表名与字段都写死了 daily。现在两种发放方式都要支持
-- 限定模型：
-- - `kind='daily'`：`expires_at` = 业务日次日 00:00，当天有效；
-- - `kind='permanent'`：`expires_at IS NULL`，不过期，扣费时排在每日赠送之后、周期额度之前；
-- - `model_ids = []` 表示不限模型（等价于原来的钱包额度语义）。

ALTER TABLE IF EXISTS user_model_daily_grants RENAME TO user_model_grants;

ALTER TABLE user_model_grants ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'daily';

ALTER TABLE user_model_grants ALTER COLUMN expires_at DROP NOT NULL;

ALTER INDEX IF EXISTS uq_model_daily_grants_user_ref RENAME TO uq_model_grants_user_ref;

-- 查询从「按业务日」改成「按用户取全部有效赠送」，索引跟着换
DROP INDEX IF EXISTS idx_model_daily_grants_user_day;
CREATE INDEX IF NOT EXISTS idx_model_grants_user_kind ON user_model_grants (user_id, kind);
CREATE INDEX IF NOT EXISTS idx_model_grants_user_expires ON user_model_grants (user_id, expires_at);
