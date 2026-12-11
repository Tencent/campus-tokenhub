-- 部门、本地账号与部门用量（Postgres-only）
--
-- Modified by the campus-tokenhub project (Tencent), 2026-12-09.
-- This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
--
-- 设计要点：
-- - 部门树单根：根节点 id='root'、path=''，名称由管理员在通讯录里维护；
-- - 本地账号只存 SCRAM verifier，不存明文/可逆密文；
-- - 部门用量按 department_id + day 汇总，接口只读该表；
-- - 这三组表只在 Postgres 部署启用，不进入 D1 / MySQL 迁移链。

CREATE TABLE IF NOT EXISTS departments (
  id          TEXT PRIMARY KEY,
  parent_id   TEXT REFERENCES departments(id) ON DELETE RESTRICT,
  name        TEXT NOT NULL,
  path        TEXT NOT NULL UNIQUE,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_departments_parent ON departments(parent_id);

-- 同一父节点下不允许同名；根节点 parent_id 为 NULL，用空串参与唯一键
CREATE UNIQUE INDEX IF NOT EXISTS uq_departments_parent_name
  ON departments (COALESCE(parent_id, ''), name);

CREATE TABLE IF NOT EXISTS local_user_credentials (
  user_id              TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  username             TEXT NOT NULL UNIQUE,
  scram_salt           TEXT NOT NULL,
  scram_iterations     INTEGER NOT NULL,
  scram_stored_key     TEXT NOT NULL,
  scram_server_key     TEXT NOT NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
  password_updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_local_user_credentials_username
  ON local_user_credentials(username);

CREATE TABLE IF NOT EXISTS user_departments (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  department_id TEXT NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  source        TEXT NOT NULL DEFAULT 'admin'
                CHECK (source IN ('local', 'sso', 'admin')),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_departments_department
  ON user_departments(department_id);

-- 部门 × 天汇总。department_id 不建外键：允许 '__unassigned__' 与已删除部门的历史行。
CREATE TABLE IF NOT EXISTS department_usage_daily (
  day             DATE NOT NULL,
  department_id   TEXT NOT NULL,
  department_path TEXT NOT NULL DEFAULT '',
  requests        BIGINT NOT NULL DEFAULT 0,
  input_tokens    BIGINT NOT NULL DEFAULT 0,
  output_tokens   BIGINT NOT NULL DEFAULT 0,
  charged_cost    NUMERIC(18, 6) NOT NULL DEFAULT 0,
  success_count   BIGINT NOT NULL DEFAULT 0,
  total_count     BIGINT NOT NULL DEFAULT 0,
  active_users    INTEGER NOT NULL DEFAULT 0,
  computed_until  TIMESTAMPTZ NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (day, department_id)
);

CREATE INDEX IF NOT EXISTS idx_department_usage_daily_dept_day
  ON department_usage_daily(department_id, day);

-- 每日汇总任务状态：定时任务与手动刷新共用；day 唯一，天然限制一天一个任务。
CREATE TABLE IF NOT EXISTS department_usage_runs (
  day            DATE PRIMARY KEY,
  status         TEXT NOT NULL CHECK (status IN ('running', 'success', 'failed')),
  trigger_source TEXT NOT NULL CHECK (trigger_source IN ('schedule', 'manual')),
  requested_by   TEXT,
  started_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at    TIMESTAMPTZ,
  error          TEXT,
  attempts       INTEGER NOT NULL DEFAULT 1
);

INSERT INTO departments (id, parent_id, name, path, sort_order)
VALUES ('root', NULL, '学校', '', 0)
ON CONFLICT (id) DO NOTHING;

-- 存量用户回填到根部门；已有归属的不覆盖。
INSERT INTO user_departments (user_id, department_id, source)
SELECT id, 'root', 'admin' FROM users
ON CONFLICT (user_id) DO NOTHING;
