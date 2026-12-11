#!/usr/bin/env bash
#
# 真库升级演练：三 schema（portal_shared / portal_assign / portal_member）→ portal。
#
# 只操作独立库 `drill_merge`，绝不触碰运行中的 `octafuse` 库：
#   1. 重建 drill_merge，造三 schema 夹具（含旧表少列、同 sub 两条申请单、显式 id 埋点）
#   2. 通过 DRILL_DATABASE_URL 驱动 tests/db/schema-merge.drill.test.ts 执行真实迁移
#   3. 测试内断言：十表行数 / 序列推进 / marker / 二次启动零写入 / 备份改名 / 回滚
#   4. 退出前 dropdb drill_merge（即使失败也尝试）
#
# 连接信息只从 .env.dual 读取；口令仅经 PGPASSWORD 传给 psql，不写进脚本、不打印。

set -euo pipefail
export PATH="/opt/homebrew/bin:${PATH}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ROOT}/.env.dual"
DB_NAME="drill_merge"
PGHOST="${DRILL_PGHOST:-127.0.0.1}"
PGPORT="${DRILL_PGPORT:-5433}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "[drill] 缺少 ${ENV_FILE}（需要 POSTGRES_USER / POSTGRES_PASSWORD）" >&2
  exit 1
fi

# 只读 `KEY=value` 行；值里的引号去掉，不做任何 eval
read_env() {
  local key="$1" value
  value="$(awk -v k="$key" 'index($0, k "=") == 1 { sub("^" k "=", ""); print; exit }' "$ENV_FILE")"
  value="${value%$'\r'}"
  value="${value%\"}"; value="${value#\"}"
  value="${value%\'}"; value="${value#\'}"
  printf '%s' "$value"
}

PGUSER_VALUE="$(read_env POSTGRES_USER)"
PGPASS_VALUE="$(read_env POSTGRES_PASSWORD)"

if [[ -z "$PGUSER_VALUE" || -z "$PGPASS_VALUE" ]]; then
  echo "[drill] ${ENV_FILE} 缺少 POSTGRES_USER 或 POSTGRES_PASSWORD" >&2
  exit 1
fi

psql_drill() {
  PGPASSWORD="$PGPASS_VALUE" psql \
    -h "$PGHOST" -p "$PGPORT" -U "$PGUSER_VALUE" -d "$DB_NAME" \
    -v ON_ERROR_STOP=1 "$@"
}

drop_drill_db() {
  # 双保险：只允许删演练库
  if [[ "$DB_NAME" != "drill_merge" ]]; then
    echo "[drill] 拒绝删除非演练库：${DB_NAME}" >&2
    return 1
  fi
  PGPASSWORD="$PGPASS_VALUE" dropdb --if-exists \
    -h "$PGHOST" -p "$PGPORT" -U "$PGUSER_VALUE" "$DB_NAME" >/dev/null 2>&1 || true
}

cleanup() {
  drop_drill_db
  echo "[drill] 已清理 ${DB_NAME}"
}
trap cleanup EXIT

echo "[drill] 目标库 ${DB_NAME}（host=${PGHOST} port=${PGPORT} user=${PGUSER_VALUE}），不触碰 octafuse"

drop_drill_db
PGPASSWORD="$PGPASS_VALUE" createdb \
  -h "$PGHOST" -p "$PGPORT" -U "$PGUSER_VALUE" "$DB_NAME"
echo "[drill] 已创建 ${DB_NAME}"

# ---- 1. 旧 schema 夹具 -------------------------------------------------------
psql_drill -f - <<'SQL'
CREATE SCHEMA portal_shared;

CREATE TABLE portal_shared.admins (
  sub        text PRIMARY KEY,
  role       text NOT NULL DEFAULT 'portal_admin',
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO portal_shared.admins (sub, role) VALUES
  ('drill-admin-1', 'portal_admin'),
  ('drill-admin-2', 'portal_admin');

-- 旧表少列：没有 mode_assign_enabled / mode_member_enabled 等目标新增列
CREATE TABLE portal_shared.app_config (
  singleton   boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  school_name text
);
INSERT INTO portal_shared.app_config (singleton, school_name) VALUES (true, '演练学校');

CREATE TABLE portal_shared.login_events (
  id   bigserial PRIMARY KEY,
  site text,
  sub  text
);
INSERT INTO portal_shared.login_events (id, site, sub) VALUES
  (1, 'assign', 'drill-sub-1'),
  (2, 'member', 'drill-sub-2');

CREATE TABLE portal_shared.page_views (
  id   bigserial PRIMARY KEY,
  site text,
  sub  text,
  path text
);
INSERT INTO portal_shared.page_views (id, site, sub, path) VALUES
  (1, 'assign', 'drill-sub-1', '/overview'),
  (2, 'member', 'drill-sub-2', '/members');

CREATE SCHEMA portal_assign;
CREATE TABLE portal_assign.activity_configs (
  id          text PRIMARY KEY,
  title       text NOT NULL,
  points      integer NOT NULL,
  period      text NOT NULL,
  summary     jsonb NOT NULL DEFAULT '[]'::jsonb,
  badge       text,
  cta_label   text,
  starts_on   text,
  ends_on     text,
  weekdays    smallint[],
  closed_hint text,
  featured    boolean NOT NULL DEFAULT false,
  enabled     boolean NOT NULL DEFAULT true,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO portal_assign.activity_configs (id, title, points, period, summary)
VALUES ('drill-activity', '演练活动', 10, 'once', '["演练"]'::jsonb);

CREATE SCHEMA portal_member;
-- 列集与成员站 DDL 一致；目标表有大量 NOT NULL，迁移只复制列交集
CREATE TABLE portal_member.member_applications (
  id                      text PRIMARY KEY,
  applicant_sub           text NOT NULL,
  applicant_name          text NOT NULL,
  user_id                 integer NOT NULL,
  member_name             text NOT NULL,
  email                   text NOT NULL,
  country_code            text NOT NULL,
  phone                   text NOT NULL,
  department_path         text NOT NULL DEFAULT '',
  resolved_node_id        integer,
  resolved_node_path      text,
  remark                  text NOT NULL DEFAULT '',
  status                  text NOT NULL,
  uin                     text,
  error_code              text,
  error_message           text,
  tencent_request_id      text,
  review_note             text,
  reviewed_by             text,
  reviewed_at             text,
  provisioning_started_at text,
  last_attempt_at         text,
  revision                integer NOT NULL DEFAULT 0,
  events                  jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at              text NOT NULL,
  updated_at              text NOT NULL
);
-- 同一 applicant_sub、不同 id：验证二级唯一索引不会让迁移失败
INSERT INTO portal_member.member_applications
  (id, applicant_sub, applicant_name, user_id, member_name, email, country_code, phone, status, created_at, updated_at)
VALUES
  ('drill-app-1', 'drill-sub-1', '演练甲', 1001, '成员甲', 'a@example.test', '86', '13800000001',
   'pending', '2026-12-07T00:00:00Z', '2026-12-07T00:00:00Z'),
  ('drill-app-2', 'drill-sub-1', '演练乙', 1002, '成员乙', 'b@example.test', '86', '13800000002',
   'approved', '2026-12-07T01:00:00Z', '2026-12-07T02:00:00Z');
SQL

echo "[drill] 夹具就绪：admins=2 app_config=1 activity_configs=1 member_applications=2 login_events=2 page_views=2"

# ---- 2. 跑真实迁移（环境变量传连接串，不落盘） ------------------------------
urlencode() {
  node -e 'process.stdout.write(encodeURIComponent(process.argv[1] ?? ""))' "$1"
}

DRILL_DATABASE_URL="postgres://$(urlencode "$PGUSER_VALUE"):$(urlencode "$PGPASS_VALUE")@${PGHOST}:${PGPORT}/${DB_NAME}"

cd "$ROOT"
DRILL_DATABASE_URL="$DRILL_DATABASE_URL" \
  npx vitest run tests/db/schema-merge.drill.test.ts --reporter=verbose

# ---- 3. 回滚后的最终状态（测试已把备份 schema 改回原名） --------------------
echo "[drill] 回滚后核对："
psql_drill -At -c "
  SELECT 'portal 表数=' || count(*)
    FROM information_schema.tables
   WHERE table_schema = 'portal' AND table_type = 'BASE TABLE';"
psql_drill -At -c "
  SELECT 'portal.admins=' || (SELECT count(*) FROM portal.admins)
      || ' portal.member_applications=' || (SELECT count(*) FROM portal.member_applications)
      || ' portal.login_events=' || (SELECT count(*) FROM portal.login_events)
      || ' 旧 portal_shared.admins=' || (SELECT count(*) FROM portal_shared.admins);"

echo "[drill] 通过：迁移、序列、二次幂等、备份与回滚均已验证"
