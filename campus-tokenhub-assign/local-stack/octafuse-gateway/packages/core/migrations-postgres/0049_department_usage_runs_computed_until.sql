-- 部门用量任务记录本次汇总覆盖到的窗口上界（Postgres-only）
--
-- Modified by the campus-tokenhub project (Tencent), 2026-12-23.
-- This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
--
-- 为什么需要这一列：
-- - 手动「刷新今日数据」只汇总到刷新那一刻（当天窗口上界 = now），但 `department_usage_runs.status`
--   同样写成 `success`；
-- - 次日 02:00 的定时任务原先只看 `status === 'success'` 就跳过，于是刷新时刻之后产生的请求
--   永远进不了日表（12-22 手动刷新只算到 947 条、全天实际 1313 条就是这个原因）；
-- - 记下每次汇总实际覆盖到的窗口上界后，定时任务只在「已覆盖到当天结束」时才跳过，
--   只算了一部分的日子会被自动按完整窗口重算（重算先删后写，幂等安全）。
--
-- 存量行保持 NULL：按「未覆盖完整窗口」处理，升级后首次定时任务会把昨天与最近 7 天
-- 按完整窗口各重算一次，顺带补齐历史尾差。

SET search_path TO octafuse_gateway;
ALTER TABLE department_usage_runs ADD COLUMN IF NOT EXISTS computed_until TIMESTAMPTZ;
