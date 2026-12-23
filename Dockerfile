# syntax=docker/dockerfile:1
#
# 采集器签名路径（二选一）：
#
# 1) 开发/测试构建（自动升级不可用，不用于生产发布）：使用仓库外临时 Ed25519 key，
#    通过 BuildKit secret 传入，并用 AGENT_TEST_BUILD=1 + AGENT_TEST_PUBLIC_KEY_B64
#    让采集器内置测试公钥：
#      KEY_DIR=$(mktemp -d)
#      openssl genpkey -algorithm ed25519 -out "$KEY_DIR/agent.key"
#      chmod 600 "$KEY_DIR/agent.key"
#      PUB=$(openssl pkey -in "$KEY_DIR/agent.key" -pubout -outform DER | tail -c 32 | base64 -w0)
#      docker build \
#        --build-arg AGENT_TEST_BUILD=1 \
#        --build-arg AGENT_TEST_PUBLIC_KEY_B64="$PUB" \
#        --secret id=agent_signing_key,src="$KEY_DIR/agent.key" \
#        -t sub-deck:dev .
#      rm -rf "$KEY_DIR"
#    测试公钥构建的采集器无法通过内置生产公钥校验，自动升级不可用。
#
# 2) 官方发布构建（仅维护者）：签名 key 是仓库外 600 权限的 Ed25519 生产私钥，
#    以 BuildKit secret 从 /run/secrets/agent_signing_key 只读挂载，不传
#    AGENT_TEST_BUILD；签名 key 必须与 agent/upgrade_trust.go 内置公钥一致：
#      docker build \
#        --secret id=agent_signing_key,src=/run/secrets/agent_signing_key \
#        --build-arg VERSION="$(node -p "require('./package.json').version")" \
#        --build-arg REVISION="$(git rev-parse --short HEAD)" \
#        -t z499738316/subdeck:<version> .
#
# 多架构：agent 阶段固定 linux-amd64 Go 工具链并交叉编译 linux-arm64，因此该阶段
# 必须运行在 linux/amd64（buildx 下用 BUILDPLATFORM 固定该阶段），其余阶段按目标
# 平台。公开镜像支持 linux/amd64 与 linux/arm64；Node.js/Alpine 与 VictoriaMetrics
# 基础镜像按 digest 固定。

# ---------------------------------------------------------------------------
# 内嵌订阅转换核心
#
# 固定 Sub-Store 上游版本并在构建时校验 SHA-256。转换核心作为 Deck 容器
# 内的 127.0.0.1 子进程运行，不再有独立的 Sub-Store 容器或前端构建。
# 升级时修改 SUBSTORE_VERSION / SUBSTORE_BUNDLE_SHA256 后重新构建。
# ---------------------------------------------------------------------------
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS substore

ARG SUBSTORE_VERSION=2.44.2
ARG SUBSTORE_BUNDLE_SHA256=8edbf4b5b47fc68a711790049625df7beac5bd1c8853f52e4d39d8f42dee494a
# Sub-Store 2.44.2 仓库内 LICENSE 的 SHA-256（随版本升级同步更新）
ARG SUBSTORE_LICENSE_SHA256=08e3bf9a0da8b80a8ca22489937661f31d3f851cd37a27033645bb05bbe4da90

RUN apk add --no-cache curl \
 && curl -fsSL --retry 3 --retry-delay 2 \
      -o /sub-store.bundle.js \
      "https://github.com/sub-store-org/Sub-Store/releases/download/${SUBSTORE_VERSION}/sub-store.bundle.js" \
 && echo "${SUBSTORE_BUNDLE_SHA256}  /sub-store.bundle.js" | sha256sum -c - \
 && curl -fsSL --retry 3 --retry-delay 2 \
      -o /Sub-Store-LICENSE \
      "https://raw.githubusercontent.com/sub-store-org/Sub-Store/${SUBSTORE_VERSION}/LICENSE" \
 && echo "${SUBSTORE_LICENSE_SHA256}  /Sub-Store-LICENSE" | sha256sum -c -

# ---------------------------------------------------------------------------
# React 前端构建（仅构建阶段需要 devDependencies）
# ---------------------------------------------------------------------------
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS web

WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY scripts ./scripts
COPY web ./web
ARG VITE_BASE_PATH=/
RUN VITE_BASE_PATH="$VITE_BASE_PATH" npm run build:web

# ---------------------------------------------------------------------------
# 后端构建（tsc -> dist；运行镜像只复制构建产物与运行期资产，不含 src）
# 与 web 阶段共用固定 Node 基础镜像与 npm ci 缓存；tsc 版本由构建脚本校验 7.0.2。
# ---------------------------------------------------------------------------
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS backend

WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY tsconfig.base.json tsconfig.build.json ./
COPY server.ts ./
COPY src ./src
COPY types ./types
COPY --from=web /app/public ./public
COPY licenses ./licenses
COPY LICENSE THIRD_PARTY_NOTICES.md ./
COPY scripts/build-backend.ts \
     scripts/db-migrate.ts \
     scripts/db-backup.ts \
     scripts/db-backup-verify.ts \
     scripts/db-restore.ts \
     scripts/backup-decrypt.ts \
     scripts/migrate-2.10.2-to-3.0.ts \
     ./scripts/
RUN node --no-warnings scripts/build-backend.ts

# ---------------------------------------------------------------------------
# Go 采集器（构建期下载固定工具链并校验 SHA-256；运行镜像不含 Go）
# ---------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS agent

RUN apk add --no-cache libc6-compat tar
WORKDIR /app
COPY package.json ./
COPY scripts/build-agent.ts ./scripts/
# build-agent.ts 只从 dist 读取采集器版本（单一来源），构建 agent 阶段前先在
# backend 阶段完成 tsc；这里按 dist 路径 COPY 产物，不 COPY src 的 .ts 源码。
COPY --from=backend /app/dist/src/shared/agent-version.js ./dist/src/shared/agent-version.js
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
    node scripts/build-agent.ts

# ---------------------------------------------------------------------------
# VictoriaMetrics（固定官方版本；运行镜像只复制二进制，不安装其他内容）
#
# 固定 tag，不使用 latest；官方镜像多架构，Docker 按目标平台取对应二进制。
# 版本升级需同时更新本行、docker-vm-start.sh 的 VM_VERSION 与
# THIRD_PARTY_NOTICES.md，并由 test/dockerfile-vm-bundle.test.js 校验一致性。
# ---------------------------------------------------------------------------
FROM victoriametrics/victoria-metrics:v1.158.0@sha256:ba4d76cc1259e3cd11333778b303a9ba3e0929c7d6331888596abb056b31e4af AS vm

# ---------------------------------------------------------------------------
# 生产依赖（运行镜像只复制本阶段 node_modules；不安装 devDependencies）
# ---------------------------------------------------------------------------
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps

WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev

# ---------------------------------------------------------------------------
# Sub-Deck
# ---------------------------------------------------------------------------
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33

# 镜像元数据：版本/修订由构建参数传入（默认空，不烘焙静态版本位点）。
ARG VERSION=
ARG REVISION=
LABEL org.opencontainers.image.title="Sub-Deck" \
      org.opencontainers.image.description="Self-hosted subscription aggregation and AI gateway console" \
      org.opencontainers.image.source="https://github.com/z499738316/subdeck" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    SUBSTORE_EMBEDDED=true \
    SUBSTORE_EMBED_PORT=3100 \
    SUBSTORE_BUNDLE_PATH=/app/dist/substore/sub-store.bundle.cjs \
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
 && mkdir -p /data/substore \
 && chown node:node /data /data/substore

COPY package.json ./
# 后端构建产物：dist/server.js 为生产入口，dist/src 为编译后实现；
# dist/package.json 供 src/infra/config.js 与 MCP 常量按相对路径读取版本。
COPY --from=backend /app/dist/server.js ./dist/server.js
COPY --from=backend /app/dist/src ./dist/src
# 数据库维护 CLI：备份/恢复/初始化迁移/2.10.2→3.0 一次性迁移。
# 脚本按 ../src/platform|modules 引用实现，运行镜像只保留 dist；/app/scripts 链接保持既有命令入口。
COPY --from=backend /app/dist/scripts ./dist/scripts
RUN ln -s /app/dist/scripts /app/scripts
COPY --from=backend /app/dist/package.json ./dist/package.json
# 生产依赖：deps 阶段按 package.json + package-lock.json 执行 npm ci --omit=dev 安装；不含前端 devDependencies。
COPY --from=deps /app/node_modules ./node_modules
COPY --from=web /app/public ./dist/public
COPY --from=agent /app/public/agent ./dist/public/agent
# 内置 VictoriaMetrics：官方二进制原样复制（root:root 0755），运行时不下载。
COPY --from=vm /victoria-metrics-prod /usr/local/bin/victoria-metrics
COPY docker-entrypoint.sh /usr/local/bin/sub-deck-entrypoint
COPY docker-vm-start.sh /usr/local/bin/subdeck-vm-start
RUN chmod +x /usr/local/bin/sub-deck-entrypoint \
 && chmod 0755 /usr/local/bin/subdeck-vm-start

# 容器内转换核心与许可证（不对外暴露端口）
# .cjs：上游 bundle 是 CommonJS，避免被本项目的 "type": "module" 当作 ESM
COPY --from=substore /sub-store.bundle.js ./dist/substore/sub-store.bundle.cjs
# 许可证目录与仓库保持一致（licenses/ 整目录复制）；Sub-Store 许可在构建阶段下载。
COPY licenses/ ./licenses/
COPY THIRD_PARTY_NOTICES.md ./licenses/THIRD_PARTY_NOTICES.md
COPY LICENSE ./licenses/Sub-Deck-AGPL-3.0.txt
COPY --from=substore /Sub-Store-LICENSE ./licenses/Sub-Store-AGPL-3.0.txt

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["sub-deck-entrypoint"]
CMD ["node", "--no-warnings", "dist/server.js"]
