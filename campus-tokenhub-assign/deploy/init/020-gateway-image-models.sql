-- 腾讯云 TokenHub 生图模型的上游路径与适配器配置种子。
--
-- 背景：TokenHub 的生图**不走** OpenAI 的 `/v1/images/generations`，而是厂商专属路径：
--   Seedream  POST /v1/wand/si-image/generation          （同步，返回 data[].url）
--   Kling     POST /v1/wand/kling-image/generation        （异步，提交拿 data.task_id）
--             GET  /v1/wand/kling-image/tasks/{task_id}   （轮询直到 succeed）
--
-- 网关用转换型 adapter 把这两条接成 OpenAI 形态：
--   Seedream → `volcengine-image`（已有，仅需把路径指对）
--   Kling    → `tokenhub-kling-image`（提交 + 轮询后同步返回）
--
-- 为什么 Kling 要单独一条供应商：provider 的路径模板按 capability 配，
-- 同一供应商下所有生图模型共用一条 `images.generations`，两个模型没法共用。
--
-- 幂等：可重复执行（每次 `docker compose up -d` 都会跑）。
-- 只修正「模型已导入」环境的配置，不凭空创建模型与路由。

\echo '020: 配置腾讯云生图模型的上游路径与适配器'

BEGIN;

-- ---- 1. 主供应商补 volcengine 协议段（Seedream 用）------------------------
-- 只在缺失时写入：之后运营在管理后台改过路径的，这里不再覆盖。
UPDATE octafuse_gateway.providers
SET endpoints = jsonb_set(
		COALESCE(endpoints::jsonb, '{}'::jsonb),
		'{volcengine}',
		'{"endpoints":{"images.generations":"https://tokenhub.tencentmaas.com/v1/wand/si-image/generation"}}'::jsonb,
		true
	)::text
WHERE id = 'tencent-tokenhub'
	AND COALESCE(endpoints::jsonb -> 'volcengine', 'null'::jsonb) = 'null'::jsonb;

-- ---- 2. Kling 专用供应商（复用主供应商的密钥与状态）-----------------------
INSERT INTO octafuse_gateway.providers (id, name, note, kind, api_key, endpoints, status)
SELECT
	'tencent-tokenhub-kling',
	'Tencent TokenHub (Kling)',
	'Kling 生图是异步任务制，路径与 Seedream 不同，故单独一条供应商记录',
	kind,
	api_key,
	'{"volcengine":{"endpoints":{"images.generations":"https://tokenhub.tencentmaas.com/v1/wand/kling-image/generation","images.generations.tasks":"https://tokenhub.tencentmaas.com/v1/wand/kling-image/tasks/{task_id}"}}}',
	status
FROM octafuse_gateway.providers
WHERE id = 'tencent-tokenhub'
ON CONFLICT (id) DO NOTHING;

-- ---- 3. Seedream 路由：切到 volcengine-image ------------------------------
-- `volcengine-image` 是转换型 adapter，拓扑要求 upstream_protocol 必须是 volcengine，
-- 只改 adapter 不改 protocol 会被 isRouteAdapterCompatible 判为不可用（报 No available route）。
UPDATE octafuse_gateway.model_routes
SET adapter = 'volcengine-image',
	upstream_protocol = 'volcengine',
	upstream_operation = 'images.generations'
WHERE model_id LIKE 'seedream-image-%'
	AND adapter = 'passthrough';

-- ---- 4. Kling 路由：切到专用供应商与异步 adapter -------------------------
UPDATE octafuse_gateway.model_routes
SET provider_id = 'tencent-tokenhub-kling',
	adapter = 'tokenhub-kling-image',
	upstream_protocol = 'volcengine',
	upstream_operation = 'images.generations'
WHERE model_id LIKE 'kling-image-%'
	AND EXISTS (
		SELECT 1 FROM octafuse_gateway.providers WHERE id = 'tencent-tokenhub-kling'
	);

COMMIT;

\echo '020: 完成'
