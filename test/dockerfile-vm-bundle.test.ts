import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * T1：镜像内置 VictoriaMetrics 的静态契约。
 * 覆盖固定版本/来源、只复制二进制、运行阶段默认值、loopback 约束、
 * 入口/监督脚本接线、许可证/第三方声明与 Compose 透传范围。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const dockerfile = read('Dockerfile');

function stageOf(text: string, name: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((line) =>
    new RegExp(`^FROM\\s+.*\\s+AS\\s+${name}\\s*$`).test(line),
  );
  assert.ok(start >= 0, `Dockerfile 缺少 AS ${name} 阶段`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('FROM '));
  return [lines[start], ...(end >= 0 ? rest.slice(0, end) : rest)].join('\n');
}

function runtimeStage(text: string): string {
  const index = text.lastIndexOf('\nFROM ');
  assert.ok(index >= 0, 'Dockerfile 缺少运行阶段');
  return text.slice(index + 1);
}

function envValue(text: string, key: string): string | undefined {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith('ENV '));
  assert.ok(start >= 0, 'Dockerfile 缺少 ENV');
  const parts = [];
  for (let i = start; i < lines.length; i += 1) {
    parts.push(lines[i].replace(/^ENV\s+/, ''));
    if (!lines[i].endsWith('\\')) break;
  }
  const block = parts.join('\n').replace(/\\\n/g, '\n');
  const match = new RegExp(`(?:^|\\s)${key}=(\\S+)`).exec(block);
  return match ? match[1] : undefined;
}

function exposedPorts(text: string) {
  return [...text.matchAll(/^EXPOSE\s+(.+)$/gm)].map((match) => match[1].trim());
}

test('VM 构建阶段固定官方 v1.157.0，按目标平台解析且只复制二进制', () => {
  const vmStage = stageOf(dockerfile, 'vm');
  assert.match(
    vmStage,
    /^FROM victoriametrics\/victoria-metrics:v1\.157\.0@sha256:[0-9a-f]{64} AS vm$/m,
  );
  assert.doesNotMatch(dockerfile, /victoria-metrics:latest/, '禁止 latest');
  assert.doesNotMatch(
    dockerfile,
    /victoriametrics\/[^:\s]+:(?!v1\.157\.0)/,
    'VM 阶段只能用固定版本',
  );
  assert.doesNotMatch(vmStage, /--platform=\$BUILDPLATFORM/, '不得固定构建平台');
  assert.doesNotMatch(vmStage, /^RUN\s/m, 'VM 阶段不得安装/修改内容');
  assert.match(
    dockerfile,
    /^COPY --from=vm \/victoria-metrics-prod \/usr\/local\/bin\/victoria-metrics$/m,
    '只复制官方二进制到固定路径',
  );
  assert.match(dockerfile, /^ARG AGENT_TEST_BUILD=$/m, '测试构建开关默认关闭');
  assert.match(dockerfile, /^ARG AGENT_TEST_PUBLIC_KEY_B64=$/m, '测试公钥默认空');
});

test('运行阶段默认值、loopback 约束与不暴露 8428', () => {
  assert.equal(envValue(dockerfile, 'VM_ENABLED'), '1');
  assert.equal(envValue(dockerfile, 'VM_RETENTION_PERIOD'), '90d');
  assert.equal(envValue(dockerfile, 'VM_MEMORY_LIMIT'), '256MB');
  assert.equal(envValue(dockerfile, 'VM_LATENCY_OFFSET'), '10s');
  assert.equal(envValue(dockerfile, 'VM_URL'), 'http://127.0.0.1:8428');
  assert.equal(envValue(dockerfile, 'VM_QUEUE_MAX'), '2000');
  assert.equal(envValue(dockerfile, 'VM_STORAGE_PATH'), undefined, '不得烘焙展开后的存储路径');
  assert.equal(
    envValue(dockerfile, 'VM_LISTEN_ADDR'),
    undefined,
    '监听地址由启动脚本固定 loopback',
  );
  assert.deepEqual(exposedPorts(dockerfile), ['8787']);
  assert.doesNotMatch(dockerfile, /^EXPOSE\s+.*8428/m);
  const runtime = runtimeStage(dockerfile);
  assert.doesNotMatch(runtime, /\b(curl|wget)\b/, '运行阶段不得下载 VM');
  assert.doesNotMatch(runtime, /victoriametrics\/victoria-metrics/, '运行阶段不得引用镜像地址');
});

test('入口与监督脚本接线：两个分支都进入 subdeck-vm-start', () => {
  assert.match(dockerfile, /^COPY docker-vm-start\.sh \/usr\/local\/bin\/subdeck-vm-start$/m);
  assert.match(dockerfile, /chmod 0755 \/usr\/local\/bin\/subdeck-vm-start/);
  const entrypoint = read('docker-entrypoint.sh');
  assert.match(entrypoint, /exec su-exec node \/usr\/local\/bin\/subdeck-vm-start "\$@"/);
  assert.match(entrypoint, /^exec \/usr\/local\/bin\/subdeck-vm-start "\$@"$/m);
  assert.match(entrypoint, /chown -R node:node/, '保留 root 修正 /data 的既有逻辑');
});

test('监督脚本：固定二进制/版本、兼容 POSIX sh、无调试与注入面', () => {
  const script = read('docker-vm-start.sh');
  assert.match(script, /^#!\/bin\/sh\n/);
  assert.match(script, /^VM_BIN=\/usr\/local\/bin\/victoria-metrics$/m);
  assert.match(script, /^VM_VERSION=v1\.157\.0$/m);
  assert.match(script, /\[ "\$\{VM_ENABLED\+x\}" = "x" \]/, '区分未设置与显式空值');
  assert.match(script, /0\) exec "\$@" ;;/, 'VM_ENABLED=0 在任何 mkdir/日志前直接 exec');
  assert.match(script, /VM_ENABLED 值非法，按默认启用/);
  assert.match(script, /trim_ascii_ws/, 'VM_ENABLED 与延迟参数共用 ASCII trim');
  assert.doesNotMatch(script, /set -x|\beval\b|sh -c/, '禁止调试/拼接执行');
  assert.match(script, /-storageDataPath="\$storage"/);
  assert.match(script, /-httpListenAddr="\$\{vm_host\}:\$\{vm_port\}"/);
  assert.match(script, /-retentionPeriod="\$\{VM_RETENTION_PERIOD:-90d\}"/);
  assert.match(script, /-memory\.allowedBytes="\$\{VM_MEMORY_LIMIT:-256MB\}"/);
  assert.match(script, /-search\.latencyOffset="\$latency"/);
  assert.match(script, /resolve_latency/);
  assert.match(script, /VM_LATENCY_OFFSET 延迟参数非法/);
  const syntax = spawnSync('sh', ['-n', path.join(root, 'docker-vm-start.sh')], {
    encoding: 'utf8',
  });
  assert.equal(syntax.status, 0, syntax.stderr);
});

test('运行阶段 OCI 标签与版本构建参数（不烘焙静态版本）', () => {
  const runtime = runtimeStage(dockerfile);
  assert.match(runtime, /^ARG VERSION=\s*$/m, 'VERSION 构建参数默认空');
  assert.match(runtime, /^ARG REVISION=\s*$/m, 'REVISION 构建参数默认空');
  for (const label of [
    'org.opencontainers.image.title="Sub-Deck"',
    'org.opencontainers.image.description=',
    'org.opencontainers.image.source="https://github.com/z499738316/subdeck"',
    'org.opencontainers.image.licenses="AGPL-3.0-only"',
    'org.opencontainers.image.version="${VERSION}"',
    'org.opencontainers.image.revision="${REVISION}"',
  ]) {
    assert.ok(runtime.includes(label), `运行阶段缺少 OCI 标签：${label}`);
  }
  assert.doesNotMatch(runtime, /org\.opencontainers\.image\.version="[0-9]/, '版本不得写死');
});

test('许可证、第三方声明与文档记录内置 VM 与备份口径', () => {
  const license = read('licenses/Apache-2.0.txt');
  assert.match(license, /Apache License/);
  assert.match(license, /Version 2\.0, January 2004/);
  assert.match(dockerfile, /^COPY licenses\/ \.\/licenses\/$/m, '整目录复制仓库许可证');
  assert.match(dockerfile, /^COPY THIRD_PARTY_NOTICES\.md \.\/licenses\/THIRD_PARTY_NOTICES\.md$/m);
  assert.match(dockerfile, /^COPY LICENSE \.\/licenses\/Sub-Deck-AGPL-3\.0\.txt$/m);
  const notices = read('THIRD_PARTY_NOTICES.md');
  for (const pattern of [
    /VictoriaMetrics/,
    /v1\.157\.0/,
    /Apache-2\.0/,
    /victoriametrics\/victoria-metrics:v1\.157\.0/,
    /未修改/,
    /127\.0\.0\.1:8428/,
    /\/data\/victoriametrics/,
  ]) {
    assert.match(notices, pattern);
  }
  const usage = read('docs/usage.md');
  for (const key of [
    'VM_ENABLED',
    'VM_RETENTION_PERIOD',
    'VM_MEMORY_LIMIT',
    'VM_STORAGE_PATH',
    'VM_LISTEN_ADDR',
    'victoriametrics',
    '冷备份',
  ]) {
    assert.match(usage, new RegExp(key));
  }
  const architecture = read('docs/architecture.md');
  assert.match(architecture, /subdeck-vm-start/);
  assert.match(architecture, /127\.0\.0\.1:8428/);
  assert.match(architecture, /DATA_DIR\/victoriametrics/);
  assert.match(read('README.md'), /VM_ENABLED=0/);
});

test('Compose/.env.example 透传六个 VM 变量，不加端口或 host 网络', () => {
  const compose = read('docker-compose.yml');
  assert.match(compose, /VM_ENABLED: \$\{VM_ENABLED:-1\}/);
  assert.match(compose, /VM_RETENTION_PERIOD: \$\{VM_RETENTION_PERIOD:-90d\}/);
  assert.match(compose, /VM_MEMORY_LIMIT: \$\{VM_MEMORY_LIMIT:-256MB\}/);
  assert.match(compose, /VM_LATENCY_OFFSET: \$\{VM_LATENCY_OFFSET:-10s\}/);
  // 单横线：仅未设置时取默认；显式空值（VM_URL=）会传入容器并禁用集成。
  assert.match(compose, /VM_URL: \$\{VM_URL-http:\/\/127\.0\.0\.1:8428\}/);
  assert.doesNotMatch(compose, /VM_URL: \$\{VM_URL:-/, '不得用 :- 把显式空值替换为默认地址');
  assert.match(compose, /VM_QUEUE_MAX: \$\{VM_QUEUE_MAX:-2000\}/);
  assert.doesNotMatch(compose, /^\s*-\s*["']?[^"'\n]*8428[^"'\n]*["']?\s*$/m, '不得映射 8428 端口');
  assert.doesNotMatch(compose, /^\s*expose:/m);
  assert.doesNotMatch(compose, /network_mode:\s*host/);
  const envExample = read('.env.example');
  assert.match(envExample, /VM_ENABLED=1/);
  assert.match(envExample, /VM_RETENTION_PERIOD=90d/);
  assert.match(envExample, /VM_MEMORY_LIMIT=256MB/);
  assert.match(envExample, /VM_LATENCY_OFFSET=10s/);
  assert.match(envExample, /VM_URL=http:\/\/127\.0\.0\.1:8428/);
  assert.match(envExample, /非 loopback 地址会被拒绝并禁用集成/);
  assert.match(envExample, /VM_QUEUE_MAX=2000/);
  assert.match(envExample, /VM_ENABLED=0/);
});
