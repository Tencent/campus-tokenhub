# Proxy 请求处理逻辑

本文档描述 **octafuse-gateway** `packages/proxy` 在收到一次 AI 推理请求后，从 HTTP 入口到上游供应商调用、故障转移（Failover）、异步记账的完整处理路径。

**适用路由**（文本入口共用 `runProxyPipeline`，差异只在 spec；调度内核仍是 `failoverDispatch`）：

| 入口 | 协议 | 路由文件 |
|------|------|----------|
| `POST /v1/chat/completions` | OpenAI | `packages/proxy/src/routes/v1/chat.ts` |
| `POST /v1/responses` | OpenAI Responses | `packages/proxy/src/routes/v1/responses.ts` |
| `POST /v1/messages` | Anthropic | `packages/proxy/src/routes/v1/messages.ts` |
| `POST /v1beta/models/{model}:generateContent` 等 | Gemini | `packages/proxy/src/routes/v1/gemini.ts` |

图与音频入口复用流水线的选路与策略计算，计费仍走各自模块。适配器与驱动的边界见 [adapters-and-drivers.md](./adapters-and-drivers.md)。

**相关文档**：

- 运行时状态与配置列概览：[runtime-data.md](./runtime-data.md) § 路由调度运行时状态
- 路由拓扑：[route-topology.md](./route-topology.md)
- 路由策略详解：[../reference/route-strategies.md](../reference/route-strategies.md)
- 用户 API 故障转移摘要：[供应商故障转移](../api/user.md#提供商故障转移)（目标章节标题暂为历史「提供商」）
- 流式计费与 usage 解析：[../reference/streaming-billing.md](../reference/streaming-billing.md)

---

## 1. 入口与组件

```mermaid
flowchart TB
  subgraph entry [HTTP 入口]
    app["createProxyApp (app.ts)"]
    auth["requireApiKey (middleware/auth.ts)"]
    route["协议路由 chat / messages / responses / gemini / images / audio"]
  end

  subgraph preDispatch [调度前]
    pipeline["runProxyPipeline / loadProxyRouteSurface"]
    model["resolveModelRouting"]
    surface["resolveRoutesForSurface"]
    budget["用户 budget 校验"]
    sensitive["敏感内容熔断检查"]
    strategy["resolveRouteStrategyPlan"]
  end

  subgraph dispatch [供应商调度]
    failover["failoverDispatch"]
    planner["buildRouteAttemptPlan"]
    strategies["route-strategies/*"]
    breaker["provider-circuit-breaker"]
  end

  subgraph upstream [上游]
    driver["openai / anthropic / gemini driver"]
    provider["供应商 API"]
  end

  subgraph post [响应后]
    usage["usagePromise → describeOutcome → buildAccountingEvent → sink"]
  end

  app --> auth --> route --> pipeline
  pipeline --> model --> budget --> surface --> sensitive --> strategy --> failover
  failover --> planner
  planner --> strategies
  planner --> breaker
  failover --> driver --> provider
  driver --> usage
```

| 组件 | 文件 | 职责 |
|------|------|------|
| App 装配 | `packages/proxy/src/app.ts` | Hono 应用、路由挂载、注入 `repositories` |
| 鉴权 | `middleware/auth.ts` → `services/api-key-auth.ts` | 提取 sk、校验用户 API Key、懒重置预算周期 |
| 文本入口流水线 | `services/proxy-pipeline.ts` | Chat / Messages / Responses / Gemini 共用：模型解析、预算、选路、策略、熔断、usage 兜底；记账为 `describeOutcome` → `buildAccountingEvent` → `sink.flush` |
| 模型与请求入口路由 | `resolve-model-route-group.ts`、`model-router.ts` | 解析 `model` / `:route_group`，按 request protocol / operation 查精确或通配请求入口（Request Surface），再读取路由池（Route Pool）的上游目标（Upstream Target）、JOIN 供应商（单键 `api_key`） |
| 策略解析 | `route-strategies/index.ts` → `resolveRouteStrategyPlan` | 先解析路由池 → capability rule → protocol rule → model → global → `weighted_random`（本校定制默认）的 base，再叠加 `tier_strategies[priority]` |
| 代理入口 | `services/proxy.ts` | 三协议（及 Images / Audio）统一调用 `failoverDispatch` |
| 故障转移 | `services/failover-dispatch.ts` | 编排 attempt、逐供应商打上游、熔断与 429 全忙 |
| 调度计划 | `services/route-attempt-planner.ts` | `buildRouteAttemptPlan`：priority 硬序 + 层内策略排序 + 跳过熔断供应商 |
| 供应商熔断 | `services/provider-circuit-breaker.ts` | 双键（供应商键 + 供应商×模型键）：429 / 401 / 402 / 403 / 5xx，读 = max(两键) |
| 失败分类 | `services/upstream-failure-classifier.ts` | 决定 retry（换供应商）vs fail_immediately；429 归模型级，其余归供应商级 |
| 退避重试 | `services/retry-backoff.ts` | 图片 / 语音入口的保守退避重试（最多 2 次、15s 总预算） |
| 并发释放 | `services/concurrency-release.ts` | 一次性释放令牌 + 语音正文延后释放 |
| User+model 熔断 | `services/user-model-circuit-*.ts` | 敏感 / 普通 400 共用短递增（user+model）；code 区分 |
| 错误码 | `services/gateway-error-codes.ts` / `gateway-error-response.ts` | `gateway.*` / `circuit.*` / `upstream.*` + `X-OctaFuse-Error-Code` |
| 用量记账 | `services/accounting/*`、`services/usage-tracker.ts` | 纯函数合成可序列化 `AccountingEvent`（含稳定 `requestLogId`）；默认 sink 直接 `recordUsage` 写 `api_key_request_logs`、累加 `budget_spent` |

> **客户端约定**：非 2xx 时以响应头 **`X-OctaFuse-Error-Code`**（及网关自造错误 body 顶层 / 嵌套 `code`）为**分类权威**；`error` / `error.message` 仍保留人类可读原文（上游透传或固定英文短句）。集成方应优先按该 code 分类，再回退英文文案。完整清单见 [error-codes.md](../api/error-codes.md)。

> **已移除**：供应商 key pool、旧 `models.sticky_config`、网关侧 RPM/TPM/并发软限流（`limit_config`）。一个供应商 = 一把 `api_key` + `status`。跨请求供应商粘性（Provider sticky）见路由池配置与 `route_pool_sticky_bindings`。

---

## 2. 请求生命周期（逐步）

以下以 `POST /v1/chat/completions` 为例；`/v1/responses`、`/v1/messages`、Gemini、Images、Audio 在「协议过滤」与 driver 处不同，调度内核一致。

### 2.1 鉴权与解析

1. **`requireApiKey`**：从 `Authorization: Bearer sk-...`、`x-api-key` 或 query `key` 提取密钥；`authenticateApiKey` 查库并注入 `c.set('apiKey')`（含 `userId`、`budgetMax`、`budgetSpent`、`walletGranted`、`walletSpent` 等）。若 Key 或用户配置了 `rate_limit.rpm`，先消耗 Key 窗口再消耗用户合计窗口（两层都是从当前时刻回溯 60 秒）；超限返回 **429** `gateway.rate_limited`。`GET /v1/me` 与 `GET /v1/models` 两层都不计入。并发闸门按请求类别选维度，见 §2.5。
2. **解析 JSON body**：非法 JSON → **400**；缺少 `model` → **400**。
3. **`resolveModelRouting`**：支持 `baseModelId` 或 `baseModelId:route_group`；模型不存在 → **404**。
4. **用户额度**：`hasPositiveTotalBalance(budgetMax, budgetSpent, walletGranted, walletSpent)` 为假 → **403**。`budgetMax == null` 表示周期不限额；否则看周期剩余 + 永久余额。**`budgetMax=0` 且 wallet 仍有余额时允许请求**（勿用旧式 `budgetSpent >= budgetMax`，`0 >= 0` 会误杀）。
5. **请求入口 / 路由池查询**：
   - `resolveRoutesForSurface` 按 `modelId + routeGroup + requestProtocol + requestOperation` 查精确请求入口，未命中时回退 `request_operation='*'`
   - 请求入口命中后按 `route_pool_id` 读取 active 上游目标；滚动升级期间若 0016 尚不可用，临时回退旧的 model / group 路径
   - `resolveRouteResultsFromRows` → `RouteResult[]`（携带请求入口 / 路由池 / 上游目标、operation、`providerApiKey`、`routePriority`、`routeWeight`；**供应商 disabled / 无 api_key 的行会被跳过**）
   - 无匹配请求入口、路由池或上游目标 → **404** `No available route`（`gateway.no_route`，没有可用路由）
6. **协议 / adapter 过滤**：`isRouteAdapterCompatible` 按注册表校验请求入口与上游目标。`passthrough` 仅允许同协议、同 operation；转换 adapter 必须精确匹配注册表声明的 request / upstream 映射。无匹配 → **404** `No available route`。
7. **`resolveRouteStrategyPlan`**：解析 base（`route_pools.strategy` → `models.route_policy` → `system_config.ROUTE_STRATEGY`）以及 `route_pools.tier_strategies`；编排时每层优先用 tier override（见 [route-strategies.md](../reference/route-strategies.md)）。
8. **Adapter / Driver 出站**：文本透传入口使用对应协议 driver；Images / Audio 由 `dispatch-table.ts` 按 adapter 选择转换 driver。各 driver 再按 capability 调用 `resolveUpstreamEndpoint`；Gemini 鉴权与 `alt=sse` 仍由 `prepareGeminiUpstreamFetch` 处理。

### 2.2 User+model 熔断（调度前）

Gateway 策略统一保护供应商；**退避不区分**敏感 / 普通 400，客户端靠 code 分流。

- **`maybeBlockUserModelCircuit`**：查 `userId + baseModelId`。
  - **敏感内容**短路 → **429** `circuit.sensitive_content` + `Retry-After`
  - **普通 400**短路 → **400** `circuit.client_error`（回放缓存的上游错误原文，无 `Retry-After`）
- 上游触发（敏感词命中，或非敏感 `status === 400`）：共用递增退避 **20s → 1min → 3min → 5min → 10min**（窗口内不累加；`reason` 记最近一次触发类别）
- **2xx** → `markUserModelSuccess` 清零该 user+model 状态
- 与供应商熔断 **独立**；**不**按请求体内容区分
- **402 默认不触发本链路**：`maybeTriggerUserModelCircuitFromUpstream` 在未命中敏感词时只接受 `status === 400`，其余状态码直接返回 null——「模型未开通」402 因此不计入这里的退避、也不产生 `user_model` 告警事件（它只走 §3.2 的模型键熔断）。唯一例外是 402 的错误体命中了敏感词（敏感内容识别不限状态码），此时仍按 `sensitive_content` 记录。
- **Images / Audio 例外**：`/v1/images/*`、`/v1/audio/transcriptions` 传 `clientErrorCircuitEnabled: false`——**不**因普通上游 400 写入或短路 `client_error`（尺寸/格式等可修正错误常见，agent 改参后应立即重试）；**仍**参与 `sensitive_content` 熔断。chat / messages / gemini 默认开启普通 400 熔断。

**敏感内容识别**（`sensitive-content-detector.ts`）：对上游错误原文 / 格式化摘要做**大小写不敏感**子串匹配，命中任一即记 `sensitive_content`（不限 HTTP 状态码为 400，但实务上多为 400）。关键词包括：

| 语言 | 子串（节选） |
|------|----------------|
| 英文 | `sensitive content`、`unsafe or sensitive`、`inappropriate content`、`datainspectionfailed` / `data inspection failed`、`content policy`、`policy violation`、`safety filter`、`blocked by safety`、`moderation` |
| 中文 | `敏感内容`、`不安全或敏感`、`内容安全`、`内容审核`、`违规内容`、`不适宜内容` |

实现以代码清单为准；增补关键词时同步更新本表与单测 `sensitive-content-detector.test.ts`。

### 2.3 供应商调度与上游调用

**`proxyChatCompletions` → `failoverDispatch`**：

1. 再次按 `expectedProtocol` 过滤 routes。
2. 无可用 route → **404** `No available route`（`gateway.no_route`，没有可用路由）。
3. **`buildRouteAttemptPlan`**：按 priority 分层 → 层内策略排序 → 跳过熔断中的供应商（见 §3）。
4. **`plan.attempts.length === 0`**（全部熔断）→ **429** `circuit.upstream_capacity_exhausted` + `Retry-After`（**零上游调用**）。
5. **逐 attempt 执行**：
   - **循环开头复查** `getProviderCircuitRemainingMs`：本次请求内刚被熔断的同 `providerId` 多上游目标直接跳过（读语义是「供应商键与模型键取较大剩余」，见 §3.2）
   - 调用协议 driver（`fetch` 上游）
   - **成功 (2xx)**：`markProviderSuccess` → 返回响应
   - **fetch 异常**：内部记 502 → **换下一供应商**（同次故障转移；**不**写跨请求熔断）
   - **非 2xx**：`classifyUpstreamHttpFailure`：
     - `fail_immediately`（400/404 等；Images abort 的合成 504）→ **直接返回该响应**，不重试
     - `retry_key` → 按类别 `markProviderFailure`（若有 `failureKind`）→ **换下一供应商**
6. 全部 attempt 失败 → 返回**最后一次**上游响应（可能是 429/5xx/4xx）。

### 2.3.1 图片 / 语音的保守退避重试

仅 `proxyImages` / `proxyAudioSpeech` / `proxyAudioTranscriptions` 传入 `options.retry`，chat / responses / messages / embeddings 不传，行为不变（`services/retry-backoff.ts`）：

- **触发**：仅当 dispatch 返回非 2xx 且分类为 `rate_limit`（429）或 `server`（5xx）。401 / 402 / 403、400 / 404、fetch 异常、524 都不重试。
- **次数与预算**：最多重试 **2** 次；**15s 总预算**与「最多 2 次」都是**整次请求维度、跨候选共享**（切换候选不算重试，但第二个候选不会重新获得 2 次重试）。任一上限到达即停止重试，直接返回最后一次上游错误。最坏情况的上游调用数 = 候选数 + 2。
- **退避**：429 且 `Retry-After` 解析值 > 0 → `clamp(解析值, 200ms, 10s)`；解析值 ≤ 0 或缺失 → `min(500ms × 2^(n-1), 8s)` 加 ±20% 抖动。**不出现 0ms 等待**。
- **放弃重试**：`Retry-After` 解析值 > 10s 或超过本次剩余预算时**放弃重试**（不截断到 10s 白等），直接返回该 429 并按 §3.2 写模型级熔断。
- **每次重试前复查熔断**：按「读 = max(两键)」复查本次路由的熔断状态；已熔断则放弃剩余重试、直接返回最后一次上游错误（不额外写熔断、不再打上游）。
- **不重试**：客户端已断开、图片 abort、**网关自造错误**（`meta.gatewayOriginated === true`）。
- **顺序**：先重试，重试全部失败后才写一次 `markProviderFailure`；中间失败不写熔断、不 push `circuitEvents`、不喂给 user+model 熔断链路。
- **审计口径**：每次重试新建一个 timing attempt，重试次数以既有 `api_key_request_logs.upstream_attempt_count` 为**唯一权威口径**（未发生重试时为 1），日志带 `retry=n`。网关不新增 `retry_count` 字段。
- **退避期间不释放并发名额**：名额在中间件进入时占用、路由返回响应后才释放，重试发生在路由内。代价是闸门有效容量随重试率下降。
- **失败响应体的 cancel 基准**：判定基准是「**本次请求不会再产生任何新的上游调用**」（重试次数与预算均耗尽、且没有可切换的候选），不是「是不是最后一次失败响应」。在确认不会再产生新上游调用之前不提前 cancel 任何可能成为最终响应的失败响应体；**最终返回给客户端的失败响应保留完整正文**（否则客户端与日志只剩 `HTTP <status>`）。

### 2.4 响应与异步记账

1. **`materializeNonOkResponse`**：非 2xx 时物化 body 供日志与敏感内容检测。
2. **`usagePromise`** 与 **5min 超时** race：流结束解析 token；超时记 `incomplete`。
3. **`describeOutcome`**：按协议解读 usage 是否完整、错误文案、上游 request id 与额外字段（如 Gemini `gemini_wire_action`）。
4. **`buildAccountingEvent`**：纯函数合成可序列化记账事件，并在此生成 `requestLogId`（写库语义不变）。
5. **`scheduleBackgroundWork` → `sink.flush`**：默认 sink 直接 `recordUsage`，写 `api_key_request_logs`、累加 `budget_spent`；失败时可选 webhook 告警。图 / 音频入口尚未走该接缝。

```mermaid
sequenceDiagram
  participant C as Client
  participant R as ProtocolRoute
  participant F as failoverDispatch
  participant S as buildRouteAttemptPlan
  participant U as Upstream

  C->>R: POST /v1/chat/completions
  R->>R: auth, model, budget, 请求入口/路由池, strategy
  R->>R: sensitive circuit check
  R->>F: proxyChatCompletions(affinityKey, strategy)
  F->>S: buildRouteAttemptPlan
  alt attempts empty
    F-->>C: 429 upstream_capacity_exhausted
  end
  loop each RouteAttempt
    F->>U: dispatch (fetch)
    alt 2xx
      F->>F: markProviderSuccess
      F-->>C: response + stream
    else retryable
      F->>F: markProviderFailure (if failureKind)
    else fail_immediately
      F-->>C: upstream 4xx / abort
    end
  end
  R->>R: sink.flush / recordUsage (background)
```

---

## 2.5 并发维度选择与回落

`rate_limit` 的并发维度有三个，互不叠加：

| 维度 | 适用请求 | subject |
|------|----------|---------|
| `maxConcurrency` | 其余全部入口（对话等默认类别，含 4 个原生图片透传入口与原生音频透传入口） | `k:{keyId}` / `u:{userId}` |
| `imageConcurrency` | `POST /v1/images/generations`、`POST /v1/images/edits`（精确路径白名单） | `ki:{keyId}` / `ui:{userId}` |
| `audioConcurrency` | `POST /v1/audio/speech`、`POST /v1/audio/transcriptions`（精确路径白名单） | `ka:{keyId}` / `ua:{userId}` |

判定与回落规则（`middleware/auth.ts` 的 `resolveConcurrencyCategory` + `buildConcurrencyLayers`）：

- 类别按**精确路径白名单**判定（`method` 必须是 `POST`），避免后缀相同的透传入口被误判进图片 / 语音维度。
- 新维度**显式配置**时只用它自己，不与 `maxConcurrency` 叠加；`0` 是有效值（拒绝该类全部请求），不回落。
- 新维度**未配置**但该 key / user 已配置 `maxConcurrency` 时按 `maxConcurrency` 回落：**subject 仍是新维度自己的**，只换上限，因此回落后的图片 / 语音与对话的在途计数互不共享（不会占用对话名额）。
- 两个新维度与 `maxConcurrency` 都未配置时才是「不限」。
- 回落生效时记一条 `[Gateway RateLimit] concurrency fallback to maxConcurrency subject=… limit=…`，**每个 subject 只记一次**，后续同 subject 的请求不再逐条记（图片 / 语音高并发下逐请求记会淹没真正的限流告警）。
- 超限返回 **429** `gateway.rate_limited` + `Retry-After: 1`，响应头 `X-OctaFuse-RateLimit-Dimension: concurrency`。

### 语音名额的延后释放

中间件进入即占用名额，默认在 `finally` 兜底释放。语音路由需要「正文结束后才释放」，因此可以接管释放责任（`services/concurrency-release.ts`）：

- 路由**先成功包装 `Response.body`、再标记「已接管」**；接管与包装之间抛异常、guard 提前 return、包装失败等未完成包装的情况一律不标记，由中间件 `finally` 兜底释放。
- 「已接管」标记在路由返回 Response **之前同步**写入 context（`c.set`），不放进异步回调——中间件 `finally` 在 `await next()` 返回后立即执行，标记写进异步回调会读不到，导致名额被提前释放。
- 有正文：包装后的流在正常结束 / 客户端 cancel / 上游流 error 三条路径上各释放一次；无正文或非 2xx：立即释放（early-return 兜底）。
- 释放走模块**自带的一次性令牌**（`released` 标志 + 单次 `release()`），不依赖底层 `releaseConcurrency` / `releaseConcurrencyLayers` 的幂等：底层只在「计数不会变负」的意义上幂等，重复释放会偷走同 subject 上另一个在途请求的名额（默认 `audioConcurrency: 2` 时最容易发生）。中间件 `finally` 与路由释放共用同一个令牌。

图片不需要改：返回前已 `await usagePromise`，正文已读完。

---

## 3. 路由调度决策顺序

`buildRouteAttemptPlan`（`route-attempt-planner.ts`）是 **priority 分层、层内策略、供应商熔断** 的交汇点。

### 3.1 排序规则

1. 按 **`model_routes.priority` 降序**分成优先级层（数字越大越先试）。
2. **同层（同 priority）** 内调用当前策略（`hash_affinity` / `weighted_random` / `weight_priority` / `weighted_round_robin`）排序；策略使用 `model_routes.weight`（默认 1）。
3. 对每个候选：若 **`getProviderCircuitRemainingMs(providerId, now, modelKey) > 0`**（读 = 供应商键与模型键取较大剩余）→ 跳过，记录最早恢复时间。
4. 高优先级层全部试完（或跳过）后，才进入下一层。

策略语义、affinityKey / tierKey、六级解析见 [route-strategies.md](../reference/route-strategies.md)。

### 3.2 供应商熔断策略

熔断是**双键**的：供应商键按 `providers.id`，模型键按 `providers.id` × `providerModelName`。两者并存，读写契约如下：

- **读 = max(供应商键剩余, 模型键剩余)**：传了 `modelKey` 时两个键都要查，任一为开即视为熔断。只查模型键会让供应商级熔断（401 / 403 / 5xx / 普通 402）对所有模型失效。
- **写只写本次 `failureScope` 对应的键**，写其中一个键时不清理另一个键，两个键的窗口各自独立计时。
- **成功只清本次路由的模型键**；供应商键不因任何模型的成功被清除窗口，只靠冷却过期恢复（窗口已过期时允许按现状清理）。
- 内部用两张表（供应商键一张、模型键一张嵌套 Map）存储，**不做字符串拼接**，因此 `('a','b::c')` 与 `('a::b','c')` 天然是不同键，不会互相熔断或互相清零。

| 失败类别 | 触发 | 冷却 | 写入键 |
|----------|------|------|--------|
| `rate_limit` | 上游 **429** | 优先 `Retry-After`（封顶 15min）；否则连续 429 递增：**5s → 15s → 30s → 60s（封顶）** | 模型键 |
| `auth` | **401 / 403**，以及**未标明模型未开通**的 **402**（余额 / 额度用尽） | 固定 **5min** + 告警日志 | 供应商键 |
| `auth`（模型未开通） | 上游错误体明确是「模型未开通」类错误码（当前识别 `401007`） | 固定 **5min** | 模型键，**不置** `alertOnKeySwitch` |
| `server` | 普通 **5xx** | 连续 **3** 次后短熔断 **10s** | 供应商键 |

- **524** 与 **fetch 抛错**：仅同次请求内故障转移，**不**写入跨请求熔断。
- `openUntil = max(现有, now + cooldown)`，短冷却不会覆盖更长冷却。
- **成功 (2xx)** → `markProviderSuccess`，清零本次路由模型键的连续 429 / server 计数。
- 供应商键的 `server` 阈值语义保持现状「**连续 3 次**」：一次成功即清零连续失败计数，**不实现跨成功累计**。
- **网关自造错误**（`meta.gatewayOriginated === true`，如语音守卫拒绝 / 非音频 content-type / hex 非法或超限 / 2xx 无音频）**不写任何熔断键**、不计入供应商键 5xx 累计、不 push `circuitEvents`——自造 502 若按 `status >= 500` 分类会把该供应商的 chat / embeddings 一起拖进 10s 熔断。
- 「模型未开通」402 的告警文案与 `provider auth or quota issue` 区分（`circuitEvents` 带 `modelKey` 与 `reason: 'model_not_enabled'`）。
- 熔断中的供应商 / 模型 **一律跳过**。

**容量与淘汰**：条目数按「供应商 × 模型」增长，`MAX_ENTRIES` 为 **100_000**，条目带 `lastWriteAt`。超限时两段淘汰——先删「已过期且两个计数器都为 0」的条目，仍超限时按 `lastWriteAt` 最早淘汰**已过期**条目；第二段**不淘汰仍在冷却窗口内**（`openUntil > now`）的条目，全部条目都在冷却中时本次不淘汰任何条目并记一次 `[Gateway Circuit]` 告警日志（宁可短暂超内存上限也不破坏熔断语义）。`purgeIfOverCapacity` 是全表遍历（O(n)），持续超限期间每次失败写入都会付一次扫描代价；正常量级下第一行 `entryCount <= MAX_ENTRIES` 直接返回。

### 3.3 粘性 / 限流说明

- 默认策略 **`weighted_random`**（本校定制；上游默认 `hash_affinity` 加权 Rendezvous hash）按 `model_routes.weight` 加权随机分流；需要同用户稳定首选同一供应商时，可切回 `hash_affinity` 以利于上游 prompt cache。
- 可选 **供应商粘性**（路由池级）：成功后跨请求绑定上游目标（共享 DB）；有效时可跨 priority 优先尝试；见 [route-strategies.md](../reference/route-strategies.md)「供应商粘性」。
- **无**网关侧 TPM/并发软限流；旧 `limit_config` 已移除。Key / 用户 `rate_limit` 的 `rpm` / `tpm` 为鉴权后进程内存窗口，并发三个维度的选择与回落见 §2.5、[user-keys-data-model.md](./user-keys-data-model.md)。供应商限额仍由上游 429 与熔断间接体现。

> **调试台除外**：管理后台（Admin）的 **`playground-service`** 直连单条 route 打上游，**不经过** `failoverDispatch`，因此无故障转移 / 策略排序；生产代理服务（Proxy）路径才生效。

---

## 4. 场景分支表

### 4.1 调度前短路（不打上游）

| 场景 | HTTP | 响应要点 | 是否记账 |
|------|------|----------|----------|
| 非法 JSON | 400 | `Invalid JSON body` | 否 |
| 缺少 model | 400 | `Missing model` | 否 |
| Images edits 非 multipart Content-Type | 400 | `Unsupported Content-Type for /v1/images/edits…`（结构化 warn 日志） | 否 |
| Images edits multipart 非法 | 400 | `Invalid multipart body` | 否 |
| 模型不存在 | 404 | `Model not found` | 否 |
| 用户 budget 耗尽 | 403 | `gateway.budget_exceeded` + 友好文案（额度已用完 / 额度不足 / 该模型没有可用额度） | 否 |
| Key / 用户 RPM 或 TPM 超限 | 429 | `gateway.rate_limited` + `Retry-After`；响应头 `X-OctaFuse-RateLimit-Dimension: rpm\|tpm` 标出命中的维度 | 否 |
| Key / 用户并发超限 | 429 | `gateway.rate_limited` + `Retry-After: 1`；响应头 `X-OctaFuse-RateLimit-Dimension: concurrency`（维度与回落见 §2.5） | 否 |
| 无匹配请求入口 / 活跃路由池上游目标 | 404 | `No available route`（`gateway.no_route`） | 否 |
| 无协议 / adapter 匹配上游目标或无可用供应商 | 404 | `No available route`（`gateway.no_route`） | 否 |
| 敏感内容熔断中 | 429 | `circuit.sensitive_content` + `Retry-After`（退避档位与普通 400 相同） | 是（error） |
| 上游 400 客户端错误熔断中 | 400 | `circuit.client_error`（回放原文）；**images / audio 不短路此 reason** | 是（error） |
| 全部供应商熔断 | 429 | `circuit.upstream_capacity_exhausted` + `Retry-After` | 否 |

### 4.2 调度后 / 上游交互

| 场景 | 行为 | 客户端最终看到 |
|------|------|----------------|
| 首个 attempt 2xx | 成功返回 | 上游 2xx + stream |
| 上游 429 | 熔断该供应商，换下一 route | 若后续成功 → 2xx；全失败 → 最后上游 429 |
| 上游普通 5xx | 累计；连续 3 次后 10s 熔断，换供应商 | 最后上游 5xx 或后续成功 |
| 上游 401/402/403 | 5min 熔断 + warn 日志，换供应商 | 最后上游响应或后续成功 |
| 上游 400（敏感） | fail_immediately + user+model 粗粒度熔断 | 透传 400；响应头 `upstream.content_filter` |
| 上游 400（其他） | fail_immediately；chat/messages/gemini → user+model 短递增熔断；**images/audio 不记 `client_error`** | 透传 400；响应头 `upstream.invalid_request` |
| 上游 404 等 | **fail_immediately**，不重试 | 直接透传该 4xx |
| fetch 网络错误 / 524 | 同次换供应商，不跨请求熔断 | 全失败时最后 502 或上游响应 |
| Images 客户端取消 / Gateway 超时 | 合成 504，**禁止**故障转移 | 504 |
| 流式 usage 绝对兜底未就绪 | **不**触发供应商熔断 | 2xx 仍返回；日志 `incomplete`。持续吐 chunk 的长思考会等到流结束再记账；尚未吐包时最多等首包超时（默认 2 分钟），已吐 chunk 后按空闲超时收口（默认 90s，`error_message=Stream idle timeout`）。三档时长由代理服务环境变量覆盖，见 [streaming-billing.md](../reference/streaming-billing.md) |

### 4.3 两类 429 的区别

| 来源 | 含义 | Body 特征 |
|------|------|-----------|
| **网关生成** | Key / 用户 RPM 超限 | `code: gateway.rate_limited` + `Retry-After`，**未调用上游** |
| **网关生成** | 调度阶段无任何可试供应商 | `code: circuit.upstream_capacity_exhausted`，**未调用上游** |
| **上游返回** | 某供应商被上游限流 | 换供应商重试；全失败则**透传最后上游 429** |

---

## 5. 状态与一致性

以下为**单实例进程内存**（与敏感内容熔断相同）：

| 状态 | 作用域 | Workers 多 isolate |
|------|--------|-------------------|
| 供应商熔断 | per `providerId` | 各 isolate 独立 → **软限制** |
| Round-robin 计数 | per `tierKey` | 同上 |
| User+model 熔断 | per `userId + modelId` | 同上 |
| `ROUTE_STRATEGY` 缓存 | 全局，TTL **30s** | 各 isolate 独立缓存 |

**配置来源**（迁移 **0015 / 0016**，三库同语义）：

| 列 / 键 | 含义 |
|---------|------|
| `providers.api_key` / `providers.status` | 单键；`active` \| `disabled` |
| `model_surfaces` / `route_pools` | 请求入口映射与故障转移池；路由池可设策略 |
| `model_routes.priority` / `weight` | 优先级层（DESC）+ 层内权重（默认 1） |
| `model_routes.route_pool_id` / `upstream_operation` / `adapter` | 上游目标所属路由池、上游 operation 与转换方式 |
| `models.route_policy` | 可选 per-model / per-capability 策略覆盖 |
| `system_config.ROUTE_STRATEGY` | 全局缺省（默认 `weighted_random`，本校定制） |

---

## 6. 可观测性与日志

### 6.1 关键日志（Proxy stdout）

| 日志片段 | 含义 |
|----------|------|
| `calling provider ... providerId=... target=...` | 开始一次上游尝试。`candidate=i/n` 是本次计划中的序号 |
| `provider non-OK, trying next candidate ...` | 可重试的 HTTP 失败，后面还有候选。含状态、`kind`、错误摘要、下一个供应商和上游目标 |
| `provider non-OK, no remaining candidate ...` | 同上，但是最后一个候选 |
| `fetch failed, trying next candidate ...` | 网络或 `fetch` 异常。`circuit=none`，不写跨请求熔断 |
| `provider auth or quota issue, trying next provider ...` | 401/402/403。同一行带上游错误摘要，不再另打一条 `non-OK` |
| `provider cooling down mid-request, skipping ...` | 本请求里刚熔断的供应商，后续目标不再打。含 `remainingMs` |
| `recordUsage failed ...` | 后台记账失败 |

故障转移行里的 `kind` 为 `rate_limit`（429）、`auth`（401/402/403）、`server`（普通 5xx）、`timeout`（524）或 `fetch`。`circuit=open cooldownMs=...` 表示这次失败打开或延长了熔断；`circuit=closed` 表示记了失败但窗口还没打开（普通 5xx 要连续 3 次）；`circuit=none` 表示这次不写熔断。`reason` 是上游错误体里的一行摘要，网络失败时是异常信息。

同一次请求的各次尝试也写入请求日志 `timing_metadata.attempts`：`target_id`、`status`、`error`、`failure_kind`。成功的那次 `selected=true`，`error` 仍为空。

### 6.2 用量日志字段

成功或失败后均异步写入 `api_key_request_logs`，含：

- `provider_key_id` / `provider_key_label` / `provider_key_fingerprint`：**现为** `providers.id` / `providers.name` / `fingerprint(api_key)`（列名历史兼容）
- `route_group`、`request_protocol`、`upstream_protocol`
- `status`：`success` / `error` / `incomplete` / `cancelled`
- `metered_cost` / `charged_cost` 等（见 streaming-billing 文档）

### 6.3 错误告警 Webhook

代理服务在 `status = error` 且用量写入成功后，可向企业微信/飞书 webhook 发送归类摘要。配置见 [admin.md](../api/admin.md)。

---

## 7. 代码索引（快速跳转）

```
packages/proxy/src/
├── app.ts                          # 路由挂载
├── middleware/auth.ts              # requireApiKey
├── routes/v1/
│   ├── chat.ts                     # OpenAI 主链路模板
│   ├── messages.ts                 # Anthropic
│   ├── gemini.ts                   # Gemini
│   ├── images.ts / audio.ts        # Images / Audio
└── services/
    ├── proxy.ts                    # → failoverDispatch
    ├── failover-dispatch.ts        # 调度执行、429 全忙、退避重试
    ├── retry-backoff.ts            # 图片 / 语音的退避重试计划（纯函数 + 可注入 sleep / now）
    ├── concurrency-release.ts      # 并发名额释放的一次性令牌 + 语音正文延后释放
    ├── route-attempt-planner.ts    # buildRouteAttemptPlan
    ├── route-strategies/           # hash_affinity / weighted_random / weight_priority / weighted_round_robin
    ├── provider-circuit-breaker.ts # 供应商键 + 模型键双键熔断
    ├── user-model-circuit-breaker.ts / user-model-circuit-route.ts
    ├── gateway-error-codes.ts / gateway-error-response.ts / upstream-error-code.ts
    ├── upstream-failure-classifier.ts
    ├── egress/tencent-tts-driver.ts # TokenHub 原生语音（tencent-tts-minimax / tencent-tts-tenlai）
    └── usage-tracker.ts
```

单测契约见 `packages/proxy/src/services/*.test.ts`（`failover-dispatch.test.ts`、`user-model-circuit-breaker.test.ts`、`gateway-error-response.test.ts`、`route-attempt-planner.test.ts` 等）。
