import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 采集器构建阶段（Dockerfile `AS agent`）必须复制 scripts/build-agent.ts 的
 * 全部相对 import 闭包与构建输入。
 *
 * 背景：build-agent.mjs 曾新增 `import '../src/shared/agent-version.js'`（C-10），
 * 但 agent 阶段只复制了 package.json、脚本与 agent/，导致 `docker build` 在
 * `RUN node scripts/build-agent.ts` 处以 ERR_MODULE_NOT_FOUND 失败。
 * 全量 TS 批次 2 起版本只从 backend 阶段构建出的 dist 产物读取（单一来源）：
 * agent 阶段必须 `COPY --from=backend /app/dist/src/shared/agent-version.js`，
 * 不得 COPY `.ts` 源码或保留源码 JS 兜底。本测试按 import 闭包与显式输入动态校验。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 全量 TS 批次 2：采集器版本只允许来自 tsc 产物；禁止直接 import TS 源码。
const AGENT_VERSION_DIST = 'dist/src/shared/agent-version.js';
const AGENT_VERSION_DIST_SPECIFIER = '../dist/src/shared/agent-version.js';

interface CopyInstruction {
  sources: string[];
  destination: string;
  from: string | null;
}

function normalize(file: string) {
  return file.split(path.sep).join('/');
}

function importClosure(entry: string) {
  const seen = new Set<string>();
  const visit = (relative: string) => {
    const absolute = path.resolve(root, relative);
    if (seen.has(absolute)) return;
    seen.add(absolute);
    const source = fs.readFileSync(absolute, 'utf8');
    for (const match of source.matchAll(/from\s+'([^']+)'/g)) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) continue;
      visit(normalize(path.relative(root, path.resolve(path.dirname(absolute), specifier))));
    }
  };
  visit(entry);
  return [...seen].map((file) => normalize(path.relative(root, file))).sort();
}

function agentStage(dockerfile: string) {
  const start = dockerfile.search(/^FROM\s+[^\n]+\s+AS\s+agent\s*$/im);
  assert.ok(start >= 0, 'Dockerfile 缺少 `FROM ... AS agent` 构建阶段');
  const rest = dockerfile.slice(start);
  const next = rest.slice(1).search(/^FROM\s/m);
  return next >= 0 ? rest.slice(0, next + 1) : rest;
}

function copyInstructions(stage: string) {
  return stage
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^COPY\s/.test(line))
    .map((line) => {
      const tokens = line.split(/\s+/).slice(1);
      const fromToken = tokens.find((token) => token.startsWith('--from='));
      const operands = tokens.filter((token) => !token.startsWith('--'));
      const destination = operands.at(-1);
      assert.ok(destination, 'COPY 指令必须包含目标路径');
      return {
        sources: operands.slice(0, -1),
        destination,
        from: fromToken ? fromToken.slice('--from='.length) : null,
      };
    });
}

function strip(value: string) {
  const normalized = value.replace(/^\.\//, '').replace(/\/+$/, '');
  return normalized === '.' ? '' : normalized;
}

// Docker 构建阶段的源码根映射到仓库相对路径：/app/<rel> → <rel>。
function normalizeSource(rawSource: string) {
  const source = strip(rawSource);
  return source.startsWith('/app/') ? source.slice('/app/'.length) : source;
}

function coveredByAgentStage(
  file: string,
  copies: CopyInstruction[],
  { from }: { from?: string } = {},
) {
  const directory = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file);
  return copies.some(({ sources, destination, from: copyFrom }) => {
    if (from !== undefined && copyFrom !== from) return false;
    const dest = strip(destination);
    return sources.some((rawSource) => {
      const source = normalizeSource(rawSource);
      const isAncestor = file === source || file.startsWith(`${source}/`);
      if (!isAncestor) return false;
      // 目录（或同路径文件）原样复制到镜像同路径
      if (dest === source) return true;
      // 单文件复制进其所在目录或构建上下文根
      return source === file && (dest === directory || dest === '');
    });
  });
}

test('Dockerfile agent 阶段包含 build-agent.mjs 的 import 闭包与构建输入', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const stage = agentStage(dockerfile);
  const copies = copyInstructions(stage);

  const required = [
    'scripts/build-agent.ts',
    // build-agent.mjs 读取版本号与 Go 源码；go.mod 为 `go mod verify` 的输入
    'package.json',
    'agent/go.mod',
    'agent/install.sh',
    AGENT_VERSION_DIST,
    ...importClosure('scripts/build-agent.ts'),
  ];

  for (const file of required) {
    assert.ok(coveredByAgentStage(file, copies), `agent 阶段缺少构建输入：${file}`);
  }
  assert.ok(
    coveredByAgentStage(AGENT_VERSION_DIST, copies, { from: 'backend' }),
    `agent 阶段必须从 backend 阶段 COPY ${AGENT_VERSION_DIST}（不得读源码或本地兜底）`,
  );
  assert.ok(
    !copies.some(({ sources }) => sources.some((source) => source.includes('agent-version.ts'))),
    'agent 阶段不得 COPY .ts 源码',
  );
  assert.ok(
    !copies.some(({ sources }) =>
      sources.some((source) => normalizeSource(source).startsWith('src/')),
    ),
    'agent 阶段不得 COPY src/ 源码目录',
  );
});

test('build-agent.mjs 相对 import 在仓库内存在', () => {
  for (const file of importClosure('scripts/build-agent.ts')) {
    assert.ok(fs.existsSync(path.join(root, file)), `import 目标不存在：${file}`);
  }
});

test('build-agent.mjs 只从 dist 读取采集器版本（不直接 import .ts / 源码 JS）', () => {
  const source = fs.readFileSync(path.join(root, 'scripts/build-agent.ts'), 'utf8');
  assert.ok(
    source.includes(AGENT_VERSION_DIST_SPECIFIER),
    `build-agent.mjs 必须从 ${AGENT_VERSION_DIST_SPECIFIER} 读取版本`,
  );
  assert.doesNotMatch(
    source,
    /\.\.\/src\/shared\/agent-version/,
    'build-agent.mjs 不得直接 import 源码路径（.ts 或 .js 兜底）',
  );
  assert.match(source, /npm run build:backend/, '缺少 dist 时必须提示先运行 npm run build:backend');
  assert.doesNotMatch(source, /pkg\.version|packageVersion/, '不得回落到 package.json 版本');
});
