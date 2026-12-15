/*
 * Docker 运行镜像契约（3.0-B0）：deps 阶段安装生产依赖，运行阶段只复制生产
 * node_modules；仍不含前端源码/采集器源码/Go 工具链，采集器签名与 healthcheck
 * 口径不变。基础镜像必须按 digest 固定（tag 可被上游重指）。
 */
import assert from 'node:assert/strict';

const FROM_RE =
  /^FROM (?:--platform=\$BUILDPLATFORM )?(?:node:\d+\.\d+\.\d+-alpine|victoriametrics\/victoria-metrics:v\d+\.\d+\.\d+)@sha256:[0-9a-f]{64}(?: AS [a-z]+)?$/;

export function dockerfileFromLines(text: string): string[] {
  return text.split('\n').filter((line) => line.startsWith('FROM '));
}

function stageHeader(dockerfile: string, stageName: string): string {
  const header = dockerfileFromLines(dockerfile).find((line) => line.endsWith(` AS ${stageName}`));
  assert.ok(header, `Dockerfile 缺少 AS ${stageName} 阶段`);
  return header;
}

function stageSlice(dockerfile: string, stageName: string): string {
  const header = stageHeader(dockerfile, stageName);
  const start = dockerfile.indexOf(`${header}\n`);
  assert.ok(start >= 0, `Dockerfile 缺少阶段：${header}`);
  const rest = dockerfile.slice(start + header.length + 1);
  const next = rest.search(/^FROM /m);
  return next < 0 ? rest : rest.slice(0, next);
}

export function assertDockerRuntimeContract(dockerfile: string) {
  const froms = dockerfileFromLines(dockerfile);
  assert.equal(froms.length, 7, '构建阶段数量：6 个基线 + 批次 0 backend 构建阶段');
  for (const line of froms) assert.match(line, FROM_RE, `基础镜像必须固定 digest：${line}`);
  // agent 阶段用 BUILDPLATFORM 固定 linux-amd64 Go 工具链，其余阶段仍按目标平台。
  assert.match(
    stageHeader(dockerfile, 'agent'),
    /^FROM --platform=\$BUILDPLATFORM /,
    'agent 阶段必须固定 BUILDPLATFORM',
  );

  const deps = stageSlice(dockerfile, 'deps');
  assert.match(
    deps,
    /^COPY package\.json package-lock\.json \.npmrc \.\/$/m,
    'deps 阶段必须复制锁文件',
  );
  assert.match(deps, /^RUN npm ci --omit=dev$/m, 'deps 阶段必须 npm ci --omit=dev');
  assert.doesNotMatch(deps, /\bnpm install\b/, 'deps 阶段不得使用 npm install');

  const runtime = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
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
    /^RUN --mount=type=secret,id=agent_signing_key,required=true \\\n[\s\S]*?node scripts\/build-agent\.ts$/m,
    '采集器构建阶段必须保持 BuildKit secret 签名',
  );
  assert.match(
    runtime,
    /HEALTHCHECK[\s\S]*?\/health/,
    'Docker healthcheck 使用 3.0 公共探活 /health',
  );
}
