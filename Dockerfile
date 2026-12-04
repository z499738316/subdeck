# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# 内嵌订阅转换核心
#
# 固定 Sub-Store 上游版本并在构建时校验 SHA-256。转换核心作为 Deck 容器
# 内的 127.0.0.1 子进程运行，不再有独立的 Sub-Store 容器或前端构建。
# 升级时修改 SUBSTORE_VERSION / SUBSTORE_BUNDLE_SHA256 后重新构建。
# ---------------------------------------------------------------------------
FROM node:26.13.0-alpine AS substore

ARG SUBSTORE_VERSION=2.44.2
ARG SUBSTORE_BUNDLE_SHA256=8edbf4b5b47fc68a711790049625df7beac5bd1c8853f52e4d39d8f42dee494a

RUN apk add --no-cache curl \
 && curl -fsSL --retry 3 --retry-delay 2 \
      -o /sub-store.bundle.js \
      "https://github.com/sub-store-org/Sub-Store/releases/download/${SUBSTORE_VERSION}/sub-store.bundle.js" \
 && echo "${SUBSTORE_BUNDLE_SHA256}  /sub-store.bundle.js" | sha256sum -c - \
 && curl -fsSL --retry 3 --retry-delay 2 \
      -o /Sub-Store-LICENSE \
      "https://raw.githubusercontent.com/sub-store-org/Sub-Store/${SUBSTORE_VERSION}/LICENSE"

# ---------------------------------------------------------------------------
# React 前端构建（仅构建阶段需要 devDependencies）
# ---------------------------------------------------------------------------
FROM node:26.13.0-alpine AS web

WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY scripts ./scripts
COPY web ./web
RUN npm run build:web

# ---------------------------------------------------------------------------
# Go 采集器（构建期下载固定工具链并校验 SHA-256；运行镜像不含 Go）
# ---------------------------------------------------------------------------
FROM node:26.13.0-alpine AS agent

RUN apk add --no-cache libc6-compat tar
WORKDIR /app
COPY package.json ./
COPY scripts/build-agent.mjs ./scripts/
# build-agent.mjs 的 import 闭包（版本格式校验，C-10）；运行镜像由主阶段 COPY src 覆盖。
COPY src/shared/agent-version.js ./src/shared/agent-version.js
COPY agent ./agent
# 发布签名私钥只以 BuildKit secret 挂载到本 RUN；缺失时构建失败（不产出无签名产物）。
# 私钥不 COPY、不进 ARG/ENV/镜像层；agent 源码内置生产公钥并断言与签名 key 一致。
# AGENT_TEST_BUILD/AGENT_TEST_PUBLIC_KEY_B64 仅供隔离容器冒烟用测试 key 构建：
# 默认空值，生产构建行为不变（仍校验内置生产公钥）。
ARG AGENT_TEST_BUILD=
ARG AGENT_TEST_PUBLIC_KEY_B64=
RUN --mount=type=secret,id=agent_signing_key,required=true \
    AGENT_SIGNING_KEY=/run/secrets/agent_signing_key \
    AGENT_TEST_BUILD="${AGENT_TEST_BUILD}" \
    AGENT_TEST_PUBLIC_KEY_B64="${AGENT_TEST_PUBLIC_KEY_B64}" \
    node scripts/build-agent.mjs

# ---------------------------------------------------------------------------
# VictoriaMetrics（固定官方版本；运行镜像只复制二进制，不安装其他内容）
#
# 固定 tag，不使用 latest；官方镜像多架构，Docker 按目标平台取对应二进制。
# 版本升级需同时更新本行、docker-vm-start.sh 的 VM_VERSION 与
# THIRD_PARTY_NOTICES.md，并由 test/dockerfile-vm-bundle.test.js 校验一致性。
# ---------------------------------------------------------------------------
FROM victoriametrics/victoria-metrics:v1.157.0 AS vm

# ---------------------------------------------------------------------------
# 生产依赖（运行镜像只复制本阶段 node_modules；不安装 devDependencies）
# ---------------------------------------------------------------------------
FROM node:26.13.0-alpine AS deps

WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev

# ---------------------------------------------------------------------------
# Sub-Deck
# ---------------------------------------------------------------------------
FROM node:26.13.0-alpine

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    SUBSTORE_EMBEDDED=true \
    SUBSTORE_EMBED_PORT=3100 \
    SUBSTORE_BUNDLE_PATH=/app/substore/sub-store.bundle.cjs \
    SUBSTORE_DATA_DIR=/data/substore \
    VM_ENABLED=1 \
    VM_RETENTION_PERIOD=90d \
    VM_MEMORY_LIMIT=256MB \
    VM_LATENCY_OFFSET=10s \
    VM_URL=http://127.0.0.1:8428 \
    VM_QUEUE_MAX=2000

WORKDIR /app

# su-exec 用于修复数据目录权限后以非 root 用户运行应用
RUN apk add --no-cache su-exec \
 && mkdir -p /data/substore /app/substore \
 && chown node:node /data /data/substore

COPY package.json server.js ./
COPY src ./src
# 生产依赖：白名单 fastify + @fastify/cookie 及其传递依赖；不含前端 devDependencies。
COPY --from=deps /app/node_modules ./node_modules
# 迁移 CLI（P9 slug 全量重随机）：只复制离线迁移入口的 import 闭包，
# 不复制 scripts 中的门禁/格式化脚本（它们依赖 devDependencies，运行镜像未安装）。
COPY scripts/migrate-slug-rerandom.js ./scripts/
COPY scripts/lib/migration-backup.js \
     scripts/lib/migration-cli.js \
     scripts/lib/migration-util.js \
     scripts/lib/rerandom-apply.js \
     scripts/lib/rerandom-cache.js \
     scripts/lib/rerandom-cli.js \
     scripts/lib/rerandom-marker.js \
     scripts/lib/rerandom-plan-file.js \
     scripts/lib/rerandom-plan.js \
     scripts/lib/rerandom-recover.js \
     scripts/lib/rerandom-report-failure.js \
     scripts/lib/rerandom-report-files.js \
     scripts/lib/rerandom-report.js \
     scripts/lib/rerandom-snapshot.js \
     scripts/lib/rerandom-tool-scope.js \
     scripts/lib/rerandom-updates.js \
     scripts/lib/rerandom-validate.js \
     scripts/lib/slug-report.js \
     ./scripts/lib/
COPY --from=web /app/public ./public
COPY --from=agent /app/public/agent ./public/agent
# 内置 VictoriaMetrics：官方二进制原样复制（root:root 0755），运行时不下载。
COPY --from=vm /victoria-metrics-prod /usr/local/bin/victoria-metrics
COPY docker-entrypoint.sh /usr/local/bin/sub-deck-entrypoint
COPY docker-vm-start.sh /usr/local/bin/subdeck-vm-start
RUN chmod +x /usr/local/bin/sub-deck-entrypoint \
 && chmod 0755 /usr/local/bin/subdeck-vm-start

# 容器内转换核心与许可证（不对外暴露端口）
# .cjs：上游 bundle 是 CommonJS，避免被本项目的 "type": "module" 当作 ESM
COPY --from=substore /sub-store.bundle.js ./substore/sub-store.bundle.cjs
COPY --from=substore /Sub-Store-LICENSE ./licenses/Sub-Store-AGPL-3.0.txt
COPY THIRD_PARTY_NOTICES.md ./licenses/THIRD_PARTY_NOTICES.md
COPY licenses/Apache-2.0.txt ./licenses/Apache-2.0.txt
COPY LICENSE ./licenses/Sub-Deck-AGPL-3.0.txt

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/deck/api/auth/me').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["sub-deck-entrypoint"]
CMD ["node", "--no-warnings", "server.js"]
