# 部署教程 · 一份 compose 起全栈

> **给 AI 助手执行**。用户说「按根目录 QUICKSTART 部署」时，从阶段 0 执行到阶段 3，每阶段结束先汇报结果。
> 全文对应项目根 [`docker-compose.yml`](docker-compose.yml)：一个门户应用（统一采买 / 成员自购双模式）+ 网关 + nginx。

---

## 目标与验收

在一台机器上起全栈，对外只暴露 nginx 的 8088，并验证：

1. `/tokenhub/portal/api/health` 返回 `{"status":"ok","gateway":true}`
2. 顶栏可在「统一采买 / 成员自购」间切换，切换后页面与侧边栏同步变化，且无需重新登录
3. 两种模式共用一套会话（`portal_session`）与一份管理员名单（设置 → 管理员）
4. 旧成员前缀：`/tokenhub/member/members` → 302 `/tokenhub/portal/members`，`/tokenhub/member/api/**` → 410
5. `docker compose ps`：`postgres` / `gateway-admin` / `portal` / `nginx` 为 healthy，`gateway-proxy` 为 Up（无健康检查），`migrate` / `portal-seed` 为 Exited (0)

---

## 阶段 0 · 环境

```bash
cd <项目根 campus-tokenhub>
docker version --format '{{.Server.Version}}'   # 需要 24+
docker compose version                          # 需要 v2
```

| 检查 | 处理 |
| --- | --- |
| Docker 未安装 / 未运行 | 装 Docker Desktop，或 Linux 执行 `curl -fsSL https://get.docker.com \| sh`（先告知用户会要密码）；装不上见 [RUNBOOK-local.md](campus-tokenhub-assign/docs/RUNBOOK-local.md) |
| 8088 / 5433 被占用 | 旧栈没停：`(cd campus-tokenhub-assign && docker compose down)`；不要改端口 |
| 内存 < 16 G | 全栈能跑但构建慢；只调前端见[本地开发](campus-tokenhub-assign/docs/QUICKSTART.md) |
| 出网受限 | 供应商 API 不通会让调用与「检测 Key」失败 |

---

**服务器部署时，AI 必须先给出选配建议。** 按[部署教程](campus-tokenhub-assign/docs/campus-tokenhub-assign-部署教程.md)第 1.1.1 节核对目标机资源和学校用量，列出各容器配置、可支持人数、RPM、TPM 和限制条件，等用户确认后再改编排。默认单副本不代表[单机容量报告](campus-tokenhub-assign/docs/单机容量报告.md)中的多副本能力。

## 阶段 1 · 配置

全栈只有一份 env：`campus-tokenhub-assign/.env.dual`（模板 `.env.dual.example`）。

```bash
cp campus-tokenhub-assign/.env.dual.example campus-tokenhub-assign/.env.dual
```

**必须由用户提供**（不要自己编）：

| 变量 | 取值 |
| --- | --- |
| `PUBLIC_BASE_URL` | 浏览器实际访问的根地址，只到 origin：本地 `http://localhost:8088`，线上 `https://<域名>`。带路径会拼出双前缀 |
| `POSTGRES_PASSWORD` | 强口令，只用十六进制字符 |
| `OCTAFUSE_ADMIN_API_KEY` | 网关后台「系统集成 → 集成密钥」签发的具名 Key（机器凭据，不是账号口令） |

可自动生成（直接写进文件，**不要把值打印到回复**）：

```bash
openssl rand -hex 24     # POSTGRES_PASSWORD
openssl rand -base64 48  # SESSION_SECRET：低熵（如全 k）会被启动校验拒绝
openssl rand -base64 48  # CONFIG_ENCRYPTION_KEY：留空则从 SESSION_SECRET 派生，轮换会让已存密文失效
```

核对关键项（只打印变量名）：

```bash
grep -E '^(PUBLIC_BASE_URL|POSTGRES_PASSWORD|SESSION_SECRET|CONFIG_ENCRYPTION_KEY|PORTAL_COOKIE_PATH|COOKIE_SECURE|OCTAFUSE_ADMIN_API_KEY|ADMIN_PUBLIC_BASE_URL|NEXT_PUBLIC_PROXY_BASE)=' campus-tokenhub-assign/.env.dual | sed 's/=.*/=<已设置>/'
```

| 变量 | 正确值 |
| --- | --- |
| `PORTAL_COOKIE_PATH` | `/tokenhub`：门户公共前缀，模式切换与旧前缀映射共用这一份 Cookie |
| `COOKIE_SECURE` | 本地 `false`；上 TLS 后 `true`，否则浏览器丢弃 Cookie |
| `NEXT_PUBLIC_PROXY_BASE` | 浏览器可达的网关地址（如 `https://<域名>/tokenhub`），接入指南与示例代码都用它 |
| `ADMIN_PUBLIC_BASE_URL` | 管理台地址（如 `http://localhost:8088/tokenhub/admin`），留空则侧边栏不显示入口 |

登录参数不写 env：支持 OAuth2 / CAS / 企业微信 / 本地账号四种协议。前三种可由 `portal-seed` 从 `campus-tokenhub-assign/deploy/init/010-login-config.sql` 写入初始值（只补空值、不覆盖），本地账号直接在设置页选、到网关管理台建号；`client_secret` 只能部署后在设置页填一次。

成员自购模式只对接真实腾讯云 organization 接口：在「设置 → 成员组织」填 CAM 凭据（或部署前设 `TENCENTCLOUD_SECRET_ID/KEY`）后该模式才可用。不配则该模式不可见，统一采买不受影响。

---

## 阶段 2 · 启动

```bash
# 若起过旧栈，先停（全栈栈 + 旧单站栈）
docker compose --env-file ./campus-tokenhub-assign/.env.dual down
(cd campus-tokenhub-assign && docker compose down)

docker compose --env-file ./campus-tokenhub-assign/.env.dual up -d --build
docker compose ps                                    # 首次构建要几分钟
```

起不来时：`docker compose logs --tail=80 <服务名>`，报告原文，不要改 compose 绕开。

---

## 阶段 3 · 验收

### 3.1 健康检查与旧前缀

```bash
curl -s http://127.0.0.1:8088/tokenhub/portal/api/health
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' http://127.0.0.1:8088/tokenhub/member/members
```

期望：第一条 `{"status":"ok","gateway":true}`；第二条 302 到 `/tokenhub/portal/members`。

### 3.2 浏览器验收（让用户操作）

1. 打开 `http://<host>:8088/tokenhub/portal`，用引导账号或学校账号登录；
2. 顶栏切到「成员自购」，侧边栏变为成员入口，地址进入 `/tokenhub/portal/members`；切回后恢复算力 / 模型集市 / 看板；
3. 切换模式不需要二次登录；
4. 「设置 → 管理员」只有一份名单，增删后两种模式立即生效。

切换器不显示：检查「设置 → 首页配置」的两个模式开关，以及成员凭据是否已配置。

### 3.3 端到端脚本（可选，本机）

```bash
node e2e/readonly.mjs                                  # 只读 28 例，线上也可跑
node e2e/write.mjs --cookie "portal_session=..."       # 写入链路，仅本机，自带清理
```

Cookie 从浏览器开发者工具复制（`/api/auth/login` 默认关闭，账密登录拿不到会话）。其余套件与约定见 `e2e/`。

---

## 上线前

按 [RUNBOOK-local.md](campus-tokenhub-assign/docs/RUNBOOK-local.md) 的「上线前必须改的五项」修改 `.env.dual`（对外地址、`COOKIE_SECURE`、`NGINX_PUBLIC_PROTO`、回调地址白名单）。服务器规格、容量规划与更多运维细节见[部署教程](campus-tokenhub-assign/docs/campus-tokenhub-assign-部署教程.md)第 1、2 章。

---

## 排障

| 现象 | 先查 |
| --- | --- |
| `port 8088 is already allocated` | 旧栈没停干净：`docker ps`，对残留栈 `compose down` |
| 页面 404 / `_next` 资源 404 | 镜像未带前缀：用 `--build` 重建，确认 `PORTAL_ASSIGN_BASE_PATH=/tokenhub/portal` |
| 登录后又跳回登录页 | Cookie 冲突：`PORTAL_COOKIE_PATH=/tokenhub`，清同名 Cookie，确认访问 8088 而不是直连端口 |
| health 的 `gateway` 为 false | 集成密钥缺失、示例值或权限不足：`docker compose logs gateway-admin`，重新签发 Key 后重启 portal |
| 管理台 401 | `ADMIN_UI_PUBLIC_PATH` 与门户前缀不一致，或会话密钥不一致 |
| 接入指南显示 `/v1/...` 或 `localhost:8790` | `NEXT_PUBLIC_PROXY_BASE` 没配或配成容器内地址，改完 `--build` |
| 成员模式不出现 | 未填腾讯云 CAM 凭据（设置 → 成员组织） |
| 构建失败 | `docker compose build <服务名>` 看完整输出，不要改 Dockerfile 绕开 |

---

## 约束

- 不为成员模式另起一套应用或 compose：成员自购是同一应用内的模式。
- 管理员名单只存数据库（`portal.admins`），不写 env；名单为空时首个合法登录者会自动认领，上线前先配好。
- 真实密钥（`client_secret`、云厂商 AK/SK、供应商 Key）不进文件、日志或回复，由用户在页面输入。
- 不改端口规避冲突；不改代码绕过配置问题。
- 系统级安装前先告知用户会弹窗要密码，得到同意再执行。
