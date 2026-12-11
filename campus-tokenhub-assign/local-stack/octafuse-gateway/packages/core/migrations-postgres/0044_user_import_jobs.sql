-- 用户批量导入任务（Postgres-only）
--
-- Modified by the campus-tokenhub project (Tencent), 2026-12-11.
-- This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
--
-- 设计要点：
-- - 一次上传 = 一条任务；`rows` 存逐行结果（含错误文案），支持反复下载结果与回看，
--   不依赖原始上传文件（文件本身不落盘）。
-- - **口令不落库**：`rows` 里没有 initial_password，导出结果的那个列固定为空，
--   避免管理台数据库里出现明文口令。
-- - 只在 Postgres 部署启用，不进入 D1 / MySQL 迁移链（与 departments / local_user_credentials 同口径）。
-- - 列表按时间倒序分页；明细最多 500 行，整块 JSONB 读写比值查表更简单。

CREATE TABLE IF NOT EXISTS user_import_jobs (
  id            TEXT PRIMARY KEY,
  file_name     TEXT NOT NULL DEFAULT '',
  actor_id      TEXT NOT NULL DEFAULT '',
  actor_name    TEXT,
  total_rows    INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  error_count   INTEGER NOT NULL DEFAULT 0,
  -- completed：全部成功；partial：有失败行；failed：全部失败
  status        TEXT NOT NULL DEFAULT 'completed',
  rows          JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_import_jobs_created_at
  ON user_import_jobs (created_at DESC);
