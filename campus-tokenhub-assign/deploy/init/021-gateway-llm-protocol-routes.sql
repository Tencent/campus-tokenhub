-- LLM 多协议路由种子：让对话模型同时支持 OpenAI Chat / Responses 与 Anthropic Messages。
--
-- 背景：网关的 `model_routes.upstream_operation` 决定「这个模型能用哪个接口调」。
-- 只配 `chat` 时，`/v1/responses` 和 `/v1/messages` 都会返回 `No available route`，
-- 而接入指南里 Claude Code（messages）与 Codex（responses）两张卡给的就是这两种协议——
-- 用户照教程配好却调不通。
--
-- 协议 ←→ 路由配置的对应关系：
--   POST /v1/chat/completions  upstream_protocol=openai     upstream_operation=chat
--   POST /v1/responses         upstream_protocol=openai     upstream_operation=responses
--   POST /v1/messages          upstream_protocol=anthropic  upstream_operation=messages
--
-- messages 必须用 anthropic 协议：passthrough 要求请求协议与上游协议一致，
-- 填 openai 会被 `isRouteAdapterCompatible` 直接判为不可用。
--
-- 幂等：只补缺失的协议路由，已存在的（含运营手工调过的）不动。

\echo '021: 为对话模型补齐 Responses / Messages 路由'

BEGIN;

-- 支持 OpenAI Responses 与 Anthropic Messages 的模型。
-- 依据腾讯云 TokenHub「语言模型调用概览」的协议表（三种协议均为 ✅）。
-- hy-vision-2.0-instruct 不在该表内，实测两种协议都被上游拒绝，故不列入。
CREATE TEMP TABLE _multi_protocol_models (model_id text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO _multi_protocol_models (model_id) VALUES
	('deepseek-v4.1-flash-1017'),
	('glm-5.3'),
	('glm-5.3-flash'),
	('hy4'),
	('kimi-k3.1-pro'),
	('minimax-m3')
ON CONFLICT DO NOTHING;

-- ---- Responses：同 OpenAI 协议，只换 operation ------------------------------
INSERT INTO octafuse_gateway.model_routes
(id, model_id, provider_id, provider_model_name, upstream_protocol, route_group, priority, status,
 price_override, custom_params, weight, route_pool_id, upstream_operation, adapter)
SELECT
	'proto-resp-' || r.model_id, r.model_id, r.provider_id, r.provider_model_name,
	r.upstream_protocol, r.route_group, r.priority, r.status,
	r.price_override, r.custom_params, r.weight, r.route_pool_id,
	'responses', r.adapter
FROM octafuse_gateway.model_routes r
JOIN _multi_protocol_models m ON m.model_id = r.model_id
WHERE r.upstream_operation = 'chat'
ON CONFLICT (id) DO NOTHING;

-- ---- Messages：Anthropic 协议 ----------------------------------------------
INSERT INTO octafuse_gateway.model_routes
(id, model_id, provider_id, provider_model_name, upstream_protocol, route_group, priority, status,
 price_override, custom_params, weight, route_pool_id, upstream_operation, adapter)
SELECT
	'proto-msg-' || r.model_id, r.model_id, r.provider_id, r.provider_model_name,
	'anthropic', r.route_group, r.priority, r.status,
	r.price_override, r.custom_params, r.weight, r.route_pool_id,
	'messages', 'passthrough'
FROM octafuse_gateway.model_routes r
JOIN _multi_protocol_models m ON m.model_id = r.model_id
WHERE r.upstream_operation = 'chat'
ON CONFLICT (id) DO NOTHING;

-- ---- 供应商补 anthropic 上游地址 -------------------------------------------
-- `resolveUpstreamEndpoint` 的 messages 分支会拼 `${base}/v1/messages`，
-- 所以 base **只到域名**；带 /v1 会变成 /v1/v1/messages，上游返回 404 page not found。
UPDATE octafuse_gateway.providers
SET endpoints = jsonb_set(
		COALESCE(endpoints::jsonb, '{}'::jsonb),
		'{anthropic}',
		'{"base":"https://tokenhub.tencentmaas.com"}'::jsonb,
		true
	)::text
WHERE id = 'tencent-tokenhub'
	AND COALESCE(endpoints::jsonb -> 'anthropic', 'null'::jsonb) = 'null'::jsonb;

COMMIT;

\echo '021: 完成'
