# 模型目录与腾讯云 TokenHub 对齐手册

> 最近一次对齐：2026-11-09（控制台 `DescribeModelList` 实测 + 产品页价格折算）
> 同步方式（2026-12-21 起）：**不加产品按钮、不落库腾讯云 CAM 凭据**。维护者 / AI 直接通过 Chrome DevTools MCP 操作用户已登录腾讯云控制台的浏览器，抓取 `DescribeModelList` 与模型能力数据后本地比对、写入网关；详见第一节与第四节（另见第十二节字段边界说明）。
> 适用对象：`campus-tokenhub` 本地 OctaFuse 网关（Proxy `:8790` / Admin `:8789`）里的 `models` + `model_routes`

这份文档解决一件事：**腾讯云调价或上/下线模型后，怎么把网关里的目录重新对齐，以及对齐时哪些字段能信、哪些是坑。**

---

## 一、数据从哪来（唯一权威源）

模型广场页面 `https://console.cloud.tencent.com/tokenhub/models` 本身不展示全部字段，真正权威的是它背后的接口：

```
POST https://console.cloud.tencent.com/cgi/capi?cmd=DescribeModelList&action=delegate
     &serviceType=tokenhub&secure=1&version=3&json=1&dictId=3216&sts=1
     &uin=<你的 uin>&ownerUin=<owner uin>&csrfCode=<页面里的 csrfCode>

body: {"regionId":1,"serviceType":"tokenhub","cmd":"DescribeModelList",
       "data":{"Version":"2026-03-22","Offset":0,"Limit":100,"Source":"Model","Language":"zh-CN"}}
```

- `Limit` **必须 < 100**，超过直接返回 `InvalidParameter: Limit must be less than 100`
- 当前 `TotalCount = 126`，即需要 `Offset=0` 和 `Offset=100` 两次
- 该接口要登录态（Cookie），**只能在你已登录的浏览器里发**，不能拿 API Key 调

### 直接抓用户已登录的浏览器控制台（2026-12-21 起的同步方式）

1. 用 **Chrome DevTools MCP**（`mcp__chrome-devtools__*`）连接用户自己的 Chrome：先 `list_pages` 找到 `https://console.cloud.tencent.com/tokenhub/models`（没有就新开该页并确认已登录腾讯云控制台）。不要用 IDE 内置浏览器或 Playwright 另起 profile，它们没有用户的登录态。
2. 在该页面用下面的脚本请求 `DescribeModelList`（或从 Network 面板里任意一条 `capi` 请求复制 `uin` / `ownerUin` / `csrfCode`）。脚本通过 `credentials: 'include'` 复用登录态，不需要 TokenHub API Key，也不需要 SecretId/SecretKey。

```js
const csrf = window.__csrfCode
  || document.cookie.match(/(?:^|;\s*)qcmainCSRFToken=([^;]+)/)?.[1]
  || new URL([...performance.getEntriesByType('resource')]
       .map((e) => e.name).find((n) => n.includes('csrfCode=')) ?? 'https://x/')
       .searchParams.get('csrfCode')
  || '';

const url = 'https://console.cloud.tencent.com/cgi/capi?cmd=DescribeModelList&action=delegate&serviceType=tokenhub&secure=1&version=3&json=1&dictId=3216&sts=1'
  + '&uin=' + (document.cookie.match(/(?:^|;\s*)uin=o?(\d+)/)?.[1] ?? '')
  + '&ownerUin=' + (document.cookie.match(/ownerUin=O?([0-9A-Za-z]+)/)?.[1] ?? '')
  + '&csrfCode=' + csrf;

const get = async (offset) => {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
    credentials: 'include',
    body: JSON.stringify({
      regionId: 1, serviceType: 'tokenhub', cmd: 'DescribeModelList',
      data: { Version: '2026-03-22', Offset: offset, Limit: 100, Source: 'Model', Language: 'zh-CN' },
    }),
  });
  const j = await r.json();
  return j.data.data.Response.ModelSet;
};

const all = [...(await get(0)), ...(await get(100))];
console.table(all.map((m) => ({
  id: m.ModelId,
  name: m.DisplayName,
  brand: m.Brand,
  type: m.ModelType,          // Text / Vision / Multimodal / Embedding / Speech
  status: m.Status,           // online / pre-offline / discontinued
  releaseAt: m.ReleaseAt,
  ctx: m.ModelSpec?.ContextLength,
  maxIn: m.ModelSpec?.MaxInputToken,
  maxOut: m.ModelSpec?.MaxOutputToken,
  tags: (m.Tags || []).join(' / '),   // 深度思考、Function Calling 等能力标签
  charge: (m.ModelChargingInfo || []).map((c) => `${c.Type}|${c.Name || ''}|` +
    (c.ChargingItems || []).map((i) => `${i.PriceName}=${i.Price}${i.PriceUnit}${i.PeakPrice ? `(高峰 ${i.PeakPrice})` : ''}`).join(',')).join(' ; '),
})));
copy(JSON.stringify(all));
```

> `Limit` 必须 `< 100`；`TotalCount` 超过 100 时继续用 `Offset=100` 等翻页。`csrfCode` 也可直接从 Network 里任意一条 `capi` 请求的 URL 复制（形如 `csrfCode=793510004`）；`window.__csrfCode` 为空时优先取 cookie 里的 `qcmainCSRFToken`。若在 MCP 注入上下文里 `fetch` 不可用，改在 DevTools Console 执行本脚本，或用 `XMLHttpRequest`（带 `withCredentials = true`）发同一条请求。

### 工具调用 / 深度思考 / 思考模式能力

`DescribeModelList` 的 `ModelSpec`、`ModelChargingInfo` 只覆盖规格与计费；能力项按下面方式获取与映射：

| 需要同步的数据 | 来源 | 落点 / 备注 |
| --- | --- | --- |
| 是否支持工具调用 | 控制台能力「Function Calling」/ `Tags`，或管控面 `DescribeModelCapabilityList` 的 `FunctionCall` | 写入模型 `metadata.supportsToolCall` |
| 是否支持思考 | `Tags` 含「深度思考」，或能力 `DeepThink` | 写入 `metadata.supportsReasoning` |
| 思考能否关闭 / 是否仅思考模式 | 能力 `ThinkTypeSwitchable` / `ThinkTypeNonSwitchable`（以及模型族特性） | 写入 `metadata.canDisableThinking` / `metadata.onlyReasoning` |
| 支持的思考级别、默认思考级别 | **TokenHub 接口不返回**，继续维护在 `src/lib/onboarding/model-catalog.ts` 的 `catalogReasoningSpec` | 写入 `metadata.reasoning`，并供 WorkBuddy 配置提示词使用 |
| 结构化输出 / 缓存 / 联网搜索 / 角色扮演 / API 协议 | 能力 `StructOutput`、`Cache`、`WebSearch`、`RolePlay`、`CompletionsAPI`、`AnthropicAPI`、`ResponsesAPI` | 写入 `metadata.capabilities` |
| 输入 / 输出模态 | 能力 `InputText/Image/Video/Audio/File`、`Output*` | `input_modalities` / `output_modalities` |

完整的 `DescribeModelCapabilityList`（域名 `tokenhub.tencentcloudapi.com`、`Version=2026-03-22`）走腾讯云 API 3.0 的 TC3 签名，需要账号 SecretId/SecretKey；**本次同步方案不接这个 API 接口**，以已登录控制台页面的「能力支持」展示 / `Tags` 为准，必要时用官方模型列表页（`130051`）核对。若后续要全自动拉能力列表，再单独评估是否引入 TC3 客户端（仓库已有 `src/lib/tencent/signature.ts` 可复用）。

---

## 二、字段口径（对齐时最容易错的地方）

| 控制台字段 | 含义 | 网关落点 |
| --- | --- | --- |
| `ModelSpec.ContextLength` | 上下文窗口（`1024K` / `1M` / `44k` 这种字符串） | `models.context_window`（换成数字：1024K→1024000，1M→1000000） |
| `ModelSpec.MaxInputToken` | 最大输入 | **网关没有独立列**，可记在 `models.metadata.maxInputTokens` 或本表里 |
| `ModelSpec.MaxOutputToken` | 最大输出 | `models.max_tokens` |
| `ModelChargingInfo[].ChargingItems` | 单价，单位 `元/百万tokens` | `models.pricing_profile.tiers` |
| `ModelChargingInfo[].Type` | `Uniform` 单档 / `Tiered` 阶梯 | `Tiered` 必须落成多档 `tiers` |
| `ModelType=Vision` 且价格是 `Token 10` | **不是真实单价** | 见下文“图像/视频/3D 的坑” |
| `Status` | `online` / `pre-offline` / `discontinued` | 非 `online` 不建路由 |

### 1. “闲时价”= DeepSeek 原厂直供的峰谷价

`DescribeModelList` 里 DeepSeek 系列只返回**一组**价格，那是**空闲时段价**。产品页把两档都写出来了：

| 模型 | 空闲时段（输入/输出/缓存） | 高峰时段 |
| --- | --- | --- |
| `deepseek/deepseek-flash`、`deepseek/deepseek-v4-flash-vision-exp`、`deepseek-v4.1-flash` | 1 / 4 / 0.02 | 2 / 8 / 0.04（= 空闲 ×2） |

高峰时段：**北京时间工作日 09:00–12:00、14:00–18:00**，其余时间和周末全天为空闲。

网关里的落法（**基准价填高峰价，闲时给 0.5 倍**）：

```json
"pricing_profile": {
  "tiers": [{ "upto": null, "input_price": 2, "output_price": 8, "cache_read_price": 0.04 }],
  "schedule": [
    {"start":"00:00","end":"09:00","factor":0.5,"days":[1,2,3,4,5]},
    {"start":"12:00","end":"14:00","factor":0.5,"days":[1,2,3,4,5]},
    {"start":"18:00","end":"24:00","factor":0.5,"days":[1,2,3,4,5]},
    {"start":"00:00","end":"24:00","factor":0.5,"days":[6,7]}
  ]
}
```

创建/修改这类路由时，`model_routes.price_override.schedule` 必须给**窗口相同、factor=1** 的 `charged` / `metered`，否则网关报
`Route time windows must match the model catalog schedule exactly`。

> **不要给 Hy4 加时段。** Hy4 是 `6 / 18 / 0.3` 一口价，页面上那个“5 折”是**限时活动**（至 2026-12-31），不是峰谷，用路由侧 `provider_factor=0.5` 表达。

### 2. 图像/视频/3D/语音的 `Token 10 元/百万tokens` 不是真单价

`DescribeModelList` 对多模态生成类模型统一返回 `Token 10 元/百万tokens`，只是占位。真实价格要按产品页的“规格 → token 用量 → 折合参考价”换算，例如：

| 模型 | 规格 | token 用量 | 折合 |
| --- | --- | --- | --- |
| Hy-Image-3.5-preview | 1K / 2K | 15,000 tokens/张 | 0.15 元/张 |
| Hy-Image-3.5-preview | 4K | 20,000 tokens/张 | 0.20 元/张 |
| Kling-Video-v4 | 720P 无参考 | 100,000 tokens/秒 | 1 元/秒 |
| Hy-ASR-3.0-Preview | — | 22 tokens/秒 | 0.00022 元/秒 |

所以图像模型在网关里用 `image_billing_mode: "per_image"` + `image.default`（元/张），**不能**照抄 `10`。

### 3. 阶梯价要落成多档 `tiers`

`MiniMax-M3` 是典型：

| 档位 | 输入 | 输出 | 缓存 |
| --- | --- | --- | --- |
| 输入 ≤ 512k | 2.1 | 8.4 | 0.42 |
| 输入 > 512k | 4.2 | 16.8 | 0.84 |

```json
"tiers": [
  { "upto": 524288, "label": "输入≤512k", "input_price": 2.1, "output_price": 8.4, "cache_read_price": 0.42 },
  { "upto": null,   "label": "输入>512k", "input_price": 4.2, "output_price": 16.8, "cache_read_price": 0.84 }
]
```

末档 `upto` 必须是 `null`，非末档必须是有限数字。

### 4. 缓存写入价只有单字段

`Kimi K3.1 Pro` 控制台给 `WriteCache5Min=13`、`WriteCache1Hour=26`，网关 `tiers` 只有 `cache_write_price` 一个字段，取 **5 分钟档 13**，长缓存价差记在这里备查。

---

## 三、当前目录快照（2026-11-09 对齐后）

`GET http://127.0.0.1:8790/catalog/models` 返回 **20 个可用模型**（另有 `hy3` 模型已建但路由停用）。
价格单位：元/百万 tokens；`—` 表示控制台没有该项。

| 模型 ID | 品牌 | 上下文 | 最大输入 | 最大输出 | 标准/空闲（输入·输出·缓存） | 高峰 | 网关落点 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `hy4` | 混元 | 1024k | 960k | 64k | 6 · 18 · 0.3 | — | 目录价 + 路由 `provider_factor=0.5`（活动至 2026-12-31） |
| `hy3` | 混元 | 256k | 192k | 128k | 1 · 4 · 0.25 | — | 同左，**路由 disabled**（上游 401008） |
| `hy-vision-2.0-instruct` | 混元 | 44k | 24k | 16k | 7.5 · 17.5 · — | — | 一致 |
| `hunyuan-turbos-vision-video-20250728` | 混元 | 32k | 24k | 8k | 3 · 9 · — | — | 一致（上下文已由 24k 修为 32k） |
| `deepseek/deepseek-flash` | DeepSeek | 1024k | 1024k | 384k | 1 · 4 · 0.02 | 2 · 8 · 0.04 | 基价 2/8/0.04 + 闲时 0.5 |
| `deepseek/deepseek-v4-flash-vision-exp` | DeepSeek | 1024k | 1024k | 384k | 1 · 4 · 0.02 | 2 · 8 · 0.04 | 同上 |
| `deepseek-v4.1-flash` | DeepSeek | 1024k | 1024k | 348k | 1 · 4 · 0.02 | 2 · 8 · 0.04 | 同上 |
| `glm-5.2` | 智谱 | 1M | 1024k | 128k | 8 · 28 · 2 | — | 一致 |
| `glm-5.3` | 智谱 | 1024k | 1024k | 128k | 8 · 28 · 2 | — | 一致 |
| `glm-5.3-flash` | 智谱 | 1024k | 1024k | 128k | 0.8 · 2.8 · 0.23 | — | 一致 |
| `glm-5.3-flashx` | 智谱 | 1024k | 1024k | 128k | 2 · 7 · 0.57 | — | 一致 |
| `kimi-k3` | 月之暗面 | 1M | 1M | 1M | 20 · 100 · 2 | — | 一致 |
| `kimi-k3.1-pro` | 月之暗面 | 1024k | 1024k | 1024k | 13 · 68 · 1.3（写缓存 13 / 26） | — | 已补 `cache_write_price=13` |
| `kimi-k2.7-code` | 月之暗面 | 256k | 256k | 256k | 6.5 · 27 · 1.3 | — | 一致 |
| `minimax-m3` | MiniMax | 1M | 1M | 1M | ≤512k：2.1 · 8.4 · 0.42；>512k：4.2 · 16.8 · 0.84 | — | 已改为两档阶梯 |
| `minimax-m3.1-flash` | MiniMax | 1024k | 1024k | 512k | 1 · 4 · 0.1 | — | 一致 |
| `mimo-v2.6-pro` | 小米 | 1024k | — | 128k | 3 · 6 · 0.025 | — | 一致 |
| `mimo-v2.6-flash` | 小米 | 1024k | — | 128k | 1 · 2 · 0.02 | — | 一致 |
| `kinfra-text-embedding-4b` | kinfra | 32k | 32k | — | 文本输入 0.6 | — | 已改为 0.6（原占位 0.1），上下文 32k |
| `seedream-image-v5.0-flash` | Seedream | — | — | — | 10 元/百万 token ≈ 15,000 token/张 → **0.15 元/张** | — | `per_image` 0.15；路由挂**专用 provider**，capability 模板指向 `/v1/wand/si-image/generation`（见第六节；仅文生图，图生图暂不支持） |
| `kling-image-v3` | 可灵 | — | — | — | 10 元/百万 token，约 20,000 token/张 → **0.2 元/张**（折算待确认） | — | `per_image` 0.2；**暂不支持**：上游是异步任务，路由 `status=disabled`，模型不在目录（见第六节） |

### 本次修正的 6 处

| # | 对象 | 原值 | 现值 | 原因 |
| --- | --- | --- | --- | --- |
| 1 | `hy4` 定价 | 6/18/0.3 + 4 段闲时窗口 | 6/18/0.3（无时段） | Hy4 无峰谷，5 折是限时活动，不该用 schedule 表达 |
| 2 | `hy4` 路由 | 带 `schedule`（factor 1） | 仅 `provider_factor=0.5` | 同上，避免重复口径 |
| 3 | `minimax-m3` | 单档 2.1/8.4 | 两档（≤512k / >512k） | 控制台 `Type=Tiered` |
| 4 | `hunyuan-turbos-vision-video` | 上下文 24k | 32k | 控制台 `ContextLength=32k` |
| 5 | `kinfra-text-embedding-4b` | 输入价 0.1（占位）、无上下文 | 0.6、上下文 32k | 控制台 `TextInput=0.6` |
| 6 | `kimi-k3.1-pro` | 无缓存写入价 | `cache_write_price=13` | 控制台 `WriteCache5Min=13` |

---

## 四、复核对齐的操作流程

腾讯每次调价/上架后，按这四步走（同步入口固定为「已登录浏览器控制台」，不加页面按钮）：

### Step 1. 拉控制台快照

用 Chrome DevTools MCP 连用户已登录的 Chrome，按第一节脚本从 `console.cloud.tencent.com/tokenhub/models` 抓 `DescribeModelList`（`copy(JSON.stringify(all))`），存成临时快照 `tokenhub-YYYY-MM-DD.json`（临时文件不要入库）；同时记录每个模型的控制台能力项（工具调用 / 深度思考 / 思考是否可关闭 / 输入输出模态）。若 `TotalCount > 100`，按 `Offset` 翻页取全。

### Step 2. 拉网关现状

```bash
curl -s http://127.0.0.1:8790/catalog/models \
  | python3 -c "import json,sys;[print(m['id'], m['context_window'], m['max_tokens'], json.dumps(m.get('pricing_profile'), ensure_ascii=False), json.dumps(m.get('metadata'), ensure_ascii=False)) for m in json.load(sys.stdin)['data']]"
```

### Step 3. 逐条比对，只改有差异的字段

- 上下文/最大输出：`PATCH /api/admin/models/:id` 传 `context_window` / `max_tokens`（`ContextLength` / `MaxOutputToken` 的 `1024k`、`1M` 字符串要先换算成整数；`MaxInputToken` 可记到 `metadata.maxInputTokens`）
- 模态：`PATCH /api/admin/models/:id` 传 `input_modalities` / `output_modalities`
- 能力（工具/思考/思考级别）：`PATCH /api/admin/models/:id` 传 `metadata`（JSON 字符串）。建议结构：
  ```json
  {"supportsToolCall":true,"supportsReasoning":true,"canDisableThinking":false,"onlyReasoning":true,
   "maxInputTokens":1024000,"capabilities":["DeepThink","FunctionCall","StructOutput","Cache"],
   "reasoning":{"defaultEffort":"low","supportedEfforts":["low","high"],"canDisableThinking":false}}
  ```
  其中 `reasoning` 的级别值来自 `catalogReasoningSpec`，不是 `DescribeModelList` 返回值；能力变化后同步改 `src/lib/onboarding/model-catalog.ts` 并导出新 preset。
- 价格：`PATCH /api/admin/models/:id` 传完整 `pricing_profile`（会整体覆盖，务必带全 `tiers`；仅同步 `.online` 且计费方式可落到网关的模型，图片/视频等占位 token 价跳过或单独按张换算）
- 高峰价（`ChargingItems[].PeakPrice`）：DeepSeek 系列在模型 `pricing_profile.tiers` 写高峰价、`schedule` 写闲时 0.5 倍，路由侧 `price_override.schedule` 给窗口相同、factor=1 的 `charged`/`metered`；活动折扣走 `provider_factor`
- 活动折扣：`PATCH /api/admin/routes/:route_id` 传 `price_override`

```bash
# 改规格/价格（幂等覆盖）
curl -X PATCH http://127.0.0.1:8789/api/admin/models/hy4 \
  -H "Authorization: Bearer sk-dev-admin-key" -H 'Content-Type: application/json' \
  -d '{"context_window":1024000,"max_tokens":64000,
       "pricing_profile":{"tiers":[{"upto":null,"label":null,"input_price":6,"output_price":18,"cache_read_price":0.3}]}}'

# 改能力/思考模式（metadata 传 JSON 字符串）
curl -X PATCH http://127.0.0.1:8789/api/admin/models/glm-5.4 \
  -H "Authorization: Bearer sk-dev-admin-key" -H 'Content-Type: application/json' \
  -d '{"metadata":"{\"supportsToolCall\":true,\"supportsReasoning\":true,\"canDisableThinking\":false,\"onlyReasoning\":true,\"reasoning\":{\"defaultEffort\":\"low\",\"supportedEfforts\":[\"low\",\"high\"],\"canDisableThinking\":false}}"}'

# 改活动倍数（provider_factor）
curl -X PATCH http://127.0.0.1:8789/api/admin/routes/<route_id> \
  -H "Authorization: Bearer sk-dev-admin-key" -H 'Content-Type: application/json' \
  -d '{"price_override":{"charged_factor":1,"metered_factor":1,"provider_factor":0.5,
        "provider_factor_starts_at":"2026-11-05T00:00:00.000Z","provider_factor_expires_at":"2026-12-31T15:59:59.000Z"}}'
```

> 未知路由 ID 先查：`curl "http://127.0.0.1:8789/api/admin/routes?model_id=hy4" -H "Authorization: Bearer sk-dev-admin-key"`

### Step 4. 等缓存 + 验证

- 网关目录缓存 **45 秒**，门户进程内缓存 **15 秒**（文档旧处写 60 秒是历史值）
- 验证：`curl -s http://127.0.0.1:8790/catalog/models | python3 -c "import json,sys;print(len(json.load(sys.stdin)['data']))"`
- 页面：`http://localhost:3000/models` 应显示 `共 N 个可用模型`，点进详情看「当前价格 / 时段 / 限时折扣」；WorkBuddy 配置中的思考模式字段以 `catalogReasoningSpec` 为准
- 对齐完成后清理临时快照，并按第五节第 6 条导出新 preset

---

## 五、已知限制与待办

1. **视频 / 语音 / 3D / 音乐不进目录**：OctaFuse 的适配器 operation 是封闭枚举，没有 video / audio-speech 对应项（上游也没有 `/v1/audio/*`），网关路由不到。控制台里这些模型（`hy-video-v1.5`、`kling-video-*`、`hy-3d-*`、`minimax-speech-*` 等）**不要导入**。
2. **图像模型需要控制台开“在线推理-后付费”**：未开通会返回 402（`401007`/`401008`），而网关把 401/402/403 一律当鉴权失败，**整个供应商熔断 5 分钟**，连 LLM 一起 429。要么开通后付费，要么在 Octafuse 网关侧下线该模型；门户不再提供模型过滤白名单。
3. **`hy3` 目前不可用**：控制台显示 `online`，但调用返回 `401008 免费体验额度已耗尽且未开启后付费`。模型和路由已建好，路由 `status=disabled`；开通后把路由改回 `active` 即可恢复。
4. **最大输入 token 不落库**：网关模型只有 `context_window` 和 `max_tokens`，`MaxInputToken`（如 Hy4 的 960k）只在本表里记录，改价时别把它和上下文搞混。
5. **`kling-image-v3` 的按张换算未在控制台确认**：目前按其 10 元/百万 token × 20,000 token/张 = 0.2 元/张，若控制台给出别的 token 用量要回改。
6. **目录的唯一版本化副本在门户仓库**：`src/lib/onboarding/presets/tokenhub-<日期>.json`（由
   `scripts/export-tokenhub-preset.mjs` 从已对齐的网关导出，不含密钥）。本机库只服务当前实例；
   重建环境时先初始化向导导入 preset，或手工执行 `POST /api/setup/apply`。对齐完价格后记得导出新 preset 并
   更新 `src/lib/onboarding/preset.ts` 的 import。
7. **门户文案口径**：`src/lib/pricing/schedule.ts` 的 `scheduleHint` 只识别“折扣窗口”，高峰时段落在窗口外，卡片会显示「当前其他时段；高峰为工作日 9:00–12:00、14:00–18:00」。价格本身是对的（高峰按基准价），只是文案把高峰叫成“其他时段”，后续可改成「当前高峰 / 当前闲时」。

---

## 六、TokenHub 生图不走 OpenAI 兼容路径（2026-11-09 踩坑）

`GET /v1/models` 里能查到 `seedream-image-v5.0-flash`（`status=online`），但拿它调
`POST https://tokenhub.tencentmaas.com/v1/images/generations` 会直接返回：

```
400 {"error":{"code":"400004","type":"gateway_error",
  "message_zh":"请求中的模型或服务 ID seedream-image-v5.0-flash 不存在…服务 ID 可在控制台的在线推理服务列表中查看"}}
```

**原因**：TokenHub 的 `/v1/images/generations` 只服务**控制台「在线推理」里创建的专属服务 ID**（`svc-…` 这类），
不接受模型广场的模型名。图像模型各自有厂商原生端点，必须按模型走对应路径：

| 模型 | 上游接口 | 形态 |
| --- | --- | --- |
| `seedream-image-v5.0-pro` / `-flash` / `-lite` | `POST /v1/wand/si-image/generation` | 同步，返回 `data[].url` |
| `hy-image-v3.5-preview` 等混元生图 | 混元原生生图接口 | 同步 |
| `kling-image-v3` / `-o1` / `-v3-omni` | `POST /v1/wand/kling-image/generation` + `GET /v1/wand/kling-image/tasks/{task_id}` | **异步**，需轮询 |
| `vidu-image-q2` | 异步任务 + 轮询 | **异步** |

### 网关侧的落地方式（capability 模板）

`providers.endpoints` 支持按 capability 写**完整 URL 模板**（capability 优先于 `base` 派生），字段形如：

```json
{"openai":{"base":"https://tokenhub.tencentmaas.com/v1",
  "endpoints":{"images.generations":"https://tokenhub.tencentmaas.com/v1/wand/si-image/generation"}}}
```

因为 `kling-image-v3` 与 Seedream 共用同一个 provider 行，直接改主 provider 会连带把可灵也指到 Seedream 端点，
所以**给 Seedream 单开一个 provider**（`Tencent TokenHub (Seedream)`，同 key、同 base + 上面的 capability 模板），
再把 `seedream-image-v5.0-flash` 的路由 `provider_id` 指过去：

```bash
# 1) 建专用 provider（endpoints 传对象，不要传字符串）
curl -X POST http://127.0.0.1:8789/api/admin/providers \
  -H "Authorization: Bearer sk-dev-admin-key" -H 'Content-Type: application/json' \
  -d '{"name":"Tencent TokenHub (Seedream)","kind":"__custom__","status":"active","api_key":"<同 TokenHub key>",
       "endpoints":{"openai":{"base":"https://tokenhub.tencentmaas.com/v1",
         "endpoints":{"images.generations":"https://tokenhub.tencentmaas.com/v1/wand/si-image/generation"}}}}'

# 2) 路由改绑（PATCH 只传 provider_id 即可，其余字段保持）
curl -X PATCH http://127.0.0.1:8789/api/admin/routes/0602159f-ea12-4b38-a6c2-99da90bda97c \
  -H "Authorization: Bearer sk-dev-admin-key" -H 'Content-Type: application/json' \
  -d '{"provider_id":"<新 provider id>"}'
```

验证（应返回 `data[].url`，日志里 `upstream generations POST …/v1/wand/si-image/generation status=200`，
按张计费 `charged=0.15`）：

```bash
curl -X POST http://127.0.0.1:8790/v1/images/generations \
  -H "Authorization: Bearer <门户/网关 sk->" -H 'Content-Type: application/json' \
  -d '{"model":"seedream-image-v5.0-flash","prompt":"一只在图书馆看书的橘猫","n":1}'
```

### 6.1 可灵 / 图生图：暂不支持（2026-11-09 已回退）

**当前状态**

| 能力 | 现状 | 表现 |
| --- | --- | --- |
| `kling-image-v3` 文生图 | **不支持**：路由 `status=disabled`，模型已从目录移除 | `404 {"error":"No available route"}` |
| `/v1/images/edits`（Seedream 参考生图） | **不支持**：路由与 surface 已删除 | `404 {"error":"No available route"}` |

**为什么回退**：这两项都需要**改网关源码**（新增 `images.generations.tasks` 能力、`tokenhub-wand-image-edit`
转换适配器、`GET /v1/images/tasks/:taskId` 路由）。而网关源码在 `local-stack/octafuse-gateway`，
被 `.gitignore` 排除在门户仓库之外，改完无法随门户一起提交，所以只保留本地不可维护的改动没有意义，已整体回退。

**将来要接时的最小改动清单**（在能提交的网关仓库里做）

1. `packages/core/src/provider-endpoints.ts`
   - 新增 capability `images.generations.tasks`（类型 + `OPENAI_ENDPOINT_CAPABILITIES`），模板必须含 `{task_id}`
   - 写 `validateAndNormalizeProviderEndpoints` 的占位符校验、`resolveUpstreamEndpoint` 的 taskId 必填校验
2. `packages/core/src/adapters/registry.ts`
   - 新增转换适配器 `tokenhub-wand-image-edit`：`images.edits`(multipart) → 上游 `images.generations`
3. `packages/proxy/src/services/egress/tokenhub-wand-image-driver.ts`
   - multipart 转 JSON：`{model, prompt, images: ["data:image/png;base64,..."], size?}`
4. `packages/proxy/src/services/egress/dispatch-table.ts` + `proxy.ts`
   - 新增 `dispatchImageEdits`，按 `route.adapter` 分派
5. `packages/proxy/src/routes/v1/images.ts`
   - 新增 `GET /tasks/:taskId?model=`：填 `{task_id}` 模板转发；`task_status=succeed` 时按图张数扣费（同 task 去重）
   - 提交响应含 `data.task_id` 时按「异步受理」判定成功，不要报 `Upstream returned no image data`
6. admin：供应商端点新增「生图任务查询」字段（`images_generations_tasks`）+ 四语文案 + `adapterGuides` 文案

**保留的部分**：`seedream-image-v5.0-flash` 文生图仍走专用 provider `Tencent TokenHub (Seedream)`
（`images.generations` → `https://tokenhub.tencentmaas.com/v1/wand/si-image/generation`），不受本次回退影响。

### 6.2 仍未解决

- **`kling-image-v3` 按张价格**：仍按 10 元/百万 token × 20,000 token/张 = 0.2 元/张估算，未在控制台复核；
  重新启用路由前建议先确认单价口径。
- **onboarding preset 无法表达专用 provider / 额外路由**：`src/lib/onboarding/presets/*.json` 的 `provider` 是单对象，
  没有 provider 数组与 `route.providerId`，重建环境后需要手工补 Seedream provider（含 `images.generations` 模板）。
- **管理员在 UI 里保存 provider 会覆盖 capability 模板**：只填 Base URL 保存会丢模板，
  改价/改 key 时注意别把 `images.generations` 的完整 URL 清空。

---

## 七、2026-11-18 输入模态对齐（模型集市分类前置）

### 起因

模型集市加分类时发现：`deepseek-v4.1-flash`、`deepseek/deepseek-flash`、`hy4` 在网关里
`input_modalities` 都是 `["text"]`，与官方「能力支持 = 图片理解」不符。这不是分类代码写错，
而是数据没对齐。

### 数据来源

`https://cloud.tencent.com/document/product/1823/130051`（模型列表，2026-11-17 更新）的
「能力支持」列，能力名与控制台 `ModelType` 同源：

| 官方能力 | `input_modalities` |
| --- | --- |
| 图片理解 | `["text","image"]` |
| 图片和视频理解 / 图片、视频理解 | `["text","image","video"]` |
| 多模态理解 | 按控制台模态，常见 `["text","image","video"]` 或 `["text","image","audio","video"]` |
| 视频理解 | `["text","video"]` |
| 无视觉能力（深度思考/结构化输出/FC/缓存） | `["text"]` |
| 向量模型 / 图像生成 | 按输出模态，见 `output_modalities` |

### 本次改动

| 对象 | 原值 | 现值 |
| --- | --- | --- |
| `deepseek-v4.1-flash` | `["text"]` | `["text","image"]` |
| `deepseek/deepseek-flash` | `["text"]` | `["text","image"]` |
| `hy4` | `["text"]` | `["text","image"]` |

- 用 `PATCH /api/admin/models/:id` 写入（带斜杠的 id 必须 URL 编码：`deepseek%2Fdeepseek-flash`，
  否则 404）；`src/lib/onboarding/preset.ts` 里补登记的 `deepseek-v4.1-flash-1017` 同步改为 `["text","image"]`。
- 重新导出 preset 为 `src/lib/onboarding/presets/tokenhub-2026-11-18.json`（22 个模型，比上一版多
  `seedream-image-v5.0-pro`），`preset.ts` 的 import 已切过去。旧版 `tokenhub-2026-11-09.json` 保留备查。
- 其余模型的模态与官方能力列一致（`glm-5.3-flash*` 额外带 `file`，官方未写但无害，未动）。

### 连带影响（有意为之）

`PlaygroundClient` 用 `input_modalities` 判断能否上传图片/视频，模型详情页也会展示「输入模态」。
改完上面三个模型后，调试台对它们开放了传图入口，详情页不再显示成纯文本。

### 分类口径（`src/lib/gateway/catalog-category.ts`）

集市 tab 只按**输出模态**切三类：对话 / 向量 / 图像生成。
不给「文本 / 多模态」单独立 tab —— 官方能力列里 21 个模型只有 `glm-5.2`、`glm-5.3` 是纯文本，
单立 tab 反而多一个只有两个模型的空分类；「是否多模态」改用卡片上的能力标签
（`纯文本` / `图片理解` / `视频理解` / `语音理解`）表达。

**不要用 `input_modalities` 判「多模态」**：网关 `packages/core/src/db/model-kind.ts` 的注释已写明
「多模态 LLM 不能用 input 含 image/audio 判断」，而且历史数据里普遍只填了 `text`。

---

## 八、2026-11-19 生产网关对齐 + 重跑初始化自动补模态

### 现象

生产网关（`https://api.aiedu.tencent.com/tokenhub`）里 `deepseek-v4.1-flash`、`hy4` 的
`input_modalities` 仍是 `["text"]`，接入指南的「图片输入」只能显示「不勾选」。

### 根因

生产是 2026-11-11 用旧版清单（`tokenhub-2026-11-09.json`，当时这两个模型还是 `["text"]`）初始化的。
第七节修正的是**清单**与**本地网关**，而重跑初始化时 `plan.ts` 对已存在模型一律
`skip`（未勾「强制覆盖」），模态永远不会被补上——定价没变，能力标识却一直是老的。

### 改动

1. **生产数据**：`PATCH /tokenhub/admin/api/admin/models/:id`，只传 `input_modalities`：

   | 模型 | 原值 | 现值 |
   | --- | --- | --- |
   | `deepseek-v4.1-flash` | `["text"]` | `["text","image"]` |
   | `hy4` | `["text"]` | `["text","image"]` |

2. **重跑不再漏补**：`src/lib/onboarding/plan.ts` 增加模态比对，**即使没勾「强制覆盖」**，
   只要 `input_modalities` / `output_modalities` 与清单不一致就产出 `update`；
   `apply.ts` 在这种非强制场景只 PATCH 模态字段，不碰定价、上下文与折扣。
3. **静态目录修正**（`src/lib/onboarding/model-catalog.ts`，供「清单外」模型导入用）：
   - `hunyuan-turbos-vision-video-20250728`：`["text","image","video"]` → `["text","video"]`
     （官方写明是**视频理解**模型，CloudBase 能力表也标图片 ❌）
   - `glm-5.3-flash` / `glm-5.3-flashx` 补 `file`（官方支持文档类文件输入，与 preset 对齐）
   - `MODEL_CATALOG_VERSION` → `2026-11-17`，核对日期 → `2026-11-19`

### 口径核对结果（2026-11-19）

官方 `130051`「能力支持」列与生产 11 个模型逐条对比，除上面两个外均一致：

| 模型 | 官方能力 | `input_modalities` |
| --- | --- | --- |
| `hy4` / `deepseek-v4.1-flash` / `deepseek-v4.1-flash-1017` | 图片理解 | `text,image` |
| `glm-5.3-flash` | 多模态理解（图片、视频、文件） | `text,image,video,file` |
| `glm-5.3` | 深度思考 / 结构化输出 / FC / 缓存 | `text` |
| `hy-vision-2.0-instruct` | 图生文 | `text,image` |
| `kimi-k3.1-pro` / `minimax-m3` | 图片、视频理解 | `text,image,video` |
| `kling-image-v3` / `seedream-image-v5.0-flash` | 文生图、图生图 | `text,image`（输出 `image`） |
| `kinfra-text-embedding-4b` | 文本向量 | `text`（输出 `embedding`） |

以后新上线模型只在清单里补，然后**重跑一次初始化**即可；无需再手工 PATCH。

---

## 九、2026-11-27 接入指南「思考模式」（supportsReasoning）

### 起因

接入指南生成的 WorkBuddy `models.json` 里 `supportsReasoning` 一直是硬编码 `false`，
连 GLM-5.3、DeepSeek V4 这类官方标注「深度思考」的模型也被关掉，写进去后客户端看不到思考过程。

### 数据来源与判定

网关 `/v1/models` **不返回**思考能力（`packages/proxy/src/routes/v1/models.ts` 明确写「由客户端维护」），
因此按官方 `130051`「能力支持」列的「深度思考」标注，预置在
`src/lib/onboarding/model-catalog.ts` 的 `REASONING_MODEL_IDS`，由 `catalogSupportsReasoning(id)` 查询：

| 类别 | 结论 |
| --- | --- |
| Hy4 / Hy4 preview / Hy3 | 支持（官方写「保留式思考」） |
| DeepSeek V4 全系列（含原厂直供 `deepseek/*`、Vision-Exp、V4-Pro） | 支持 |
| GLM-5.2 / 5.3 / 5.3-Flash / 5.3-FlashX、GLM-5V-Turbo | 支持 |
| Kimi K2.6 / K2.7 / K2.8 / K3 / K3.1（含 HighSpeed） | 支持 |
| MiniMax M2.7 / M3 / M3.1-Flash | 支持 |
| MiMo V2.5-Pro / V2.6-Pro / V2.6-Flash | 支持 |
| Step 5 Preview | 支持 |
| HY-Vision-1.5-Thinking（`hunyuan-t1-vision-20250916`） | 支持 |
| HY-Vision-2.0-Instruct | 不支持（官方写「快思考模型」） |
| HY-Vision-Video（`hunyuan-turbos-vision-video-20250728`） | 不支持（只有视频理解） |
| Hy-MT2 翻译、Hy-Role 角色扮演、YT-VITA | 不支持 |
| 图像 / 视频 / 语音 / 3D / 音乐 / 向量 | 不适用（本来就不能接 WorkBuddy） |

不在表里的模型一律按不支持处理：勾了思考模式却拿不到 `reasoning_content` 比不勾更糟。

### 改动

1. `model-catalog.ts`：新增 `REASONING_MODEL_IDS` 与 `catalogSupportsReasoning()`，核对日期更新为 2026-11-27。
2. `lib/guide/chat-models.ts`：`loadChatModels()` 返回的 `GuideModel` 增加 `supportsReasoning`。
3. `lib/guide/workbuddy.ts`：`buildWorkBuddyEntry()` 按入参写 `supportsReasoning`（缺省 false）。
4. 指南页「手动接入」把「思考模式 / 自定义协议」拆成两行，思考模式按当前模型给勾选建议；
   注：该节的「一键接入」写入方式已由第十一节改为配置提示词。

---

## 十、2026-12-15 腾讯云初始化清单模型 ID 与最新模型参数对齐

官方 `130051`（2026-12-14 更新）里「DeepSeek-V4.1-Flash-1214 原厂直供」的调用模型 ID 是
`deepseek/deepseek-flash`（1M 上下文 / 1M 最大输入 / 384k 最大输出，深度思考 + 图片理解，
峰谷价 2/8/0.04 与 1/4/0.02 不变）。

腾讯云初始化预设 `tokenhub-2026-11-18.json` 里同时存在 `deepseek-v4.1-flash` 和
`deepseek/deepseek-flash` 两条同名「DeepSeek V4.1 Flash」：前者是早期对齐遗留的重复条目
（最大输出 348k，与当前官方 384k 也不一致），初始化探测上游模型时 ID 对不上。
本次修正：

- 预设升级为 `src/lib/onboarding/presets/tokenhub-2026-12-15.json`：删除 `deepseek-v4.1-flash`
  条目，保留 `deepseek/deepseek-flash`（展示名同步为「DeepSeek-V4.1-Flash-1214 原厂直供」），
  `preset.ts` 的 import 切到新文件；旧版 11-18 保留备查。
- `model-catalog.ts` 中 `deepseek/deepseek-flash` 的名称同步为「DeepSeek-V4.1-Flash-1214 原厂直供」，
  `MODEL_CATALOG_VERSION` → `2026-12-14`、核对日期 → `2026-12-15`；静态目录仍保留
  `deepseek-v4.1-flash`（官方模型列表仍列出，供清单外导入时查价）。

其余各家最新模型一并补齐到腾讯云预设（参数取自 12-14 模型列表 + 12-14 价格页）：

| 模型 ID | 上下文 / 最大输出 | 价格（输入/输出/缓存） | 备注 |
| --- | --- | --- | --- |
| `glm-5.4` | 1024k / 128k | 8 / 28 / 2 | 新增；多模态理解，提升为默认勾选旗舰 |
| `hy4-flash` | 1024k / 64k | 0.5 / 2 / 0.02 | 新增；5 折已于 11-30 结束 |
| `kimi-k3.1-pro-highspeed` | 1024k / 1024k | 26 / 136 / 1.3（写 26） | 新增 |
| `minimax-m4` | 1024k / 256k | 5 / 20 / 0.3 | 新增；提升为默认勾选旗舰 |
| `minimax-m4-highspeed` | 1024k / 256k | 10 / 40 / 0.6 | 新增（静态目录补条目） |
| `step-5` | 1024k / 64k | 7 / 20 / 0.7 | 新增 |

既有条目参数修正：

| 模型 | 原值 | 现值 | 依据 |
| --- | --- | --- | --- |
| `minimax-m3` | 上下文 1,000,000 / 最大输出 1,000,000 | 1,024,000 / **512,000** | 官方最大输出 512k；静态目录补 `maxOutput` |
| `glm-5.2` | 上下文 1,000,000 | 1,024,000 | 与目录统一按 1024k 落库 |
| `kimi-k3` | 无缓存写入价 | `cache_write_price=20` | 官方写缓存 5min=20（1h=40）；上下文统一 1,024,000 |
| `mimo-v2.6-flash` / `mimo-v2.6-pro` | 静态目录模态缺 `audio` | `text,image,audio,video` | 与预设/控制台一致 |
| `deepseek/deepseek-flash` 等其它模型 | — | 与 12-14 官方表核对一致 | 无需调整 |

默认勾选 `FEATURED_MODEL_IDS` 同步换代：`glm-5.3` → `glm-5.4`、`minimax-m3` → `minimax-m4`
（保持「同家族只留最新一代」）。`deepseek-v4.1-flash-economy` 静态目录价格从「暂无」补为
峰值 1.6/6.4/0.032、空闲 0.8/3.2/0.016。

### 10.1 三家初始化清单统一清理规则（同日）

规则：**同一厂商同类型只保留最新一代；各家旗舰保留「常规 + 一份 Flash/轻量档」**。
按此规则整理三份清单（腾讯云 15 个、阿里云 10 个、火山 8 个）：

| 供应商 | 保留的旗舰组合 | 去掉的旧代/冗余条目 |
| --- | --- | --- |
| 腾讯云 | 混元 Hy4 + Hy4 flash；智谱 GLM-5.4 + GLM-5.3-Flash；MiniMax-M4 + M3.1-Flash；MiMo V2.6 Pro + Flash；Kimi K3.1 Pro、DeepSeek V4.1 Flash、Step 5；图像 Seedream 5.0 Pro + Flash、Kling Image V3；向量 Kinfra Embedding 4B | `deepseek-v4.1-flash-1017`、`deepseek/deepseek-v4-flash-vision-exp`、`glm-5.2`、`glm-5.3`、`glm-5.3-flashx`、`hy3`、`hy-vision-2.0-instruct`、`hunyuan-turbos-vision-video-20250728`、`kimi-k2.7-code`、`kimi-k3`、`kimi-k3.1-pro-highspeed`、`minimax-m3`、`minimax-m4-highspeed` |
| 阿里云 | 千问 Qwen4-Max + Qwen3.8-Flash；MiniMax-M4 + M3.1-Flash；GLM-5.4、Kimi K3.1 Pro、DeepSeek V4.1 Flash（1214）、MiMo V2.6 Pro UltraSpeed、Step 5；向量 Qwen3.7-Text-Embedding | `qwen3.8-max`、`qwen3.7-max`、`qwen3.7-plus`、`qwen3.7-flash`、`glm-5.3`、`kimi-k3`、`deepseek-v4.1-flash-1017`、`text-embedding-v4` |
| 火山方舟 | 豆包 Seed 2.1 Pro + Lite、Seed Evolving；智谱 GLM-5.4 + GLM-5.3-Flash；Kimi K3.1 Pro、DeepSeek V4.1 Flash；图像 Seedream 5.5 | `doubao-seed-2-1-turbo-260628`、`doubao-seed-2-0-lite-260428`、`doubao-seedream-5-0-pro-260628`、`doubao-seedream-5-0-flash-260915`、`doubao-seedream-4-0-20260415` |

清单参数核对（2026-12-15）：

- **阿里云**：`qwen4-max` 最大输出按官方改为 131,072（非思考；思考+输出 262,144），之前误写 384,000；
  `glm-5.4` 8/28、`MiniMax-M4` 5/20、`MiniMax-M3.1-Flash` 1/4、`stepfun/step-5` 7/20、`xiaomi/mimo-v2.6-pro-ultraspeed` 30/60
  均取自百炼价格页；DeepSeek 换为最新 `deepseek-v4.1-flash-1214`，且百炼峰谷口径为**闲时 22:00–次日 08:00（factor 0.5）**，
  不是原厂工作日高峰窗口，路由与模型两侧已同步改用百炼口径。
- **火山方舟**：新增 `glm-5-4-261123`（GLM-5.4，8/28/2）；Seedream 换为最新 `doubao-seedream-5-5-261028`（输出图 0.13 元/张）。
- **同款模型网关 id**（`shared-routing.ts`）：更新为 `deepseek/deepseek-flash`（三家上游模型名分别
  `deepseek/deepseek-flash` / `deepseek-v4.1-flash-1214` / `deepseek-v4-1-flash-261017`）、
  `kimi-k3.1-pro`、`glm-5.4`（`glm-5.4` / `glm-5.4` / `glm-5-4-261123`）、`glm-5.3-flash`；权重仍为 8:1:1。
- 腾讯云预设不再补登记 `deepseek-v4.1-flash-1017`，`EXTRA_PRESET_MODELS` 机制随之移除。

---

## 十一、2026-12-21 WorkBuddy 接入改为提示词配置，并写入思考模式与默认思考级别

### 1. 思考模式与默认思考级别对齐本地 WorkBuddy 配置

本机 `~/.workbuddy/models.json` 里 `glm-5.4` 的记录包含：

```json
{
  "supportsReasoning": true,
  "onlyReasoning": true,
  "reasoning": {
    "defaultEffort": "low",
    "supportedEfforts": ["low", "high"],
    "canDisableThinking": false
  }
}
```

自定义模型的思考级别可选项为 `low / medium / high / xhigh / max`（低 / 中 / 高 / 超高 / 极致）。
本次在 `src/lib/onboarding/model-catalog.ts` 新增 `catalogReasoningSpec(id)`：

| 模型族 | defaultEffort | supportedEfforts | canDisableThinking | onlyReasoning |
| --- | --- | --- | --- | --- |
| `glm-5.4` | `low` | `low`, `high` | `false` | `true` |
| 其它 GLM（5.2 / 5.3 / 5.3-flash / 5.3-flashx / 5v-turbo） | `medium` | `low`, `medium`, `high` | `true` | — |
| DeepSeek V4 全系列 | `high` | `high`, `max` | `true` | — |
| `hy4` / `hy4-flash` / `hy4-preview` | `high` | `high` | `true` | — |
| `hy3` | `high` | `low`, `high` | `true` | — |
| Kimi / MiniMax / MiMo / Step、HY-Vision-1.5-Thinking | `medium` | `low`, `medium`, `high` | `true` | — |

- `GuideModel` 新增 `reasoning` 字段，由 `loadChatModels()` 透传；
  `buildWorkBuddyEntry()` 写入 `onlyReasoning`（`canDisableThinking === false` 时）与 `reasoning`；
- 指南页「手动接入」新增「思考级别」一行展示默认 / 可选级别与能否关闭思考。

### 2. 去掉执行命令 / 下载脚本方式，改为配置提示词

- 前端「一键接入 WorkBuddy」不再提供「方式一 · 复制命令执行」与「方式二 · 双击运行」，
  改为生成一段 `buildWorkBuddyPrompt()` 文本，用户复制后发给 WorkBuddy 对话窗口；
  提示词包含完整模型 JSON（含思考模式配置）、目标路径（macOS/Linux 与 Windows）、
  写前备份、原结构合并 / 移除门户旧模型规则（早先要求写对象 `{ models, availableModels }`，
  该写法会误触企业模型白名单导致企业模型丢失，已于 2026-12-28 修正，见第十三节）。
- 删除 `/api/portal/workbuddy/script` 路由、`lib/guide/zip.ts` 及对应单测；
  `src/proxy.ts` 移除该路径的匿名放行与限流分支。
- 指南页 `WorkBuddyCard` 的提示词与手动接入共用同一份模型能力数据（含思考级别）。

---

## 十二、2026-12-21 同步方式定稿：抓已登录浏览器控制台，不加产品按钮

### 为什么不做「初始化页一键同步」按钮

调研结论（2026-12-21）：

- 推理面 `GET /v1/models`（TokenHub API Key）：只返回 `id` / `name` / `created` / `status`，拿不到上下文、价格、工具或思考能力。
- 控制台 capi `DescribeModelList`：数据最全（`ModelSpec`、`ModelChargingInfo`、`Tags`、`Status`、`ReleaseAt` 等），但需要浏览器登录态（Cookie + `csrfCode`），**只能用已登录的浏览器调**，不能在服务端用 API Key 调。
- 管控面 API `tokenhub.tencentcloudapi.com`（`DescribeModelList` + `DescribeModelCapabilityList`，Version `2026-03-22`）可服务端调用，但需要腾讯云 CAM SecretId/SecretKey 做 TC3 签名，且**仍不返回支持的思考级别 / 默认思考级别**。
- 因此不新增页面按钮、不在门户里落库 CAM 凭据；同步改为维护动作：由维护者或 AI 用 Chrome DevTools MCP 直接抓用户已登录的腾讯云控制台（第一节 / 第四节流程）。

### 同步字段与边界

| 字段 | 能否从已登录控制台拿到 | 写入位置 |
| --- | --- | --- |
| 上下文窗口、最大输入、最大输出 | 可以（`ModelSpec.ContextLength` / `MaxInputToken` / `MaxOutputToken`，字符串需换算数字） | `models.context_window` / `models.max_tokens`；最大输入进 `metadata.maxInputTokens` |
| 输入 / 输出模态 | 可以（控制台能力列表或 `Tags`，结合 `ModelType`） | `models.input_modalities` / `models.output_modalities` |
| 是否支持工具调用 | 可以（控制台能力 `FunctionCall` / `Tags`） | `models.metadata.supportsToolCall` |
| 是否支持思考 | 可以（控制台能力 `DeepThink` / `Tags` 含「深度思考」） | `models.metadata.supportsReasoning` |
| 思考是否可关闭 / 是否仅思考模式 | 可以（`ThinkTypeSwitchable` / `ThinkTypeNonSwitchable`，无字段时按模型族配置） | `models.metadata.canDisableThinking` / `onlyReasoning` |
| 支持的思考级别、默认思考级别 | **接口不返回**，继续维护在 `src/lib/onboarding/model-catalog.ts` 的 `catalogReasoningSpec` | `models.metadata.reasoning`；WorkBuddy 导出也读它 |
| 输入 / 输出 / 缓存 / 思考价格、阶梯价、高峰价 | 可以（`ModelChargingInfo` 的 `ChargingItems`：`PriceName`、`Price`、`PriceUnit`、`PeakPrice`、`Type`） | `models.pricing_profile.tiers` + 峰谷 `schedule`；图片/视频/3D/语音的占位 token 价不要照抄 |
| 状态、展示名、厂商、发布/下线时间、别名 | 可以（`Status`、`DisplayName`、`Brand`、`ReleaseAt`、`OfflineAt`、`ExtraModelIds`） | 对应列 / `metadata`；非 online 不启用路由 |

同步完成后仍需：更新 `model-catalog.ts`（静态目录与 `catalogReasoningSpec`）→ 导出新的 `presets/tokenhub-<日期>.json` → 更新 `preset.ts` import → 等缓存刷新验证。以上均为本地维护动作，不需要改产品代码或加页面按钮。

### 2026-12-21 本地静态目录同步结果

本次同步只更新本地代码里的静态文件 `src/lib/onboarding/model-catalog.ts`，不改本地网关数据库。

- 控制台 `DescribeModelList` 全量 171 条（151 online / 5 pre-offline / 15 discontinued），静态目录由 190 条增至 204 条：
  - 补齐静态目录缺失的模型条目：`deepseek-v4.1-flash-1214`、`hy-image-v3.5`、`hy-3d-3.6-flash`、`hy-3d-texture-3.6-flash`、`hy-3d-uv-3.0`、`miora-3d`、`miora-3d-t1`、`miora-3d-1.2`、`tripo-3d-3.5`、`hy-realtime`、`kling-video-v4.5-preview`、`wand-vega-motion-1.0-lite`、`wand-vega-video-1.0-rtc`、`pixverse-video-v7`；`hy-video-v1.5` / `deepseek-v4-flash-0731` 走既有别名映射。
  - 规格修正：`kimi-k3`、`glm-5.2`、`deepseek-v4-pro` 上下文改为 1M；`minimax-m3` 上下文 / 最大输入 / 最大输出按控制台改为 1M；`step-5-preview` 上下文 / 最大输入 1000k；`hunyuan-t1-vision-20250916` 最大输出 20k；4 个 `kinfra-*` 向量模型补 `maxInput: 32000`。
  - 状态对齐：17 条按控制台改为 `pre-offline`（附下线日期）或 `offline`；`hy-mt2-*` 展示名同步为 `Hy-MT3-*`。
  - 新模型定价补充：`hy-image-v3.5` 按官方价格页 0.15 元/张起（标准图 1K 0.15 / 2K 0.2；透明图 1K 0.225 / 2K 0.3）；其余 3D/视频/实时语音按控制台积分、分辨率参考价与官方文档口径登记；未给价模型（`wand-vega-motion-1.0-lite`、`hy-realtime`）按 `pricing.mode = none` 记录说明。
  - 价格冲突保留官方价格页口径：`step-5-preview` 控制台接口缓存价给 `0.7`，官方价格页（2026-12-21 更新）为 `0.35`，静态目录保持 `0.35`。
  - 文字模型 token 价、高峰价、阶梯价与官方价格页逐项核对一致；`deepseek-v4.1-flash-1214` 加入 `REASONING_MODEL_IDS`。
  - 门户推荐 preset 的 15 个模型参数与价格均与控制台一致，未生成新版 preset。

---

## 十三、2026-12-28 修复 WorkBuddy 一键配置写 `availableModels` 导致企业模型丢失

### 根因

「一键接入 WorkBuddy」生成的配置提示词（`src/lib/guide/workbuddy.ts` 的 `buildWorkBuddyPrompt()`）要求：

- 把 `~/.workbuddy/models.json` 从纯数组改写成对象 `{ models, availableModels }`；
- 写入 `availableModels: 所有模型 id 列表`，整体写回文件。

WorkBuddy 原本的 `models.json` 是纯数组（用户自定义模型），与 49 个企业模型长期共存。
改写后多出来的 `availableModels` 字段与 WorkBuddy 产品配置里的「账号可用模型白名单」同名，
客户端把它当白名单使用，导致企业模型全部被过滤掉（重启无效、设置里也看不出来）。
影响所有运行旧提示词的企业用户。

### 修复

`buildWorkBuddyPrompt()` 改为：

1. **不写入、不新增、不修改 `availableModels`**（提示词里不再出现该字段名，也不会要求任何白名单/模型列表类字段）。
2. **不整体替换文件，保持原有顶层结构并在现有内容上合并**：
   - 现有文件是数组 → 保持数组，按 id 合并进去；
   - 现有文件是对象 → 保留已有顶层字段原样不动，只合并其 `models` 数组（没有 `models` 数组则停止并告知）；
   - 文件不存在 → 新建为 JSON 数组；
   - 同 id 覆盖，新 id 追加；其它来源模型（含企业模型）原样保留；写前备份 `models.json.bak-<时间戳>`。

### 验证与恢复

- 单测 `tests/guide/workbuddy.test.ts` 改为断言提示词**不包含** `availableModels`、
  不包含对象改写指令，并包含原结构合并 / 保留企业模型 / 数组与对象分支说明。
- 已经运行过旧提示词的用户：从同目录 `models.json.bak-<时间戳>` 恢复，或在 `models.json` 中删掉
  `availableModels` 字段（若已被改写成对象，最好恢复为原来的纯数组）；再重新发送新版提示词合并。
- 改动只涉及提示词生成与测试；需要重新部署门户后，从接入指南复制的新提示词才生效。
