-- users.name：网关用户的姓名字段（可空、无唯一约束）。
--
-- 改造前姓名只能从占位邮箱 `{姓名}.{school_id}-{user_id}@school.local` 反解，
-- 迁移/自愈都依赖这条隐式约定；本迁移加独立列，并一次性回填存量。
--
-- ADD COLUMN IF NOT EXISTS 是为了让本文件可重复执行（回滚重放 / 测试库校验幂等）：
-- 迁移框架本身按 schema_migrations 只跑一次，但设计文档要求的幂等验证是直接重跑 SQL。

ALTER TABLE users ADD COLUMN IF NOT EXISTS name TEXT;

-- 回填条件（四条缺一不可）：
--   1) name IS NULL —— 已有姓名不覆盖（人工改过的值优先）
--   2) email 属于占位域名 —— 真实邮箱（li.hua.2018-2022@corp.com）形状上也可能以
--      `.数字-数字` 结尾，不限定域名会把它误填成 `li.hua`
--   3) local part 以 `.数字-数字` 结尾 —— 只有这种形态前面才是姓名段
--   4) 整体不是纯 `数字-数字` —— 纯 ID 占位邮箱没有姓名可回填
--   5) 姓名段非空（排除 `.100-200@school.local` 这种）—— 否则每次重跑都会
--      「把 NULL 更新成 NULL」，让幂等校验永远看到非零影响行数
--
-- NULLIF 再兜一层：regexp_replace 理论上仍可能得到空串，空串非 NULL 会让后续的
-- 登录自愈与重跑都跳过该行，界面则显示空白。
UPDATE users
SET name = NULLIF(regexp_replace(split_part(email, '@', 1), '\.[0-9]+-[0-9]+$', ''), '')
WHERE name IS NULL
  AND email LIKE '%@school.local'
  AND split_part(email, '@', 1) ~ '\.[0-9]+-[0-9]+$'
  AND split_part(email, '@', 1) !~ '^[0-9]+-[0-9]+$'
  AND split_part(email, '@', 1) !~ '^\.[0-9]+-[0-9]+$';
