-- 部门用量的「按天活跃用户」明细（Postgres-only）
--
-- Modified by the campus-tokenhub project (Tencent), 2026-12-14.
-- This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
--
-- 为什么单独一张表：
-- - `department_usage_daily.active_users` 只是「当天的人数」，区间统计把多天相加会把
--   同一个用户重复计成多次（7 天都活跃的人会被算成 7 人）；
-- - 接口要的是「区间内活跃用户数」，必须能按区间去重，而日表里没有用户维度；
-- - 所以按 (day, department_id, user_id) 存一份明细，区间查询直接 COUNT(DISTINCT user_id)。
--
-- 汇总任务与 `department_usage_daily` 在同一个事务里先删后写，保证幂等。
-- 历史日期在本次升级前没有明细，接口会退回按天相加（旧口径），需要「重算历史」补齐。

CREATE TABLE IF NOT EXISTS department_usage_daily_users (
  day           DATE NOT NULL,
  department_id TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  PRIMARY KEY (day, department_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_department_usage_daily_users_dept_day
  ON department_usage_daily_users(department_id, day);
