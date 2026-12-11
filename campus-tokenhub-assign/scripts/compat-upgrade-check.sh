#!/usr/bin/env bash
#
# 真实存量库升级兼容性演练。
#
# 把线上库（POSTGRES_DB）里的 portal_shared / portal_assign / portal_member 三个 schema
# 原样 dump 到独立库 compat_drill，再跑一遍启动迁移，验证：数据无损、序列推进、
# 二次启动零写入、旧 schema 改名备份。**不会修改线上库**。
#
# 用法：bash scripts/compat-upgrade-check.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/.env.dual"
CONTAINER="${PG_CONTAINER:-campus-tokenhub-both-postgres}"
DRILL="compat_drill"

if [ ! -f "$ENV_FILE" ]; then
  echo "缺少 $ENV_FILE" >&2
  exit 1
fi

get() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '\r'; }
DB_USER="$(get POSTGRES_USER)"
DB_PASS="$(get POSTGRES_PASSWORD)"
DB_NAME="$(get POSTGRES_DB)"
[ -n "$DB_USER" ] && [ -n "$DB_PASS" ] && [ -n "$DB_NAME" ] || {
  echo "POSTGRES_USER / POSTGRES_PASSWORD / POSTGRES_DB 未配置全" >&2
  exit 1
}

pg_run() {
  local db="$1"; shift
  docker exec -e PGPASSWORD="$DB_PASS" "$CONTAINER" psql -U "$DB_USER" -d "$db" -v ON_ERROR_STOP=1 "$@"
}

echo "== 1/4 创建演练库 $DRILL =="
pg_run postgres -c "DROP DATABASE IF EXISTS $DRILL WITH (FORCE)" >/dev/null
pg_run postgres -c "CREATE DATABASE $DRILL" >/dev/null

echo "== 2/4 从 $DB_NAME 复制三个旧 schema 到 $DRILL =="
docker exec -e PGPASSWORD="$DB_PASS" "$CONTAINER" \
  pg_dump -U "$DB_USER" -d "$DB_NAME" \
    --schema=portal_shared --schema=portal_assign --schema=portal_member \
    --no-owner --no-privileges \
  | docker exec -i -e PGPASSWORD="$DB_PASS" "$CONTAINER" \
      psql -U "$DB_USER" -d "$DRILL" -v ON_ERROR_STOP=1 -q >/dev/null

echo "== 3/4 在副本上执行启动迁移（vitest） =="
export COMPAT_DATABASE_URL="postgres://${DB_USER}:${DB_PASS}@127.0.0.1:5433/${DRILL}"
cd "$ROOT"
PATH=/opt/homebrew/bin:$PATH npx vitest run tests/db/schema-merge.compat.test.ts

echo "== 4/4 清理演练库 =="
pg_run postgres -c "DROP DATABASE IF EXISTS $DRILL WITH (FORCE)" >/dev/null
echo "✅ 兼容性演练通过（线上库未被修改）"
