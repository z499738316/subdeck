/*
 * Docker 运行镜像契约（3.0-B0）：deps 阶段安装生产依赖，运行阶段只复制生产
 * node_modules；仍不含前端源码/采集器源码/Go 工具链，采集器签名与 healthcheck
 * 口径不变。
 */
import assert from 'node:assert/strict';

export const DOCKER_FROM_BASELINE = Object.freeze([
  'FROM node:26.13.0-alpine AS substore',
  'FROM node:26.13.0-alpine AS web',
  'FROM node:26.13.0-alpine AS agent',
  'FROM victoriametrics/victoria-metrics:v1.157.0 AS vm',
  'FROM node:26.13.0-alpine AS deps',
  'FROM node:26.13.0-alpine',
]);

export function dockerfileFromLines(text) {
  return text.split('\n').filter((line) => line.startsWith('FROM '));
}

function stageSlice(dockerfile, header) {
  const start = dockerfile.indexOf(`${header}\n`);
  assert.ok(start >= 0, `Dockerfile 缺少阶段：${header}`);
  const rest = dockerfile.slice(start + header.length + 1);
  const next = rest.search(/^FROM /m);
  return next < 0 ? rest : rest.slice(0, next);
}

export function assertDockerRuntimeContract(dockerfile) {
  assert.deepEqual(dockerfileFromLines(dockerfile), [...DOCKER_FROM_BASELINE]);
  const deps = stageSlice(dockerfile, 'FROM node:26.13.0-alpine AS deps');
  assert.match(
    deps,
    /^COPY package\.json package-lock\.json \.npmrc \.\/$/m,
    'deps 阶段必须复制锁文件',
  );
  assert.match(deps, /^RUN npm ci --omit=dev$/m, 'deps 阶段必须 npm ci --omit=dev');
  assert.doesNotMatch(deps, /\bnpm install\b/, 'deps 阶段不得使用 npm install');

  const runtime = dockerfile.slice(dockerfile.lastIndexOf('FROM node:26.13.0-alpine'));
  assert.match(
    runtime,
    /^COPY --from=deps \/app\/node_modules \.\/node_modules$/m,
    '运行阶段必须复制生产 node_modules',
  );
  assert.doesNotMatch(runtime, /^RUN npm (?:ci|install)\b/m, '运行阶段不得联网安装依赖');
  assert.doesNotMatch(runtime, /^COPY web /m, '运行阶段不得复制前端源码');
  assert.doesNotMatch(runtime, /^COPY agent /m, '运行阶段不得复制采集器源码');
  assert.doesNotMatch(runtime, /\/usr\/local\/go|golang:/, '运行阶段不得含 Go 工具链');
  assert.match(
    dockerfile,
    /^RUN --mount=type=secret,id=agent_signing_key,required=true \\\n[\s\S]*?node scripts\/build-agent\.mjs$/m,
    '采集器构建阶段必须保持 BuildKit secret 签名',
  );
  assert.match(
    runtime,
    /HEALTHCHECK[\s\S]*?\/deck\/api\/auth\/me/,
    'Docker healthcheck 仍验证旧入口 /deck/api/auth/me',
  );
}
