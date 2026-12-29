# 本地开发与调试（混合模式）

> 改代码、热更新、跑单测时看这里。**全栈部署**（门户 + 网关 + nginx，验收交付）见项目根 [`../../QUICKSTART.md`](../../QUICKSTART.md)。
> 本页命令都在 `campus-tokenhub-assign/` 下执行；卡点与端口速查见 [`RUNBOOK-local.md`](RUNBOOK-local.md)。

## 混合模式是什么

依赖（Postgres / 网关 proxy / 网关 admin）用容器跑，门户在宿主机跑 `next dev`（3000），改代码即时生效。没有 nginx，管理台入口打不开是预期，不是故障。

## 1. 准备

```bash
node -v                                          # >= 20
docker version --format '{{.Server.Version}}'    # 24+
docker compose version                           # v2
```

没有 Docker 时（先告诉用户「会弹窗要密码」，得到同意再执行）：

```bash
# macOS（有 brew）
brew install --cask docker

# macOS（无 brew，Apple Silicon；Intel 换 amd64）
curl -L -o /tmp/Docker.dmg https://desktop.docker.com/mac/main/arm64/Docker.dmg
hdiutil attach /tmp/Docker.dmg -nobrowse && cp -R /Volumes/Docker/Docker.app /Applications/ && hdiutil detach /Volumes/Docker
open -a Docker

# Windows（管理员 PowerShell）
winget install --id Docker.DockerDesktop -e --accept-package-agreements --accept-source-agreements

# Linux
curl -fsSL https://get.docker.com | sh
```

装不上见 [RUNBOOK-local.md](RUNBOOK-local.md)「Docker 安装失败的处理」。

## 2. 起依赖

```bash
docker compose up -d postgres migrate gateway-proxy gateway-admin
docker compose ps
```

首次构建网关镜像 10–20 分钟。等 `gateway-admin` 为 healthy 再继续。

## 3. 配 `.env`

```bash
cp .env.example .env
openssl rand -base64 48   # SESSION_SECRET
openssl rand -hex 24      # POSTGRES_PASSWORD
openssl rand -hex 12      # PORTAL_ADMIN_PASSWORD（引导账号口令）
```

写入以下键（`npm run dev:local` 会另生成 `.env.local` 覆盖地址类项，以它为准；`.env` 是基线，放密钥与口令）：

```bash
SESSION_SECRET=
POSTGRES_PASSWORD=
OCTAFUSE_ADMIN_API_KEY=<网关后台「系统集成 → 集成密钥」签发>
OCTAFUSE_EXTERNAL_SYSTEM=campus-tokenhub

PORTAL_BASE_PATH=/tokenhub/portal          # 本地也带前缀，否则页面 404
PUBLIC_BASE_URL=http://localhost:3000/tokenhub/portal
NEXT_PUBLIC_PROXY_BASE=http://localhost:8790
ADMIN_UI_PUBLIC_PATH=/tokenhub/admin
ADMIN_PUBLIC_BASE_URL=http://localhost:8088/tokenhub/admin
COOKIE_SECURE=false

PORTAL_ADMIN_USERNAME=ops-admin
PORTAL_ADMIN_PASSWORD=
PORTAL_ADMIN_LOGIN=auto
```

校验：`docker compose config >/dev/null && echo ok`。

## 4. 登录方式（可选）

登录协议在「设置 → 登录认证」选，四选一：`oauth2` / `cas` / `wecom`（企业微信）/ `local`（账号密码）。

- **不接 SSO、也不建本地账号**：直接用引导账号登录，跳过本节。
- **接 SSO**：改 `deploy/init/010-login-config.sql` 顶部「学校对接参数」（provider / 端点 / client_id），`portal-seed` 建库后写入；`client_secret` 只能在启动后到设置页填一次。
- **企业微信**：填 CorpID / AgentID / 应用 Secret，授权范围留空即 `snsapi_base`。
- **账号密码**：账号在网关管理台「用户」页建或 CSV 导入，登录页变成账号 + 口令，首次登录需改密（`/account/password`）。
- 回调地址：`http://localhost:3000/tokenhub/portal/api/auth/callback`，需登记到 IdP 白名单。CAS 需要学校把 `localhost` 加进 service 白名单；加不了就先不接，上线再用正式域名验。

## 5. 启动门户

```bash
npm ci
npm run dev:local     # http://localhost:3000/tokenhub/portal
```

成员链路只对接真实腾讯云接口（没有本地 mock）：本地要跑成员入口，在「设置 → 成员组织」填一套真实 CAM 凭据即可；不填则该模式不可见，采买侧不受影响。

### 5.1 完整链路：门户 + 网关都本地热更新，nginx 仍占 8088

只想改代码、不想每次 `docker compose build` 时用这条链路。它把**门户与管理台/网关进程都放到宿主机**，
nginx 保留容器形态占 8088，反向转发到本机端口。入口与线上一致（`/tokenhub/...`），所以
Cookie 路径（`/tokenhub`）、管理台入口、学生端接入地址全都对得上，不用改任何前缀配置。

```bash
./scripts/dev-hmr.sh          # 或 npm run dev:hmr；前台运行，Ctrl+C 停
./scripts/dev-hmr.sh supervise   # 守护模式：进程掉线/链路退出后自动重建（tmux 里跑这个）
./scripts/dev-hmr.sh status
./scripts/dev-hmr.sh stop     # 只停本地链路，Postgres 容器保持
./scripts/dev-hmr.sh restore  # 停本地链路并恢复 docker 全栈
```

拓扑与热更新范围：

| 入口（nginx 8088） | 转发到 | 进程 | 改代码 |
| --- | --- | --- | --- |
| `/tokenhub/portal/**` | 本机 3000 | `next dev`（turbopack） | 门户 `src/` 即时生效 |
| `/tokenhub/admin/**` | 本机 8789（剥前缀） | `tsx packages/admin/runtime/node-server.ts` | 服务端代码自动重启；**UI 需手动重建 ui-dist** |
| `/tokenhub/**` | 本机 8790（剥 `/tokenhub`） | `tsx packages/proxy` | 自动重启 |

要点：

- nginx 配置不是另抄一份：每次启动从 `deploy/nginx.conf.template` 渲染，只把三个后端地址换成
  `host.docker.internal:<本机端口>`，location / 转发头 / SSE 超时与线上完全一致。
- 网关 proxy 在宿主机用 **8790**（8787 常被其它本地代理占用），端口在脚本里固定，不要改。
- 管理台 UI 是 Vite 静态产物，前缀在构建期注入；脚本会检查 `ui-dist/ui-version.json` 的
  `publicPath` 是否等于 `/tokenhub/admin`，不一致就自动重建一次。之后改 `packages/admin/ui/**`
  要自己重建：`cd local-stack/octafuse-gateway && ADMIN_UI_PUBLIC_PATH=/tokenhub/admin npm run build:ui -w @octafuse/admin`。
- 这条链路会先 `docker compose stop` 掉 portal / gateway-admin / gateway-proxy / nginx，
  只留 postgres。**期间别在别的终端跑 `docker compose up`**：容器会把 8790 的映射抢回去
  （IPv4 走容器、IPv6 走本地进程，现象是网关代码改了不生效），脚本启动时会检测并报错。
- 运行产物（日志 / pid / 渲染后的 nginx 配置 / 本地数据目录）放在**项目根** `.tmp-dev/`，
  **不能**放在门户目录 `campus-tokenhub-assign/` 里：`next dev` 监听该目录，日志每写一行就算
  「源码变更」→ 整页 reload → 又产生日志，页面会无限刷新（现象：骨架屏一直闪，nginx 侧每秒
  一套 `_next/static` 304 + 新的 `_next/hmr` 101 + 页面 GET）。
- 页面仍然反复刷新（dev 侧整页 reload 循环）时按顺序查：① 门户目录里有没有别的文件在被持续写；
  ② 清门户的 `.next` —— `DEV_HMR_RESET_CACHE=1 ./scripts/dev-hmr.sh`。`.next` 里是 production
  build 产物时 `next dev` 复用它会死循环，脚本现在会自动把它挪到 `.tmp-dev/next-prod-build`；
  上次残留的 `.next/dev` 脏缓存（每次请求都重编译 middleware/instrumentation → 广播整页 reload）
  也会在启动时自动挪到 `.tmp-dev/next-dev-cache-stale`（想保留设 `DEV_HMR_KEEP_CACHE=1`）。
- 需要长期挂着时用 `supervise`（建议放 tmux）：每 15 秒检查 3000/8789/8790 是否有本地进程在服务，
  掉线（被别人 kill、或别的会话 `docker compose up` 抢端口）就清场重建；脚本自身退出也会重来。
  停止用 `tmux kill-session -t tokenhub-dev`（Ctrl+C 只会让守护循环重开一轮）。

## 6. 自检

```bash
curl -s http://127.0.0.1:3000/tokenhub/portal/api/health    # {"status":"ok","gateway":true}
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8790/health
```

浏览器走一遍：`/tokenhub/portal/login` → 引导账号登录落在 `/settings` → 「登录认证」补 Secret 后只剩学校账号入口 → 领一个 `sk-` 密钥 → 调试页发「你好」，`/dashboard` 出现调用记录。

## 7. 质量门禁

```bash
npm run typecheck
npm test
npm run lint
npm run test:admin-nginx   # 改 nginx 模板时
```

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 页面 404 但容器 healthy | `PORTAL_BASE_PATH=/tokenhub/portal`，改完重启 dev |
| health 返回 `gateway:false` | `.env` 的 `OCTAFUSE_ADMIN_BASE` 应为容器服务名 `gateway-admin:8789`；看 `docker compose logs gateway-admin` |
| 保存参数报「Client Secret 不能为空」 | 设置页整表提交，五项一次填全 |
| 管理台入口 404 | 预期：混合模式没有 nginx，改用全栈验证 |
| 端口被占用 | 3000 / 8790 / 8789 / 5433；停掉占用进程，不要改端口规避 |
| 登录后又跳回登录页 | 清 `portal_session` Cookie，确认只从 3000 访问 |
