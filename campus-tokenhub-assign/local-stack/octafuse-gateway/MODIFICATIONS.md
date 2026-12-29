# 修改说明（AGPL-3.0 §5(a)）

本目录是 [OctaFuse Gateway](https://github.com/OctaFuse/octafuse-gateway) 的修改版本，
用于对接学校 AI 模型门户（`campus-tokenhub-assign`）。依 AGPL-3.0 第 5 条 (a) 款，在此显著声明修改事实、修改内容与日期。

- 上游基线：公开仓库 `main` 上的 commit `f802b02dcc9bfc35524028174d13ce44ada4bcf9`（2026-11-20）
- 修改方：campus-tokenhub 项目（Tencent）
- 修改时间：2026-11（逐文件的具体日期见各文件头部的修改声明）
- 许可证：本目录整体仍为 **AGPL-3.0**，不因上游或本仓库其他部分的许可证而改变

## 一、修改声明写在哪里

1. **源码、脚本、配置、迁移**：每个被修改或新增的文件，头部都带一行声明（示例）：

   ```
   /*
    * Modified by the campus-tokenhub project (Tencent), 2026-11-24.
    * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
    */
   ```

   - 日期口径：该文件在本仓库**最后一次实质修改**的提交日期。
   - `2026-11-24` 是网关首次纳入本仓库的日期；在此之前于本项目内部完成的改动没有独立提交历史，统一以该日期标注。

2. **无法写注释的文件**（`*.json`、`*.md`）：不在文件内加声明，逐个列在本文第五节。

3. **全量清单**（带声明头的文件即全部修改/新增的源码类文件，共 254 个）：

   ```bash
   grep -rl "Modified by the campus-tokenhub project" . --exclude=MODIFICATIONS.md | wc -l   # 254
   ```

4. **变更摘要**：见同目录 `CHANGELOG.md`，其中标注「本校定制，与上游差异」的条目为本项目改动。

## 二、与上游的差量（相对上述基线 commit）

| 类型 | 数量 | 说明 |
| --- | --- | --- |
| 内容不同的既有文件 | 149 | 其中 1 个仅有引号/空白风格差异，其余为实质改动 |
| 新增文件 | 87 | 分布见第三节各子系统 |
| 删除文件 | 8 | 见 3.8 节 |

## 三、修改内容

逐条变更记录见同目录 `CHANGELOG.md`，其中标注「本校定制，与上游差异」的条目即本项目的改动。按子系统归纳：

### 3.1 限流与配额

- `api_keys.rate_limit` / `users.rate_limit` 在 `rpm` 之外新增 `tpm` 维度，按 60 秒滚动窗口统计 token 吞吐；429 响应新增 `X-OctaFuse-RateLimit-Dimension` 头标出命中维度（无数据库迁移）
  - `packages/proxy/src/services/token-rate-limit.ts`、`packages/core/src/lib/api-key-rate-limit.ts`、`packages/proxy/src/middleware/auth.ts`
- `POST /admin/users` 支持在建号时写入用户级限流，命中已存在用户时忽略，避免调用方覆盖管理员后续调整
- 管理台 Keys 页与用户详情的编辑界面新增 TPM 输入，列表按已配置维度并列展示

### 3.2 管理与认证（门户集成）

- 管理员复核直接读门户管理员名单 `portal.admins`（合并后唯一一份；不再有 `portal_shared` / `portal.member_admins`），判定顺序对齐门户侧 `resolvePortalAdmin`；`local:<username>` 形式的部署管理员按共享的 `portal.login_config.local_admin_username` 复核（名单收不了这种身份，读不到即拒绝）
  - `packages/admin/lib/portal-admin-guard.ts`、`portal-admin-store.ts`
- 管理台登录支持复用门户 SSO 会话（`portal_session`，HS256 验签 + `purpose=portal-session` + `admin=true`），保留 Bearer 管理密钥与账号密码两种方式
  - `packages/admin/lib/portal-session.ts`、`admin-auth-mode.ts`、`admin-auth-state.ts`、`admin-auth-coordinator.ts`、`auth.ts`
- `/api/auth/check` 改为四态返回并恒为 200，`mode` 由运行期 `ADMIN_AUTH_MODE` 控制
- portal 模式下账密登录默认关闭（2026-11-27）：`/api/auth/login` 按 `ADMIN_AUTH_MODE` × `ADMIN_PASSWORD_LOGIN` × 口令强度判定，未显式 `ADMIN_PASSWORD_LOGIN=on` 或口令为公开示例值（`change-me` / `octafuse123` 等）时返回 403 且不签发会话
  - `packages/admin/lib/admin-password-policy.ts`（新增，含单测）、`app/api/auth/login/route.ts`
- 门户改用集成密钥、删除账密内部后门（2026-11-27 二次改动）：门户服务端统一 `Authorization: Bearer <OCTAFUSE_ADMIN_API_KEY>` 调 `/api/admin/*`，不再登录换 `admin_session`；删除 `x-tokenhub-portal-token` 共享密钥头与 `isPortalInternalCall()` 绕过逻辑，`resolveAdminPasswordLogin` 只认模式与开关，公网请求与内部请求一视同仁。应急账密（`ADMIN_USERNAME` / `ADMIN_PASSWORD`）与门户集成密钥拆成两套独立变量，默认留空；通道关闭或凭据缺失时返回 403（原为 500，避免泄漏服务器配置状态）
  - 门户 `src/lib/config.ts`、`src/lib/gateway/client.ts`、`docker-compose*.yml`、`.env.example`、脚本与文档；网关 `packages/admin/lib/admin-password-policy.ts`、`app/api/auth/login/route.ts`、`scripts/verify-production.mjs`
- 登出在配置 `PORTAL_LOGOUT_URL` 时服务端代理门户登出并透传 `Set-Cookie`
  - `packages/admin/lib/portal-logout.ts`、`app/api/auth/logout/route.ts`
- 管理台登录改为本地限流（`packages/admin/lib/login-rate-limit.ts`），取代上游的 `admin-login-guard` 与 `LoginLockoutDialog`
- 用户批量导入重做（2026-12-11）：Excel（`.xlsx`）模板预填门户默认限流 → 上传后先预览校验（账号/重复/邮箱/部门斜线路径/口令/限流）→ 有不合法行整批拦截 → 通过后导入并写 `user_import_jobs` 任务（Postgres-only，迁移 0044）→ 结果文件与导入记录都能反复下载，错误行在前
  - `packages/admin/lib/xlsx.ts`（自研最小 xlsx 读写，无第三方依赖）、`lib/users-import.ts`、`lib/users-import-validate.ts`、`lib/users-import-result.ts`、`lib/portal-quota-defaults.ts`、`lib/services/admin/import-jobs-store.ts`、`lib/routes/admin/users-import-routes.ts`、`lib/services/admin/local-users-service.ts`、`app/gateway/users/user-import-dialog.tsx`、`app/gateway/users/import-records-dialog.tsx`、`app/gateway/users/import-preview-table.tsx`；迁移 `migrations-postgres/0044_user_import_jobs.sql`

### 3.3 请求正文采集与回看

- 代理侧采集请求/响应正文并按上限截断：`packages/proxy/src/services/content-capture/{extract,accumulate,limits}.ts`、`services/accounting/content-sink.ts`
- 落库与查询：`packages/core/src/db/postgres/request-content.impl.ts`、迁移 `0037_request_content.sql`、`0038_request_content_function_fix.sql`
- 管理台回看面板与保留期维护：`packages/admin/lib/request-content/*`、`app/gateway/request-logs/request-content-section.tsx`

### 3.4 管理台 SPA（Vite + react-router）

上游管理台为 Next.js 页面直出；本副本增加一套 SPA 运行时，页面由 `packages/admin/ui/*` 挂载，Next 侧保留路由与 API：

- `packages/admin/ui/*`（`App.tsx`、`main.tsx`、`routes.tsx`、`link*.tsx`、`navigation*.ts`、`prefetch.ts`、`auth-coordinator.ts`、`sso-redirect.ts` 等 24 个文件）
- 配套：`lib/admin-ui-dispatch.ts`、`admin-ui-route-manifest.ts`、`admin-ui-version.ts`、`admin-build-id.ts`、`admin-public-path.ts`、`admin-browser-path.ts`、`admin-root-api.ts`
- 构建配置：`packages/admin/vite.config.ts`、`vitest.config.ts`、`tsconfig.ui.json`、`packages/admin/ui/index.html`

### 3.5 门户用量聚合

- 新增按「用户 × 日 × 模型」的预聚合表与看板查询，避免按时间窗扫明细
  - 迁移 `packages/core/migrations-postgres/0036_portal_usage_daily.sql`
  - `packages/admin/lib/portal-usage/{service,routes,worker}.ts`

### 3.6 模型目录与界面

- 内置模型目录移除海外厂商（2026-12-21）：`packages/admin/lib/model-preset.ts` 不再汇总 Anthropic / OpenAI / Google / xAI / ElevenLabs / Meta / Mistral / Cohere / Perplexity / Stability 的模型预设，管理台「模型 → 导入」与官方目录同步只剩国内厂商；对应 JSON 文件保留供适配器单测读取
  - `packages/admin/lib/model-preset.ts`
  - 测试同步清理：`packages/admin/lib/services/admin/{import-catalog-billing,audio-presets-catalog,image-presets-catalog}.test.ts`
- 新建路由池默认开启 Provider 粘性（2026-12-11）：`ensureModelSurfacePool` 建池时显式写 `sticky_enabled = 1`（MySQL / Postgres / D1 三个驱动），初始化向导建出来的路由池在管理台「路由 → Provider 粘性」里默认勾选，有效期仍是默认 1 小时；存量路由池不受影响
  - `packages/core/src/db/mysql/model-routes.impl.ts`、`postgres/model-routes.impl.ts`、`d1/model-routes.impl.ts`
- 模型目录按门户侧预置清单调整（腾讯云 TokenHub / 阿里云百炼 / 火山方舟三家，含价格与档位）
- 模型列表的类型筛选改为页签（`app/gateway/models/components/model-kind-tabs.tsx`），计数随状态与厂商筛选实时更新
- 模拟器支持并列查看输入 JSON 与发往网关的请求，并可查看脱敏上游快照
- 请求日志与调试台可查看生效的供应商、路由配置字段与请求头来源

### 3.7 构建与部署

- Dockerfile / compose 的本地与生产构建差异（镜像内构建 Vite UI、`.dockerignore` 排除本地软链）
- `docker/compose/node-mysql.yml`、`docker/compose/node-pg.yml`、`docker/compose/quickstart.yml`、`Dockerfile.admin`、`docker/entrypoint.app.sh`

### 3.8 删除的上游文件

| 文件 | 处理 |
| --- | --- |
| `packages/admin/lib/admin-login-guard.ts` / `.test.ts` | 由 `lib/login-rate-limit.ts` 取代 |
| `packages/admin/lib/admin-node-login-peer.ts` / `.test.ts` | 门户 SSO 改造后不再需要 |
| `packages/admin/components/layout/LoginLockoutDialog.tsx` | 随 `admin-login-guard` 一并移除 |
| `packages/admin/app/api/auth/login/route.test.ts` | 登录实现变更后重写 |
| `packages/admin/scripts/link-standalone-next.mjs`、`verify-standalone-boot.mjs` | 由 `scripts/verify-production.mjs`、`node-only-command.mjs` 取代 |

## 四、许可证与分发

- 保留上游全部许可证与版权声明，`LICENSE` 文件未作修改（AGPL-3.0 全文）
- 本目录可独立构建运行；上游的部署方式、文档与 API 契约仍然适用
- 若需基于本副本二次开发，请遵循 AGPL-3.0，而非本仓库根目录的 MIT
- 对外提供基于本网关的网络服务时，依 AGPL-3.0 第 13 条须向服务使用者提供对应源码（即本目录全部内容）

## 五、无法携带注释的文件（25 个）

以下文件同样被修改或新增，但格式不支持注释，以此清单代替文件内声明：

**JSON（11）**

```
package.json
package-lock.json
packages/admin/package.json
packages/admin/tsconfig.json
packages/admin/tsconfig.ui.json
packages/admin/messages/en.json
packages/admin/messages/ja.json
packages/admin/messages/ko.json
packages/admin/messages/zh.json
packages/core/package.json
packages/proxy/package.json
```

**文档（14）**

```
AGENTS.md
CHANGELOG.md
MODIFICATIONS.md
packages/admin/AGENTS.md
packages/admin/README.md
docs/developers/api/admin.md
docs/developers/api/user.md
docs/developers/architecture/proxy-request-lifecycle.md
docs/developers/architecture/runtime-data.md
docs/developers/local-development.md
docs/developers/reference/streaming-billing.md
docs/operators/deployment/cloudflare.md
docs/operators/deployment/docker.md
docs/users/features.md
```

## 2026-12 部门与本地账号

- 新增 Postgres-only 迁移 `0040_departments_and_local_accounts.sql`：`departments`、`local_user_credentials`、`user_departments`、`department_usage_daily`、`department_usage_runs`。
- 新增管理接口：`/admin/departments`、`/admin/local-auth/*`、`/admin/users/:id/credentials*`、`/admin/analytics/departments*`、`/admin/users/:id/department`。
- 新增每日部门用量 worker：02:00 计算前一天，启动补算 7 天，今日异步刷新与历史重算均按天 advisory lock。
- `scripts/db/drill-local-auth.ts` 覆盖真实 Postgres 下的 SCRAM 登录、改密、部门子树汇总与接口读取。
- 部门用量页时间范围选择器改为日粒度（`granularity="day"`，2026-12-22）：隐藏「最近 1 小时」快捷项，自定义起止改为 `date` 输入（不再选时/分），标签只显示日期；后端与数据源本来就是按天汇总。
- 部门用量汇总任务记录窗口上界（2026-12-23）：新增迁移 `0049_department_usage_runs_computed_until.sql` 给 `department_usage_runs` 加 `computed_until`；`department-usage-worker.ts` 每次汇总写入实际覆盖到的窗口上界，定时任务改用 `isDayFullyComputed` 判定，只有覆盖到当天结束才跳过，避免手动刷新「今日」只算了一部分就被次日任务当作已完成而永久丢尾差。

## 2026-12 全局默认路由策略

- 全局默认路由策略由上游的 `hash_affinity` 改为 `weighted_random`（2026-12-11）：`packages/core/src/db/model-route-policy.ts` 的 `DEFAULT_ROUTE_STRATEGY`，以及 `packages/proxy/src/services/route-attempt-planner.ts` 的兜底策略。
- 新增 Postgres 迁移 `0043_default_route_strategy_weighted_random.sql`：只把「仍是上一版默认 `hash_affinity`」或缺失的 `system_config.ROUTE_STRATEGY` 改成 `weighted_random`，管理员显式选过其它策略的不动。
- 同步更新文档中把 `hash_affinity` 写成默认值的描述：`README.md` / `README.en.md` / `README.ja.md` / `README.ko.md`、`docs/users/features.md`、`docs/users/configuration.md`、`docs/developers/reference/route-strategies.md`、`docs/developers/api/admin.md`、`docs/developers/api/user.md`、`docs/developers/architecture/route-topology.md`、`docs/developers/architecture/proxy-request-lifecycle.md`、`docs/developers/architecture/runtime-data.md`。

## 2026-12 内置模型目录只保留国内厂商

- `packages/admin/lib/model-preset.ts`：`STATIC_MODEL_PRESETS_BY_VENDOR` 去掉 Anthropic、OpenAI（含 image / audio-asr / embedding）、Google（含 image / embedding）、xAI（含 image）、ElevenLabs（audio tts / asr）、Meta、Mistral、Cohere、Perplexity、Stability 的预设；`listStaticModelPresets()` 及其派生的导入目录、目录同步、介绍与退役日期查询不再包含这些模型。
- 对应的 `packages/admin/lib/model-presets/*.json` 未删除，仅不再被管理台目录汇总（`packages/core/src/adapters/registry.test.ts` 仍直接读取 `google-image.json` 做适配器匹配断言）。

## 2026-12 TokenHub 语音双端点

- `tencent` 协议新增第二个 capability `audio.speech.tenlai`（Tenlai）与既有 `audio.speech`（MiniMax）并列，均为显式完整 URL 模板、`base` 不派生；写入期要求至少配置其一，运行期按适配器解析对应模板且 Tenlai 不回落到 MiniMax 路径。
  - `packages/core/src/provider-endpoints.ts`、`packages/proxy/src/services/egress/tencent-tts-driver.ts`
  - 管理台表单新增 `audio_speech_tenlai` 字段与中/英/日/韩文案：`packages/admin/app/gateway/providers/{types,provider-utils,provider-endpoint-fields}.ts`、`packages/admin/messages/*.json`
- 门户推荐清单 `tencent-tokenhub` 同步写入两条语音端点模板；导入前校验按所选 TTS 模型的适配器检查对应端点，供应商尚未创建时按预设即将写入的端点判定。
