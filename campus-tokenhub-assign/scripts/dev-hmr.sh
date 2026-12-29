#!/usr/bin/env bash
# 本地热更新联调：门户（next dev）与网关（proxy / admin 的 tsx 运行时）跑在宿主机，
# nginx 仍用容器占 8088，把 /tokenhub/* 转发到 host.docker.internal 上的本地进程。
#
# 为什么这么拆：门户与网关改代码要即时生效，但门户的 basePath、管理台的前缀剥离、
# 网关的 /tokenhub 前缀都必须由一个**统一的入口**完成，否则 Cookie 路径（/tokenhub）
# 与管理台入口根本对不上。nginx 只做转发，保留容器形态最省事（本机不必装 nginx）。
#
# 拓扑：
#   浏览器 → 127.0.0.1:8088（nginx 容器）
#     ├── /tokenhub/portal/** → host.docker.internal:3000  门户 next dev（原样透传前缀）
#     ├── /tokenhub/admin/**  → host.docker.internal:8789  管理台（剥一次前缀）
#     └── /tokenhub/**        → host.docker.internal:8790  推理网关（剥 /tokenhub）
#   Postgres 仍在容器里（127.0.0.1:5433）。
#
# nginx 配置不是另抄一份，而是每次启动从 deploy/nginx.conf.template 渲染：
# 只把三个后端地址换成本机端口，其余 location / 头 / 超时与线上完全一致。
#
# 用法：
#   ./scripts/dev-hmr.sh            # 启动（前台，Ctrl+C 停本地进程）
#   ./scripts/dev-hmr.sh stop       # 停本地进程与 dev nginx（不动 postgres）
#   ./scripts/dev-hmr.sh restore    # 停本地链路并恢复 docker 全栈
#   ./scripts/dev-hmr.sh status     # 看当前链路状态
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PROJECT_ROOT="$(cd "$ROOT/.." && pwd)"
GW="$ROOT/local-stack/octafuse-gateway"
ENV_FILE="$ROOT/.env.dual"
COMPOSE_FILE="$PROJECT_ROOT/docker-compose.yml"

# 运行产物一律放在**门户项目目录之外**（$PROJECT_ROOT/.tmp-dev，而不是 $ROOT/.tmp-dev）。
# 原因：`next dev` 监听门户项目目录，任何被写进去的文件都算「源码变更」→ 整页 reload；
# 而本脚本的日志每秒都在被写，放进去就是死循环（现象：页面骨架屏反复刷新，
# nginx 侧每次都是全套 _next/static 304 + 新的 _next/hmr 101 + 页面 GET）。
DEV_DIR="$PROJECT_ROOT/.tmp-dev"
LOG_DIR="$DEV_DIR/logs"
PID_FILE="$DEV_DIR/pids"
NGINX_CONF="$DEV_DIR/nginx.default.conf"

NGINX_NAME="campus-tokenhub-dev-nginx"
NGINX_IMAGE="nginx:1.27-alpine"
# dev nginx 专用的用户自定义网络（只为拿到 Docker 内置 DNS，见 start_dev_nginx）
DEV_NETWORK="campus-tokenhub-dev"

PORTAL_PORT=3000
ADMIN_PORT=8789
PROXY_PORT=8790
PG_PORT=5433

C_BLUE='\033[36m'; C_GREEN='\033[32m'; C_YELLOW='\033[33m'; C_RED='\033[31m'; C_OFF='\033[0m'
info() { printf "${C_BLUE}[   ..   ]${C_OFF} %s\n" "$*"; }
ok()   { printf "${C_GREEN}[   OK   ]${C_OFF} %s\n" "$*"; }
warn() { printf "${C_YELLOW}[  WARN  ]${C_OFF} %s\n" "$*"; }
fail() { printf "${C_RED}[  FAIL  ]${C_OFF} %s\n" "$*"; }
die()  { fail "$*"; exit 1; }

port_pids() { lsof -nP -ti "tcp:$1" -sTCP:LISTEN 2>/dev/null || true; }

compose() { docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }

load_env() {
  [ -f "$ENV_FILE" ] || die "缺少 ${ENV_FILE}（从 .env.dual.example 复制一份再填值）"
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a

  : "${POSTGRES_PASSWORD:?$ENV_FILE 里没有 POSTGRES_PASSWORD}"
  : "${SESSION_SECRET:?$ENV_FILE 里没有 SESSION_SECRET}"
  : "${OCTAFUSE_ADMIN_API_KEY:?$ENV_FILE 里没有 OCTAFUSE_ADMIN_API_KEY（门户调网关管理接口用）}"

  PG_USER="${POSTGRES_USER:-octafuse}"
  PG_DB="${POSTGRES_DB:-octafuse}"
  NGINX_PORT="${NGINX_HOST_PORT:-8088}"
  NGINX_BIND="${NGINX_HOST_BIND:-127.0.0.1}"

  # 口令可能含 URL 保留字符，统一编码后再拼连接串
  DATABASE_URL="$(node -e 'const u=process.argv[1],p=process.argv[2],db=process.argv[3];process.stdout.write(`postgres://${u}:${encodeURIComponent(p)}@127.0.0.1:${process.argv[4]}/${db}`)' \
    "$PG_USER" "$POSTGRES_PASSWORD" "$PG_DB" "$PG_PORT")"
}

preflight_docker() {
  docker info >/dev/null 2>&1 || die "Docker 未运行：先启动 Docker Desktop / colima"
  docker compose version >/dev/null 2>&1 || die "需要 Docker Compose v2"
}

# --------------------------------------------------------------- 停止本地链路
# 只杀本脚本记录的 pid 及其子孙。**不能**按端口兜底 kill：
# colima 的 `ssh: .../colima/ssh.sock [mux]` 会监听 8088 / 8790 / 5433 这类被
# 容器映射的端口，按端口杀会把这个 mux 干掉，随后 docker CLI 全部连不上守护进程。
kill_tree() {
  local pid="$1" kid
  for kid in $(pgrep -P "$pid" 2>/dev/null || true); do
    kill_tree "$kid"
  done
  kill "$pid" 2>/dev/null
}

stop_pids() {
  [ -f "$PID_FILE" ] || return 0
  local pid
  while read -r pid; do
    [ -n "${pid:-}" ] && kill_tree "$pid"
  done < "$PID_FILE"
  rm -f "$PID_FILE"
  sleep 1
  local port pids
  for port in "$PORTAL_PORT" "$ADMIN_PORT" "$PROXY_PORT"; do
    pids="$(port_pids "$port")"
    if [ -n "$pids" ]; then
      warn "端口 $port 仍被 pid $(echo "$pids" | tr '\n' ' ') 占用，请手动确认后处理："
      ps -p "$(echo "$pids" | head -1)" -o command= | cut -c1-100
    fi
  done
}

stop_dev_nginx() {
  if docker inspect "$NGINX_NAME" >/dev/null 2>&1; then
    docker rm -f "$NGINX_NAME" >/dev/null 2>&1
    ok "已移除 dev nginx 容器"
  fi
}

cmd_stop() {
  stop_pids
  stop_dev_nginx
  ok "本地门户 / 网关 / dev nginx 已停止（Postgres 容器保持运行）"
  info "恢复 docker 全栈：$0 restore"
}

cmd_restore() {
  stop_pids
  stop_dev_nginx
  info "重新拉起 docker 全栈…"
  compose up -d
  ok "docker 全栈已恢复（nginx 8088 由容器提供）"
}

cmd_status() {
  load_env
  local port pids cmd owner
  for port in "$PORTAL_PORT" "$ADMIN_PORT" "$PROXY_PORT" "$NGINX_PORT"; do
    pids="$(port_pids "$port")"
    if [ -n "$pids" ]; then
      cmd="$(ps -p "$(echo "$pids" | head -1)" -o command= | cut -c1-70)"
      printf '  :%s  pid %s  %s\n' "$port" "$(echo "$pids" | tr '\n' ' ')" "$cmd"
      # colima 的端口转发（ssh mux）占着端口 = 该端口背后是 docker 容器，
      # 不是本地进程 —— 这时改代码不生效，且本地进程已经绑不上这个端口。
      # 8088 本来就应该由 dev nginx 容器提供，不在告警范围内。
      if [ "$port" != "$NGINX_PORT" ]; then
        case "$cmd" in
          *"colima/ssh.sock"*|*"ssh:"*)
            warn "  :$port 由 docker 容器占用（colima 转发），本地进程没在服务这个端口；先停掉 docker 里的应用容器"
            ;;
        esac
      fi
    else
      printf '  :%s  (未监听)\n' "$port"
    fi
  done
  docker inspect "$NGINX_NAME" >/dev/null 2>&1 \
    && echo "  dev nginx 容器：存在（${NGINX_NAME}）" \
    || echo "  dev nginx 容器：不存在（8088 若在监听就是 docker 全栈的 nginx）"
}

# --------------------------------------------------------------- nginx 配置
# 从线上模板渲染：只换三个后端地址 + 两个 envsubst 占位符，其余原样。
render_nginx_conf() {
  mkdir -p "$DEV_DIR"
  node - "$ROOT/deploy/nginx.conf.template" "$NGINX_CONF" \
    "$PORTAL_PORT" "$PROXY_PORT" "$ADMIN_PORT" \
    "${NGINX_PUBLIC_PROTO:-http}" "${NGINX_RESOLVER:-127.0.0.11}" <<'NODE' || return 1
const fs = require('node:fs');
const [src, dest, portalPort, proxyPort, adminPort, proto, resolver] = process.argv.slice(2);
const upstream = (name, hostPort, text) => {
  const re = new RegExp(`(set\\s+\\$${name}\\s+)[^;]+;`);
  if (!re.test(text)) throw new Error(`模板里找不到 set $${name}，nginx.conf.template 结构变了`);
  return text.replace(re, (_m, head) => `${head}host.docker.internal:${hostPort};`);
};
let text = fs.readFileSync(src, 'utf8');
text = upstream('portal_backend', portalPort, text);
text = upstream('proxy_backend', proxyPort, text);
text = upstream('admin_backend', adminPort, text);
text = text.replaceAll('${NGINX_PUBLIC_PROTO}', proto).replaceAll('${NGINX_RESOLVER}', resolver);
if (text.includes('${')) throw new Error('还有未替换的模板占位符，nginx 会起不来');
fs.writeFileSync(dest, text);
NODE
}

start_dev_nginx() {
  if ! render_nginx_conf; then
    fail "渲染 nginx 配置失败"
    return 1
  fi
  docker run --rm -v "$NGINX_CONF:/etc/nginx/conf.d/default.conf:ro" "$NGINX_IMAGE" nginx -t >/dev/null 2>&1 \
    || { fail "渲染出来的 nginx 配置没通过 nginx -t"; docker run --rm -v "$NGINX_CONF:/etc/nginx/conf.d/default.conf:ro" "$NGINX_IMAGE" nginx -t; return 1; }

  # 必须挂到**用户自定义网络**：只有这种网络才有 Docker 内置 DNS（127.0.0.11），
  # 默认 bridge 上 resolver 直接 connection refused，host.docker.internal 解析不出来
  # （实测报错：recv() failed (111: Connection refused) while resolving, resolver: 127.0.0.11:53）。
  docker network inspect "$DEV_NETWORK" >/dev/null 2>&1 || docker network create "$DEV_NETWORK" >/dev/null

  docker rm -f "$NGINX_NAME" >/dev/null 2>&1
  # 不要加 --add-host host.docker.internal:host-gateway：colima 已通过内置 DNS 把
  # host.docker.internal 指到能回宿主机回环的地址，覆盖成网桥地址反而打不通。
  docker run -d --name "$NGINX_NAME" --restart unless-stopped \
    --network "$DEV_NETWORK" \
    -p "${NGINX_BIND}:${NGINX_PORT}:80" \
    -v "$NGINX_CONF:/etc/nginx/conf.d/default.conf:ro" \
    "$NGINX_IMAGE" >/dev/null || { fail "dev nginx 容器启动失败"; return 1; }
  ok "dev nginx 已监听 ${NGINX_BIND}:${NGINX_PORT}（转发到本机 3000 / 8789 / 8790）"
}

# --------------------------------------------------------------- 门户 dev 缓存
# `.next` 里躺着 production build 产物（BUILD_ID / prerender-manifest.json）时，
# `next dev` 复用它会出现「编译 → 整页 reload → 再编译」的死循环：
# 现象是页面骨架屏/整页一闪一闪，nginx 日志每秒一套 _next/static 304 + 新的 _next/hmr 101。
# 这里做三件事：
# 1) 发现是生产产物就先挪走（dev 用不到它，重新 build 即可复现）；
# 2) 上次残留在 `.next/dev` 里的 Turbopack 开发缓存也挪走：缓存写坏或与当前源码/依赖不匹配时，
#    每次请求都会重新编译 middleware / instrumentation，编译完广播整页 reload，浏览器刷新又触发
#    下一次请求 → 页面无限刷新（dev 缓存只影响首屏编译速度，清掉最稳；确实要保留设 DEV_HMR_KEEP_CACHE=1）；
# 3) DEV_HMR_RESET_CACHE=1 时无条件彻底清空（兜底逃生口）。
reset_portal_dev_cache() {
  local next_dir="$ROOT/.next"
  [ -d "$next_dir" ] || return 0

  if [ "${DEV_HMR_RESET_CACHE:-0}" = "1" ]; then
    rm -rf "$next_dir"
    ok "已按 DEV_HMR_RESET_CACHE=1 清空门户 .next（首屏编译会慢一些）"
    return 0
  fi

  if [ -f "$next_dir/BUILD_ID" ] || [ -f "$next_dir/prerender-manifest.json" ]; then
    local backup="$DEV_DIR/next-prod-build"
    rm -rf "$backup"
    mv "$next_dir" "$backup"
    ok "门户 .next 里是 production build 产物，已挪到 ${backup}（避免 next dev 复用后无限刷新）"
    return 0
  fi

  if [ -d "$next_dir/dev" ] && [ "${DEV_HMR_KEEP_CACHE:-0}" != "1" ]; then
    local dev_backup="$DEV_DIR/next-dev-cache-stale"
    rm -rf "$dev_backup"
    mv "$next_dir" "$dev_backup"
    ok "已挪走上次残留的 .next/dev 缓存到 ${dev_backup}（避免 Turbopack 复用脏缓存后页面无限刷新）"
  fi
}

# --------------------------------------------------------------- 管理台前端产物
# 管理台 UI 是 Vite 产出的静态包，前缀在**构建期**注入。走 nginx 前缀访问时，
# 产物必须是按 /tokenhub/admin 构建的，否则浏览器会去根路径取 /assets/*（被网关 404）。
ensure_admin_ui_prefix() {
  local want='/tokenhub/admin'
  local version="$GW/packages/admin/ui-dist/ui-version.json"
  if [ -f "$version" ] && grep -q "\"publicPath\":\"$want\"" "$version"; then
    ok "管理台前端产物前缀已是 $want"
    return 0
  fi
  info "管理台前端产物前缀不匹配，重建 ui-dist（一次约 10~20s，之后改 UI 需手动重建）…"
  ( cd "$GW" && ADMIN_UI_PUBLIC_PATH="$want" npm run build:ui -w @octafuse/admin ) >>"$LOG_DIR/admin-ui-build.log" 2>&1 \
    || { fail "ui-dist 构建失败，日志：$LOG_DIR/admin-ui-build.log"; return 1; }
  ok "管理台前端产物已按 $want 重建"
}

# --------------------------------------------------------------- 三个本地进程
start_proc() {
  local name="$1" dir="$2"
  shift 2
  ( cd "$dir" && exec env "$@" ) >>"$LOG_DIR/$name.log" 2>&1 &
  echo "$!" >>"$PID_FILE"
  ok "$name 已拉起（pid $!，日志 $LOG_DIR/$name.log）"
}

wait_http() {
  local url="$1" desc="$2" max="${3:-180}" i=0 code
  while [ "$i" -lt "$max" ]; do
    code="$(curl -s -o /dev/null -w '%{http_code}' -m 5 "$url" 2>/dev/null)"
    [ "$code" = "200" ] && return 0
    sleep 2
    i=$((i + 2))
    if [ $((i % 20)) -eq 0 ]; then printf '         …%ss（%s）\n' "$i" "$desc"; fi
  done
  return 1
}

start_portal() {
  start_proc portal "$ROOT" \
    -u NODE_OPTIONS \
    PORTAL_BASE_PATH=/tokenhub/portal \
    PORTAL_DATABASE_URL="$DATABASE_URL" \
    PORTAL_COOKIE_PATH=/tokenhub \
    PORTAL_COOKIE_DOMAIN= \
    PORTAL_DATA_DIR="$DEV_DIR/portal-data" \
    PUBLIC_BASE_URL="http://localhost:${NGINX_PORT}" \
    ADMIN_PUBLIC_BASE_URL="http://localhost:${NGINX_PORT}/tokenhub/admin" \
    NEXT_PUBLIC_PROXY_BASE="http://localhost:${NGINX_PORT}/tokenhub" \
    COOKIE_SECURE=false \
    OCTAFUSE_ADMIN_BASE="http://127.0.0.1:${ADMIN_PORT}" \
    OCTAFUSE_PROXY_BASE="http://127.0.0.1:${PROXY_PORT}" \
    TRUST_PROXY_HEADERS=true \
    npm run dev
}

start_admin() {
  start_proc admin "$GW/packages/admin" \
    DATABASE_DRIVER=postgres \
    DATABASE_URL="$DATABASE_URL" \
    PORT="$ADMIN_PORT" \
    ADMIN_UI_PUBLIC_PATH=/tokenhub/admin \
    ADMIN_AUTH_MODE=portal \
    PORTAL_SESSION_SECRET="$SESSION_SECRET" \
    PORTAL_LOGIN_URL="http://localhost:${NGINX_PORT}/tokenhub/portal/login" \
    PORTAL_LOGOUT_URL="http://127.0.0.1:${PORTAL_PORT}/tokenhub/portal/api/auth/logout" \
    ADMIN_USERNAME="${ADMIN_USERNAME:-${OCTAFUSE_ADMIN_USERNAME:-admin}}" \
    ADMIN_PASSWORD="${ADMIN_PASSWORD:-${OCTAFUSE_ADMIN_PASSWORD:-}}" \
    ADMIN_PASSWORD_LOGIN=on \
    ADMIN_COOKIE_SECURE= \
    npm run dev:node
}

start_proxy() {
  start_proc proxy "$GW" \
    DATABASE_DRIVER=postgres \
    DATABASE_URL="$DATABASE_URL" \
    PORT="$PROXY_PORT" \
    REQUEST_CONTENT_CAPTURE="${REQUEST_CONTENT_CAPTURE:-on}" \
    npm run dev:proxy:node
}

cleanup() {
  echo
  info "收到退出信号，停止本地进程…"
  stop_pids
  stop_dev_nginx
  info "已停止。恢复 docker 全栈：$0 restore"
  exit 0
}

# 终端里合并 tail 三个日志；日志文件本身保留原文。
# Next dev 每次编译都会重复打十几行 instrumentation.ts 的 Edge Runtime 警告
# （process.exit 不被 Edge 支持），不过滤会把这些真正的业务日志淹掉。
# 需要看原文时：DEV_HMR_RAW_LOG=1 ./scripts/dev-hmr.sh
tail_logs() {
  local files=("$LOG_DIR/proxy.log" "$LOG_DIR/admin.log" "$LOG_DIR/portal.log")
  if [ "${DEV_HMR_RAW_LOG:-0}" = "1" ]; then
    tail -n 0 -F "${files[@]}"
    return
  fi
  tail -n 0 -F "${files[@]}" | awk '
    /^⚠ \.\/src\/instrumentation\.ts:/ { noise = 1 }
    noise == 1 && /^Ecmascript file had an error$/ { noise = 0; next }
    noise == 0 { print; fflush() }
  '
}

cmd_start() {
  mkdir -p "$LOG_DIR"
  rm -f "$PID_FILE"
  trap cleanup INT TERM

  printf '\n=== campus-tokenhub 本地热更新链路 ===\n'
  info "仓库：$ROOT"

  preflight_docker
  load_env

  # 1) 把 docker 里的门户 / 网关 / nginx 容器停下（保留 postgres 与数据卷）
  info "[1/5] 停掉 docker 里的门户与网关容器（保留 Postgres）"
  compose stop nginx portal gateway-admin gateway-proxy >/dev/null 2>&1 || true
  # 自己的 dev nginx 也先收掉：上一轮如果被 SIGKILL（trap 没跑），它会一直占着 8088，
  # 端口检查就会失败、守护循环空转。名字是我们独有的，删它安全。
  stop_dev_nginx >/dev/null 2>&1 || true
  compose up -d postgres migrate >/dev/null || die "Postgres / migrate 起不来：docker compose logs postgres"
  ok "Postgres 就绪（127.0.0.1:${PG_PORT}/${PG_DB}）"

  # 1.5) 确认停干净：别的终端 / 另一窗口若同时跑 `docker compose up`，会把容器又拉起来，
  # 那时网关 proxy 的 8790 映射会盖住本地 proxy（IPv4 走容器、IPv6 走本地），排查起来极隐蔽。
  local running
  running="$(compose ps --status running --format '{{.Service}}' 2>/dev/null | tr '\n' ' ')"
  case " $running " in
    *" portal "*|*" gateway-admin "*|*" gateway-proxy "*|*" nginx "*)
      fail "docker 里还有应用容器在跑：$running"
      info "别处正在跑 docker compose up 时不能用本模式；先停掉它，再执行：$0"
      exit 1
      ;;
  esac

  # 2) 端口占用检查：这三个端口必须留给本地进程，8088 必须留给 dev nginx
  local port pids
  for port in "$PORTAL_PORT" "$ADMIN_PORT" "$PROXY_PORT" "$NGINX_PORT"; do
    pids="$(port_pids "$port")"
    if [ -n "$pids" ]; then
      fail "端口 $port 已被占用：pid $(echo "$pids" | tr '\n' ' ')"
      ps -p "$(echo "$pids" | head -1)" -o command= | cut -c1-100
      info "若是上次残留：$0 stop"
      exit 1
    fi
  done
  ok "端口 $PORTAL_PORT / $ADMIN_PORT / $PROXY_PORT / $NGINX_PORT 空闲"

  # 3) 管理台 UI 产物前缀（走 nginx 必须带前缀，否则资源 404）
  ensure_admin_ui_prefix || exit 1

  # 3.5) 门户 .next：production 产物 / 坏掉的 dev 缓存都会让页面无限刷新
  reset_portal_dev_cache

  # 4) dev nginx
  start_dev_nginx || exit 1

  # 5) 三个本地进程
  printf '\n'
  start_proxy
  start_admin
  start_portal

  printf '\n'
  info "等待服务就绪（门户首次编译可能要 30s+）…"
  wait_http "http://127.0.0.1:${PROXY_PORT}/health" "网关 proxy" 120 \
    || { fail "网关 proxy 未就绪，日志：$LOG_DIR/proxy.log"; tail -20 "$LOG_DIR/proxy.log"; exit 1; }
  ok "网关 proxy 就绪"
  wait_http "http://127.0.0.1:${ADMIN_PORT}/dashboard" "网关 admin" 180 \
    || { fail "网关 admin 未就绪，日志：$LOG_DIR/admin.log"; tail -20 "$LOG_DIR/admin.log"; exit 1; }
  ok "网关 admin 就绪"
  wait_http "http://127.0.0.1:${PORTAL_PORT}/tokenhub/portal/api/health" "门户" 240 \
    || { fail "门户未就绪，日志：$LOG_DIR/portal.log"; tail -20 "$LOG_DIR/portal.log"; exit 1; }
  ok "门户就绪"

  # 6) 经 nginx 走一遍，确认整条链路通（门户 / 网关各自通不代表 nginx 那一跳通：
  #    dev nginx 若不在自定义网络上，host.docker.internal 解析会失败并返回 502）
  local entry health
  entry="$(curl -s -m 15 "http://127.0.0.1:${NGINX_PORT}/tokenhub/portal/api/health" || true)"
  health="$(curl -s -m 15 "http://127.0.0.1:${NGINX_PORT}/tokenhub/health" || true)"
  if [ -z "$health" ] || [ -z "$entry" ]; then
    fail "经 nginx 的链路不通（${NGINX_PORT} → host.docker.internal）"
    docker logs --tail 15 "$NGINX_NAME" 2>&1 | sed 's/^/        /'
    exit 1
  fi
  printf '\n=== 全部就绪（入口全部经 nginx）===\n'
  printf '  门户      http://localhost:%s/tokenhub/portal\n' "$NGINX_PORT"
  printf '  管理台    http://localhost:%s/tokenhub/admin\n' "$NGINX_PORT"
  printf '  网关      http://localhost:%s/tokenhub/health  → %s\n' "$NGINX_PORT" "$health"
  printf '  门户健康  %s\n' "$entry"
  printf '\n  热更新：改 %s 下 src/ 直接生效；改网关 packages/(proxy|admin) 的**服务端**代码 tsx 会重启，\n' "$ROOT"
  printf '          改管理台 UI（packages/admin/ui/**）需要手动重建：\n'
  printf '          (cd %s && ADMIN_UI_PUBLIC_PATH=/tokenhub/admin npm run build:ui -w @octafuse/admin)\n' "$GW"
  printf '\n  日志：%s\n  停止：Ctrl+C，或另开终端 %s stop\n\n' "$LOG_DIR" "$0"

  tail_logs
}

# 守护模式：链路被外部干掉（别的会话 kill / 跑 compose up 抢端口 / 进程崩）后自动重建。
# 每轮放在独立子 shell 里跑 cmd_start，`exit 1` 只退出子 shell，不会带崩守护循环。
# 双层检测：子脚本退出 → 重来；子脚本还活着但三个应用端口掉线（被 SIGTERM/SIGKILL 掉）→ 收掉重来。
cmd_supervise() {
  local interval="${DEV_HMR_RETRY_SECONDS:-10}" check="${DEV_HMR_CHECK_SECONDS:-15}"
  info "守护模式：进程掉线或链路退出后自动重建（要停请 tmux kill-session）"

  while true; do
    ( cmd_start ) &
    local run_pid=$!
    local seen_healthy=0 waited=0

    while kill -0 "$run_pid" 2>/dev/null; do
      sleep "$check"
      waited=$((waited + check))
      local port pid cmd healthy=1
      for port in "$PORTAL_PORT" "$ADMIN_PORT" "$PROXY_PORT"; do
        pid="$(port_pids "$port" | head -1)"
        cmd="$(ps -p "${pid:-0}" -o command= 2>/dev/null || true)"
        # 健康 = 端口有监听，且不是 docker 容器端口映射（colima 转发）。
        # 注意门户进程名是 `next-server (v16.4.6)`，不能只认 node。
        case "$cmd" in
          ''|*"colima/ssh.sock"*|*"ssh:"*) healthy=0 ;;
        esac
      done
      if [ "$healthy" = "1" ]; then
        seen_healthy=1
      elif [ "$seen_healthy" = "1" ]; then
        # 已经跑起来过再掉线，才判为“被干掉”；否则是在启动编译期，别误杀
        warn "检测到本地进程掉线（3000/8789/8790 有端口没在服务），重建链路…"
        kill_tree "$run_pid"
        break
      elif [ "$waited" -ge 300 ]; then
        warn "5 分钟内没能把三个本地进程拉起来，重建链路…"
        kill_tree "$run_pid"
        break
      fi
    done

    wait "$run_pid" 2>/dev/null
    info "本地链路已退出，${interval}s 后重建…"
    sleep "$interval"
  done
}

case "${1:-start}" in
  start) cmd_start ;;
  supervise) cmd_supervise ;;
  stop) cmd_stop ;;
  restore) cmd_restore ;;
  status) cmd_status ;;
  *) echo "用法：$0 [start|supervise|stop|restore|status]" >&2; exit 1 ;;
esac
