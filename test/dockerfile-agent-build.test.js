import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 采集器构建阶段（Dockerfile `AS agent`）必须复制 scripts/build-agent.mjs 的
 * 全部相对 import 闭包与构建输入。
 *
 * 背景：build-agent.mjs 曾新增 `import '../src/shared/agent-version.js'`（C-10），
 * 但 agent 阶段只复制了 package.json、脚本与 agent/，导致 `docker build` 在
 * `RUN node scripts/build-agent.mjs` 处以 ERR_MODULE_NOT_FOUND 失败。
 * 本测试按 import 闭包动态校验，后续新增依赖时会在单测阶段直接暴露。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function normalize(file) {
  return file.split(path.sep).join('/');
}

function importClosure(entry) {
  const seen = new Set();
  const visit = (relative) => {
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

function agentStage(dockerfile) {
  const start = dockerfile.search(/^FROM\s+[^\n]+\s+AS\s+agent\s*$/im);
  assert.ok(start >= 0, 'Dockerfile 缺少 `FROM ... AS agent` 构建阶段');
  const rest = dockerfile.slice(start);
  const next = rest.slice(1).search(/^FROM\s/m);
  return next >= 0 ? rest.slice(0, next + 1) : rest;
}

function copyInstructions(stage) {
  return stage
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^COPY\s/.test(line))
    .map((line) => {
      const tokens = line
        .split(/\s+/)
        .slice(1)
        .filter((token) => !token.startsWith('--'));
      const destination = tokens.at(-1);
      return { sources: tokens.slice(0, -1), destination };
    });
}

function strip(value) {
  const normalized = value.replace(/^\.\//, '').replace(/\/+$/, '');
  return normalized === '.' ? '' : normalized;
}

function coveredByAgentStage(file, copies) {
  const directory = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file);
  return copies.some(({ sources, destination }) => {
    const dest = strip(destination);
    return sources.some((rawSource) => {
      const source = strip(rawSource);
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
    'scripts/build-agent.mjs',
    // build-agent.mjs 读取版本号与 Go 源码；go.mod 为 `go mod verify` 的输入
    'package.json',
    'agent/go.mod',
    'agent/install.sh',
    ...importClosure('scripts/build-agent.mjs'),
  ];

  for (const file of required) {
    assert.ok(coveredByAgentStage(file, copies), `agent 阶段缺少构建输入：${file}`);
  }
});

test('build-agent.mjs 相对 import 在仓库内存在', () => {
  for (const file of importClosure('scripts/build-agent.mjs')) {
    assert.ok(fs.existsSync(path.join(root, file)), `import 目标不存在：${file}`);
  }
});
