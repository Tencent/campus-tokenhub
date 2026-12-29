# 功能地图

Octafuse Gateway 是可自托管的 **AI 能力网关与运营控制面**：统一接入 Chat、Responses、图片生成 / 编辑、ASR / TTS / 实时语音、可扩展智能体工具、私有模型服务和多上游供应商，并在一个 Gateway 入口上管理路由、密钥、预算、计费、日志与审计。

## 核心组件

| 概念 | 作用 |
|------|------|
| 代理服务（Proxy） | 对外 AI 能力入口，提供 OpenAI Chat / Responses、Anthropic、Gemini 兼容推理、Images、ASR / TTS、DashScope 同步 ASR 与实时音频、`/v1/tools/*`，以及聚合远程服务的 `POST /mcp`。 |
| 管理后台（Admin） | 管理 UI 与 `/api/admin/*`，用于维护供应商、模型、路由、用户、Key、日志与配置。 |
| 供应商（Provider） | 一个上游模型供应商或兼容端点；**一把**上游 API Key + `active` / `disabled`。 |
| 模型 / 路由组（Model / Route group） | Gateway 暴露给客户端的模型 ID 与可选分组，例如 `model-id:default`、`model-id:free`。 |
| 请求入口（Request Surface） | 客户端实际进入模型的协议与操作，例如 OpenAI `chat` / `responses`、Anthropic `messages`、OpenAI `images.generations`。 |
| 协议适配器（Protocol Adapter） | 说明“客户端如何请求 Gateway”以及“Gateway 如何请求上游”。配置路由时选择匹配项，管理后台会自动填入两侧协议与操作。 |
| 路由池（Route Pool） | 一个请求入口指向的故障转移池，包含一组可替换的上游目标，可覆盖路由策略并选择性启用供应商粘性。 |
| 上游目标（Upstream Target） | 具体的供应商 + 上游模型，包含 `priority` / `weight`、上游 operation、计费倍率与默认参数。 |
| 路由策略（Route strategy） | 同池、同 priority 层内如何排序候选供应商：`weighted_random`（默认）、`hash_affinity`、`weight_priority`、`weighted_round_robin`。 |
| 智能体工具（Agent Tool） | 通过 `/v1/tools/*` 暴露给 Agent 的可扩展能力；当前包含 `web-search`、`web-fetch`、`web-deep-search`、`ai-detection`。 |
| 用户 / API Key（User / API Key） | Gateway 发给实际使用方的身份与访问密钥；支持 External system → User → API Key 分层，并可绑定周期额度、永久额度、状态、元数据和按模型设置的用户计费倍率。 |

## 主要能力

| 能力 | 说明 |
|------|------|
| 统一入口 | 客户端只需要配置 Gateway Base URL 和用户 Key。 |
| 多协议兼容 | 支持 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages、Gemini `v1beta` 风格入口。 |
| 图片生成 / 编辑（Images） | 客户端统一调用 OpenAI 兼容 `/v1/images/*`；OpenAI 兼容上游可直接透传，阿里云百炼千问 / 万相可由显式适配器转换为 DashScope 原生生图请求。目录价支持 **token** 分项与 **per_image** 按张；默认 `GET /v1/models` 不含纯 image 模型，可用 `kind=image` / `kind=all` 或直接调用 Images API。 |
| 音频（Audio） | OpenAI 兼容 `/v1/audio/transcriptions` 与 `/v1/audio/speech`，DashScope 同步多模态 ASR，以及原生实时音频；上游除 OpenAI 兼容 / DashScope / MiniMax / ElevenLabs 外，还支持腾讯云 TokenHub 原生语音（`tencent` 协议，适配器 `tencent-tts-minimax` / `tencent-tts-tenlai`）。ASR 支持按时长或 Token 计费，TTS 支持按字符计费。调试台验证实时 ASR 时可直接使用浏览器麦克风；默认 `GET /v1/models` 不含纯音频模型。`kind=asr` 只返回语音转写，`kind=tts` 只返回语音合成，`kind=audio` 同时返回两者。`/v1/audio/speech` 的 `input` 与 `instructions` **各受既有 4096 字符上限约束**（按 Unicode 码点计，超出返回 `400`），需要更长文本请由客户端自行切分后分次合成。 |
| 图片 / 语音的自动重试 | OpenAI 兼容的图片（`POST /v1/images/generations`、`POST /v1/images/edits`）与语音（`POST /v1/audio/speech`、`POST /v1/audio/transcriptions`）入口在上游返回 **429** 或 **5xx** 时由网关自动退避重试：整次请求最多重试 **2 次**、累计等待 + 已耗时总预算 **15 秒**，次数与预算**跨候选供应商共享**；有 `Retry-After` 时按它等待（夹在 200ms–10s），没有时按 `500ms × 2^(n-1)`（上限 8s）加 ±20% 抖动；`Retry-After` 超过 10 秒或超过剩余预算时**直接放弃重试**（不截断后白等）。其它失败分类、网关自造错误一律不重试；每次重试前会复查熔断状态，退避期间**不释放并发名额**。重试次数在请求日志里体现为 `upstream_attempt_count`（每次重试是一次真实的上游调用）。原生透传入口（如 DashScope 原生 JSON / SSE、实时音频）不启用重试。**客户端不要再自带重试**：网关侧已是「1 次首调 + 最多 2 次重试」，客户端若再重试 3 次会叠加成 3×3 = 9 次上游调用，既放大上游压力也可能重复计费。 |
| 向量（Embeddings） | OpenAI 兼容 `POST /v1/embeddings`，以及 Gemini 原生 `:embedContent` / `:batchEmbedContents`，均为透传。仅按输入 token 计费；默认 `GET /v1/models` 不含向量模型，可用 `kind=embedding`。管理后台可导入 OpenAI / Google / 阿里云向量预设，并在调试台、模拟器和路由快速测试里验证。 |
| 智能体工具（Agent Tools） | 面向 Agent 的可扩展产品 API（`/v1/tools/*`）：`web-search` 支持博查、Tavily、阿里云 CleverSee、腾讯云 WSA、DeepSeek Search；`web-fetch` 支持 Firecrawl、Tavily Extract、Jina Reader、DeepSeek Fetch；`web-deep-search` 支持 Firecrawl Search、Jina Search、DeepSeek Search；`ai-detection` 多引擎 catalog（当前实现腾讯云 TMS）。在管理后台的 REST 服务中，为每种工具配置多个引擎并选择一个活跃引擎（Active）；联网类工具**按次**、AI 率检测按**计费字符单元**写入三账本（供应成本 / 目录标准价 / 用户计费），**仅用户计费（charged）扣预算**；**上游失败不扣费**。调用记入请求日志（`provider_id=octafuse-tools`）。定价只读见 `GET /v1/tools/pricing`（含 `metered` / `standard` / `charged`，`cost` = charged）。 |
| MCP 服务（MCP Servers） | 把多个远程 MCP 服务聚合成 `POST /mcp`，也可以用 `POST /mcp/{slug}` 只暴露一个服务。清单来自已审核快照；只有工具调用计费，记入请求日志（`provider_id=octafuse-mcp`）。当前仅支持按次计费，每次成功工具调用计 1 request；可免费或设置单次价格，工具可覆盖服务默认价格。在 MCP 服务中接入、同步、审核和定价。REST 服务与 MCP 服务的调用都记在请求日志里，在类型（Type）里勾选工具（Tools）即可单独查看，也可以只勾某个 REST 工具或某个 MCP 服务。详见 [MCP 聚合入口](../developers/architecture/mcp-gateway.md)。 |
| 公开 Catalog | `GET /catalog/models` 无需用户 Key，聚合可用模型、协议能力和各路由组当前及后续时段价格，适合门户展示。用户个性化折扣走管理接口 `GET /admin/users/:id/display-discounts`（不计入用户 RPM）。需鉴权的 `GET /v1/models` 默认返回 LLM 和 `default,free` 路由组（不含文生图、ASR、TTS），供智能体使用。 |
| 路由与故障转移 | 客户端请求先按协议 / operation 命中请求入口，再进入路由池：池内按 **priority** 分层，同层按 **策略 + weight** 排序；失败则换下一供应商（供应商级熔断）。默认策略 **weighted_random** 按 weight 加权随机分流（本校定制，上游默认 `hash_affinity` 以提高 prompt cache 命中）。详见 [路由拓扑](../developers/architecture/route-topology.md)与 [路由策略](../developers/reference/route-strategies.md)。 |
| 供应商粘性（Provider sticky） | 路由池可选择记住用户上次成功的上游目标，在空闲 TTL 内跨请求、跨运行实例并可跨 priority 优先尝试；供应商可归因故障会解绑，配置变更可通过 epoch 整池失效。它与四种层内策略正交、上游默认关闭（本校定制：新建路由池默认开启，有效期 1 小时），适合提高 Prompt Cache 连续性。界面芯片为 `Sticky · Off` / `Sticky · {ttl}`。 |
| 额度与扣费 | 用户可同时拥有按日 / 周 / 月重置的**周期额度**和不会随周期重置的**永久额度**。每次请求先扣周期额度，不足部分再扣永久额度；用户详情还可按模型设置折扣、加价或免单。 |
| 限流（Rate limit） | 用户层与 Key 层各有五个独立维度：**`rpm`**（每 60 秒滚动窗口内的请求数）、**`tpm`**（同一窗口内的 token 吞吐，按请求完成后上游返回的用量记账）、**`maxConcurrency`**（对话等默认类别同时未完成的请求数）、**`imageConcurrency`**（图片请求的独立并发上限）、**`audioConcurrency`**（语音请求的独立并发上限），任一层的任一维度超限即返回 `429` + `Retry-After`，响应头 `X-OctaFuse-RateLimit-Dimension: rpm|tpm|concurrency` 标出命中维度。判定顺序：每层依次 `rpm` → `tpm` → 并发维度，层间 Key 先于 User；并发维度占满都会先回滚本请求已占用的名额再拒绝，不会泄漏。五个维度都可用 `0` 表示「全部拒绝」。三个并发维度**互不叠加**、各自独立计数：图片维度只覆盖 `POST /v1/images/generations` 与 `POST /v1/images/edits`，语音维度只覆盖 `POST /v1/audio/speech` 与 `POST /v1/audio/transcriptions`（按方法 + 精确路径判定，原生图片 / 音频透传入口与 `GET` 同路径都归默认类别）；新维度显式配置（含 `0`）时只用它自己，未配置但该层已配 `maxConcurrency` 时按 `maxConcurrency` 的值回落——**回落只换上限、不共享对话的在途计数**。语音名额在响应正文结束后才释放，避免音频还没读完就被下一个请求挤掉。`tpm` 依据「窗口内已用 ≥ 上限」判定，而 token 只在请求结束后才记账，因此**单个请求、以及所有在记账前已准入的在途并发请求都可能穿透**——它是吞吐闸门，不是硬配额，请求数由 `rpm` 兜底；**上游没有返回 usage 的请求（流中断、上游 5xx、usage 安全超时）完全不计入**，所以 TPM 不能当作不可绕过的安全边界，硬约束请用额度 + `rpm`。只有具备统一「输入 + 输出 token」语义的入口（Chat、Messages、Responses、Gemini `generateContent`、Embeddings）参与 `tpm`；并发维度由 `requireApiKey` 统一执行，覆盖所有带 Key 的 `/v1/*` 入口（含图片、音频、实时语音、`/mcp`），图片等没有 token 语义的入口只受 `rpm` + 对应并发维度约束；`GET /v1/me` 与 `GET /v1/models` 五个维度都不计入。`tpm` 窗口只在该层配置了 `tpm` 时维护，因此给某层新增或删除 `tpm` 后窗口从空开始（当前 60 秒内的历史用量不在新窗口里）。窗口计数与在途计数都在 Proxy 进程内存中（重启清零），多副本属软上限。`maxConcurrency` 的释放时机是响应处理函数返回时，**流式（SSE）响应会在流真正结束前释放名额，实际并发被低估**，需要精确并发控制的场景以非流式入口为准。 |
| 价格与峰谷时段 | 模型请求区分 **供应成本（Metered）**、**官方当刻目录价（Standard）**、**用户计费（Charged）**。先在模型中维护供应商官方时段，再在路由中设置用户计费和供应成本倍率；保存前可以直接预览各时段实际价格。REST 与 MCP 工具共用标准价、用户倍率和供应倍率，在计费规则中维护并预览收费与供应成本。REST 搜索类按请求计费，AI 检测按可配置的字符单元计费；用户倍率为 0 时免费并保留供应成本。工具不应用模型路由时段。 |
| 预置供应商 / 模型 | 管理后台可从静态目录一键导入：除官方模型厂外，还覆盖聚合平台与各类 Coding / Token Plan；预填 Base URL 与模型目录价等信息，导入后补齐真实 API Key 并挂路由即可使用。当前预设还包括 `kimi-k3.1-pro`、`kimi-k3.1-pro-highspeed`、`claude-haiku-5-5`、`gemini-nano-banana-2.1`、`claude-sonnet-5-5`、`claude-fable-5-2`、`gemini-4-neon`、`gemini-4-hydrogen`、`gemini-4-carbon`、`minimax-h3-image`、`minimax-h3-image-highspeed`、`hy4-flash`、`hy4`、`hy4-preview`、`qwen4-max`、`qwen4-max-preview`、`qwen3.8-flash`、`glm-5.3-flash`、`glm-5.3-flashx`、`glm-5v-turbo`。模型导入不会自动写入模型标签，标签由管理员在导入后维护。完整清单见官网 [Providers Catalog](https://octafuse.dev/zh/catalog/providers/) 与 [Models Catalog](https://octafuse.dev/zh/catalog/models/)；Coding / Token Plan 的专用 endpoint 不应与普通按量模板混用。 |
| 供应商管理 | 每个供应商维护单键、启用状态与 `endpoints`；明文 key 仅经 reveal 接口查看。多账号 = 多个供应商。 |
| 日志与审计 | 请求日志（Request Logs）并列展示客户端入口与实际上游、功能标签、用量和费用（含 Images / Audio / Tools），展开后可核对入口 Host、上游消息 / 请求 ID、路由、星期时段与用户模型倍率；请求记录中的 `charged_wallet_cost` 表示本次从永久额度扣除的部分。审计日志会把周期额度与永久额度变化拆开显示，并记录加额、周期重置、用户与 Key 生命周期等事件。 |
| 调试台 / 模拟器（Playground / Simulator） | **调试台**：Routes 模式支持 Chat / Responses / Images / Audio，直连单条 `model_routes` 上游（不计费、不写日志、无 failover）；DashScope 实时 ASR 默认可使用浏览器麦克风。Tools 模式读 `system_config` catalog **直连引擎**。**模拟器**：浏览器调用真实代理服务（鉴权、路由、计费、日志），支持 LLM（含 Responses）/ Image / Audio / **Tools**；百炼千问 / 万相生图仍从 OpenAI Images 入口进入。 |
| 管理 API | 外部门户、后台或脚本可通过 `/api/admin/*` 自动创建用户、发 Key、同步预算和读取配置。 |
| 部署与数据库 | 支持 **Cloudflare Workers + D1**，也支持 Docker / Node + **Postgres 或 MySQL**；同一实例只使用一种数据面。 |

## 四种路由策略

| 策略 | 效果与适用场景 |
|------|----------------|
| `hash_affinity` | 同用户、模型、分组和协议稳定首选同一供应商，Prompt Cache 命中率高；短时流量不一定完全均匀。 |
| `weighted_random`（默认） | 按 `weight` 加权随机分流，负载均衡性高，适合按比例分摊或 A/B；缓存亲和较弱。 |
| `weight_priority` | 同 priority 层内按 `weight` 从高到低固定排序，适合可预测的主备；首选供应商承担大部分流量。 |
| `weighted_round_robin` | 按 `weight` 轮转分摊；计数器按运行实例维护，Cloudflare Workers 多 isolate 之间不全局同步。 |

跨供应商硬主备应使用不同 `priority`；上述策略只决定同一 priority 层内的候选顺序。完整算法与覆盖层级见 [路由策略](../developers/reference/route-strategies.md)。

供应商粘性不是第五种策略：无有效绑定时仍按上述 priority 与层内策略选路，成功后才记录共享绑定；与无状态 `hash_affinity` 的区别及运维操作见 [供应商粘性](../developers/reference/route-strategies.md#provider-sticky-routingpool-前置规则非第五策略)。

行为与计费字段以 [developers/api/user.md](../developers/api/user.md)（含 Images / Audio / Tools）、[developers/reference/image-models.md](../developers/reference/image-models.md) 为准。

## 适合的使用方式

- 个人把多个 AI / Coding 资源聚合成一个入口，方便 IDE、命令行工具或其它客户端统一配置。
- 团队为成员、项目或客户发独立 Key，按预算和日志区分使用情况。
- 平台把 Gateway 接入自己的门户或后台，自动开通用户、同步预算并拉取审计数据。
- 运维人员在供应商不可用、额度不足或价格变化时，通过路由策略与 priority / weight 切换上游。

需要了解 API 和系统集成时，继续看 [developers/integration.md](../developers/integration.md)。
