# ---- 依赖层 ----
FROM node:22-alpine AS deps
# 目录结构与仓库保持一致：门户在 <root>/app，共享包在 <root>/packages/portal-activity。
# 这样 package.json 里的 file:../packages/portal-activity 在本地和镜像里解析出同一个
# 相对位置，next.config 的 turbopack.root 也就能统一取 <root>。
WORKDIR /workspace/app
COPY --from=activity / /workspace/packages/portal-activity
COPY package.json package-lock.json ./
# postinstall 会把共享活动包从符号链接换成真实副本，脚本得先就位
COPY scripts/sync-activity-package.mjs ./scripts/
RUN npm ci

# ---- 构建层 ----
FROM node:22-alpine AS builder
WORKDIR /workspace/app
ENV NEXT_TELEMETRY_DISABLED=1
# 门户挂载路径前缀（线上 /tokenhub/portal）。basePath 是构建期配置，改动必须重建镜像。
ARG PORTAL_BASE_PATH=""
ENV PORTAL_BASE_PATH=${PORTAL_BASE_PATH}
# 包本体必须一起进构建层：deps 里的 node_modules/@campus/portal-activity 是指向
# /workspace/packages/portal-activity 的软链，只拷 node_modules 就是断链，
# Turbopack 会报 "Can't resolve '@campus/portal-activity'"。
COPY --from=activity / /workspace/packages/portal-activity
COPY --from=deps /workspace/app/node_modules ./node_modules
# 缓存击穿点：这一行的值变了，后面的 COPY 与 build 才一定会重跑。
# 起因是改完 src/ 后 `docker compose build` 偶发命中 COPY 缓存，镜像里仍是旧代码，
# 页面上看不出任何异常（改的功能就是不生效），排查成本极高。
# start-local.sh 会传时间戳；不传时默认 0，所以手动 build 依旧走缓存。
ARG CACHEBUST=0
COPY . .
# 构建上下文必须是唯一的门户根。历史上出现过把部署包解到已有部署目录里、形成
# `campus-tokenhub/campus-tokenhub/...` 嵌套副本的情况：Next 的类型检查会把副本里的
# 网关源码一起扫进来，用门户的 `@/*`（指向 ./src）解析管理台的 `@/lib/auth`，
# 报一堆与门户无关的 "Cannot find module"。这里提前拦住，避免又慢又难读的假报错。
RUN if [ -d campus-tokenhub ]; then \
		echo "构建上下文里存在嵌套副本 campus-tokenhub/：请删除该目录，或在正确的门户根目录重新构建" >&2; \
		exit 1; \
	fi
RUN npm run build

# ---- 运行层：只留 standalone 产物，非 root ----
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001

COPY --from=builder --chown=nextjs:nodejs /workspace/app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /workspace/app/.next/static ./.next/static
# 接入指南里的操作截图等静态资源（standalone 产物不会自动带上 public）
COPY --from=builder --chown=nextjs:nodejs /workspace/app/public ./public

# 成员账号申请单的落盘目录：命名卷首次挂载到镜像内已存在的路径时才继承这里的属主。
# 不预建的话，Docker 会以 root 创建挂载点，非 root 的 nextjs 进程写盘直接 EACCES。
RUN mkdir -p /app/.data && chown nextjs:nodejs /app/.data

USER nextjs
EXPOSE 3000

# 启动时 instrumentation 会校验环境变量，缺关键项直接退出
CMD ["node", "server.js"]
