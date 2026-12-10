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

登录协议在「设置 → 登录认证」选，四选一：`oauth2` / `cas` / `wecom`（企业微信）/ `local`（本地账号）。

- **不接 SSO、也不建本地账号**：直接用引导账号登录，跳过本节。
- **接 SSO**：改 `deploy/init/010-login-config.sql` 顶部「学校对接参数」（provider / 端点 / client_id），`portal-seed` 建库后写入；`client_secret` 只能在启动后到设置页填一次。
- **企业微信**：填 CorpID / AgentID / 应用 Secret，授权范围留空即 `snsapi_base`。
- **本地账号**：账号在网关管理台「用户」页建或 CSV 导入，登录页变成账号 + 口令，首次登录需改密（`/account/password`）。
- 回调地址：`http://localhost:3000/tokenhub/portal/api/auth/callback`，需登记到 IdP 白名单。CAS 需要学校把 `localhost` 加进 service 白名单；加不了就先不接，上线再用正式域名验。

## 5. 启动门户

```bash
npm ci
npm run dev:local     # http://localhost:3000/tokenhub/portal
```

本地 profile 已把成员模式设为 `mock`（`MEMBER_ACCOUNT_PROVIDER=mock` + `PORTAL_ALLOW_LOCAL_MOCK=1`），不用腾讯云凭据也能走通成员入口。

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
