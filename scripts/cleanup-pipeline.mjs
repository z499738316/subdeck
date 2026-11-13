#!/usr/bin/env node
/**
 * 清理已完成流水线任务产物（默认 dry-run）。
 * 只处理 <root>/.claude/pipeline/<14位时间戳>-* 的直接子目录；
 * 仅当存在 05-deploy.md、无 running.json、超过保留天数且不在 --keep 时才是候选。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const HELP = `用法：node scripts/cleanup-pipeline.mjs [选项]

默认 dry-run，只列出候选，不删除任何文件。

选项：
  --root <dir>      仓库根目录（默认当前目录）
  --days <n>        只清理完成超过 n 天的任务（默认 30）
  --keep <ids>      逗号分隔的任务目录名，永不清理；可重复
  --execute         实际删除；必须同时给 --yes
  --yes             确认已获得用户同意清理
  --json            以 JSON 输出候选/结果
  --help            显示本帮助

完成判定：任务目录内存在非空 05-deploy.md；若存在 state.json，还要求 stages.deploy.status 为 done/skipped。
安全限制：不跟随符号链接；不删除 pipeline 目录之外的内容；不确定即跳过。`;

function fail(message) {
  console.error(`cleanup-pipeline: ${message}`);
  process.exit(1);
}

let parsed;
try {
  parsed = parseArgs({
    options: {
      root: { type: 'string' },
      days: { type: 'string' },
      keep: { type: 'string', multiple: true },
      execute: { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
} catch (error) {
  fail(error.message);
}

const { values } = parsed;
if (values.help) {
  console.log(HELP);
  process.exit(0);
}

const root = path.resolve(values.root || process.cwd());
const days = Number(values.days ?? '30');
if (!Number.isFinite(days) || days < 0) fail('--days 必须是 >=0 的数字');
if (values.execute && !values.yes) fail('实际删除必须同时提供 --execute 与 --yes（已获用户确认）');

const pipelineDir = path.join(root, '.claude', 'pipeline');
if (!fs.existsSync(pipelineDir) || !fs.statSync(pipelineDir).isDirectory()) {
  fail(`pipeline 目录不存在：${pipelineDir}`);
}

const keep = new Set(
  (values.keep || [])
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean),
);
const now = Date.now();
const maxAgeMs = days * 24 * 60 * 60 * 1000;
const entries = fs.readdirSync(pipelineDir, { withFileTypes: true });
const candidates = [];
const skipped = [];

for (const entry of entries) {
  const name = entry.name;
  if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
  if (!/^\d{14}-/.test(name)) {
    skipped.push({ name, reason: '非任务目录命名' });
    continue;
  }
  if (keep.has(name)) {
    skipped.push({ name, reason: '在 --keep 列表' });
    continue;
  }
  const taskDir = path.join(pipelineDir, name);
  if (!taskDir.startsWith(pipelineDir + path.sep)) {
    skipped.push({ name, reason: '路径越界' });
    continue;
  }
  const marker = path.join(taskDir, '05-deploy.md');
  if (!fs.existsSync(marker)) {
    skipped.push({ name, reason: '未完成（缺 05-deploy.md）' });
    continue;
  }
  const stateFile = path.join(taskDir, 'state.json');
  if (fs.existsSync(stateFile)) {
    let deployStatus;
    try {
      deployStatus = JSON.parse(fs.readFileSync(stateFile, 'utf8'))?.stages?.deploy?.status;
    } catch {
      skipped.push({ name, reason: 'state.json 无法解析' });
      continue;
    }
    if (deployStatus && !['done', 'skipped'].includes(deployStatus)) {
      skipped.push({ name, reason: `state.json deploy 未完成（${deployStatus}）` });
      continue;
    }
  }
  if (fs.existsSync(path.join(taskDir, 'running.json'))) {
    skipped.push({ name, reason: '存在 running.json' });
    continue;
  }
  let stat;
  try {
    stat = fs.statSync(marker);
  } catch {
    skipped.push({ name, reason: '无法读取 05-deploy.md' });
    continue;
  }
  if (stat.size === 0) {
    skipped.push({ name, reason: '05-deploy.md 为空' });
    continue;
  }
  const ageMs = now - stat.mtimeMs;
  if (ageMs < maxAgeMs) {
    skipped.push({ name, reason: `完成未满 ${days} 天` });
    continue;
  }
  candidates.push({
    name,
    path: taskDir,
    completedAt: stat.mtime.toISOString(),
    ageDays: Math.floor(ageMs / 86400000),
  });
}

const deleted = [];
if (values.execute) {
  for (const candidate of candidates) {
    if (!candidate.path.startsWith(pipelineDir + path.sep))
      fail(`拒绝删除越界路径：${candidate.path}`);
    fs.rmSync(candidate.path, { recursive: true, force: false });
    deleted.push(candidate.name);
  }
}

if (values.json) {
  console.log(
    JSON.stringify({ dryRun: !values.execute, days, candidates, deleted, skipped }, null, 2),
  );
} else {
  console.log(
    `cleanup-pipeline — ${values.execute ? 'EXECUTE' : 'DRY-RUN'}，保留 ${days} 天，根目录 ${root}`,
  );
  console.log(`候选 ${candidates.length} 个：`);
  for (const item of candidates) {
    console.log(`  - ${item.name} (完成于 ${item.completedAt}，约 ${item.ageDays} 天前)`);
  }
  if (values.execute) {
    console.log(`已删除 ${deleted.length} 个：`);
    for (const name of deleted) console.log(`  - ${name}`);
  } else {
    console.log('未删除任何文件；确认后加 --execute --yes。');
  }
  console.log(`跳过 ${skipped.length} 个任务（未完成/保留/未到期）。`);
}
