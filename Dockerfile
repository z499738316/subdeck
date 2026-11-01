# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Sub-Store 前端：构建上游源码后注入 ConfigDeck 扩展
#
# 扩展文件位于 substore-frontend/extension/，不修改任何上游源文件；
# 升级 Sub-Store 只需修改 SUBSTORE_FRONTEND_REF 后重新构建。
# ---------------------------------------------------------------------------
FROM node:22.20.0-alpine AS substore-frontend

ARG SUBSTORE_FRONTEND_REPO=https://github.com/sub-store-org/Sub-Store-Front-End.git
ARG SUBSTORE_FRONTEND_REF=6d13e7e257b52485d6835d1bbdbd1fc3f8270dd2

RUN apk add --no-cache git
RUN npm install -g pnpm@11.0.9 --no-fund --no-audit

WORKDIR /build
RUN git clone "$SUBSTORE_FRONTEND_REPO" frontend \
 && cd frontend \
 && git checkout --detach "$SUBSTORE_FRONTEND_REF"

WORKDIR /build/frontend
RUN pnpm install --frozen-lockfile
# 让前端 API 请求走同源 /api，由 ConfigDeck 嵌入代理转发到 Sub-Store 后端。
RUN printf 'VITE_API_URL = "/"\n' > .env.production.local
RUN pnpm build

COPY substore-frontend/extension /tmp/configdeck-extension
RUN node /tmp/configdeck-extension/inject.mjs /build/frontend/dist

# ---------------------------------------------------------------------------
# ConfigDeck
# ---------------------------------------------------------------------------
FROM node:22.20.0-alpine

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    SUBSTORE_FRONTEND_DIST=/app/substore-frontend \
    SUBSTORE_FRONTEND_PROXY_PORT=3101

WORKDIR /app

# su-exec 用于修复数据目录权限后以非 root 用户运行应用
RUN apk add --no-cache su-exec \
 && mkdir -p /data \
 && chown node:node /data

COPY package.json server.js ./
COPY src ./src
COPY public ./public
COPY docker-entrypoint.sh /usr/local/bin/configdeck-entrypoint
RUN chmod +x /usr/local/bin/configdeck-entrypoint

# 带 ConfigDeck 扩展的 Sub-Store 前端（仅由内置服务在 127.0.0.1 上托管）
COPY --from=substore-frontend /build/frontend/dist ./substore-frontend
COPY substore-frontend/UPSTREAM-LICENSE ./licenses/Sub-Store-Front-End-LICENSE
COPY THIRD_PARTY_NOTICES.md ./licenses/THIRD_PARTY_NOTICES.md

EXPOSE 8787 8788
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/auth/me').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["configdeck-entrypoint"]
CMD ["node", "--no-warnings", "server.js"]
