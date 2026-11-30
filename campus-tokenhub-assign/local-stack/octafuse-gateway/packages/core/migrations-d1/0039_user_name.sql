-- users.name：网关用户的姓名字段（可空、无唯一约束）。
-- 与 Postgres 版本同义；SQLite 没有 regexp_replace，
-- 存量回填不在 DML 里做——由开户自愈（POST /api/admin/users 空则补）与
-- `scripts/db/backfill-user-name.mjs` 兜住。

ALTER TABLE users ADD COLUMN name TEXT NULL;
