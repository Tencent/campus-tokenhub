-- 全局默认路由策略改为 weighted_random（加权随机）
--
-- Modified by the campus-tokenhub project (Tencent), 2026-12-11.
-- This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
--
-- 背景：上游默认 `hash_affinity`（同一用户 / 模型 / 协议粘在同一家上游，抬高 prompt cache
-- 命中率）。学校部署的路由池普遍是「同款模型跨多家厂商、按 8:1:1 加权」，粘滞会让用户长期
-- 只走腾讯云一条线，阿里云 / 火山两家只在故障时兜底，权重实际上不生效。
--
-- 改动：把「存量实例仍是上一版默认值」的全局配置切到 `weighted_random`，与代码默认
-- （`DEFAULT_ROUTE_STRATEGY`）保持一致；管理员显式选过其它策略（如 `weight_priority`）的
-- 不动。只改全局缺省，路由池 / 模型级 `route_policy` 的覆盖不受影响。

SET search_path TO octafuse_gateway;

-- 1) 仍是上一版默认 hash_affinity 的实例：切换到加权随机
UPDATE system_config
SET value = 'weighted_random', updated_at = NOW()
WHERE key = 'ROUTE_STRATEGY'
  AND value = 'hash_affinity';

-- 2) 完全没有该键的实例：补一条默认值
INSERT INTO system_config (key, value, description, updated_at)
SELECT
  'ROUTE_STRATEGY',
  'weighted_random',
  'Default same-tier route strategy when a model / route pool has no override',
  NOW()
WHERE NOT EXISTS (SELECT 1 FROM system_config WHERE key = 'ROUTE_STRATEGY');
