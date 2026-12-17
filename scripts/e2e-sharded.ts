#!/usr/bin/env node
/**
 * 并行 e2e：构建一次，按 shard 启动独立 server + DATA_DIR + 端口 + 视觉/输出目录。
 *
 * 每个 shard 仍是 Playwright workers=1（避免同一 server/DB 上的并发竞争），
 * 但 shard 之间互不共享数据、端口和截图目录。默认 2 个 shard，可用 E2E_SHARDS=1..4 覆盖。
 * 临时目录（DATA_DIR/视觉目录）带所有权标记并在成功/失败/信号退出时清理；
 * test-results/shard-* 运行产物按 E2E_KEEP_RUNS（默认 5，1–50）保留最近 N 份。
 * 用法：npm run e2e:sharded
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  pruneE2eArtifacts,
  resolveKeepRuns,
  summarizePrune,
  writeRunMarker,
} from './lib/e2e-artifacts.ts';
import { createOwnedTempDir, removeOwnedTempDir } from './lib/secure-tmp.ts';

const root = path.resolve(import.meta.dirname, '..');
const requested = Number(process.env.E2E_SHARDS || 2);
const shards = Number.isInteger(requested) ? Math.min(4, Math.max(1, requested)) : 2;
const basePort = Number(process.env.E2E_PORT || 18787);
const password = process.env.E2E_ADMIN_PASSWORD || crypto.randomBytes(24).toString('base64url');
const runId = `${Date.now()}-${process.pid}`;
const ownedDirs: Array<{ dir: string; prefix: string }> = [];
const children = new Set<ReturnType<typeof spawn>>();
let terminating = false;

function makeOwnedDir(prefix: string): string {
  const dir = createOwnedTempDir(prefix);
  ownedDirs.push({ dir, prefix });
  return dir;
}

function cleanupOwnedDirs(): void {
  while (ownedDirs.length) {
    const item = ownedDirs.pop();
    if (!item) continue;
    removeOwnedTempDir(item.dir, { prefix: item.prefix });
  }
}

function killChildren(signal: NodeJS.Signals): void {
  for (const child of children) {
    try {
      if (child.pid) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        /* 子进程可能已退出 */
      }
    }
  }
}

function installSignals(): () => void {
  const handlers: Array<[NodeJS.Signals, () => void]> = [];
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = () => {
      if (terminating) return;
      terminating = true;
      killChildren(signal);
      cleanupOwnedDirs();
      const force = setTimeout(() => {
        killChildren('SIGKILL');
        process.exit(signal === 'SIGINT' ? 130 : 143);
      }, 1500);
      force.unref();
      Promise.allSettled([...children].map(waitChildClose)).then(() => {
        clearTimeout(force);
        process.exit(signal === 'SIGINT' ? 130 : 143);
      });
    };
    handlers.push([signal, handler]);
    process.once(signal, handler);
  }
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  };
}

function waitChildClose(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once('close', () => resolve()));
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise<number>((resolve) => {
    const child = spawn(cmd, args, {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, ...env },
      detached: true,
    });
    children.add(child);
    child.on('error', (err) => {
      children.delete(child);
      console.error(`[e2e] 启动失败：${err.message}`);
      resolve(1);
    });
    child.on('close', (code) => {
      children.delete(child);
      resolve(code ?? 1);
    });
  });
}

function writeMarkers(outputs: Array<{ index: number; dir: string }>): void {
  const createdAt = new Date().toISOString();
  for (const item of outputs) {
    if (!fs.existsSync(item.dir)) continue;
    try {
      writeRunMarker(item.dir, {
        version: 1,
        runId,
        kind: 'e2e-sharded',
        createdAt,
        shard: item.index,
        active: false,
        pid: process.pid,
      });
    } catch (err) {
      const code = err instanceof Error ? err.name : 'Error';
      console.warn(`[e2e] 写入产物 marker 失败：shard ${item.index}（${code}）`);
    }
  }
}

function pruneOutputs(outputs: Array<{ index: number; dir: string }>): void {
  const config = resolveKeepRuns(process.env);
  if (config.warning) console.warn(config.warning);
  const result = pruneE2eArtifacts({
    root: path.join(root, 'test-results'),
    keep: config.keep,
    currentRunIds: [runId],
    keepDirs: outputs.map((item) => item.dir),
  });
  console.log(summarizePrune(result));
}

function buildAssets(): number | null {
  const build = spawnSync('npm', ['run', 'build:web'], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (build.status !== 0) {
    console.error('[e2e] build:web 失败，未启动 shard');
    return build.status || 1;
  }
  const backend = spawnSync('npm', ['run', 'build:backend'], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (backend.status !== 0) {
    console.error('[e2e] build:backend 失败，未启动 shard');
    return backend.status || 1;
  }
  return null;
}

function startShard(
  index: number,
  outputs: Array<{ index: number; dir: string }>,
): Promise<number> {
  const dataDir = makeOwnedDir(`subdeck-r1-e2e-shard-${runId}-${index}-`);
  const visualDir = makeOwnedDir(`subdeck-e2e-visual-shard-${runId}-${index}-`);
  const outputDir = path.join(root, 'test-results', `shard-${index}-${runId}`);
  fs.rmSync(outputDir, { recursive: true, force: true });
  outputs.push({ index, dir: outputDir });
  const env = {
    E2E_PORT: String(basePort + index - 1),
    E2E_DATA_DIR: dataDir,
    E2E_VISUAL_DIR: visualDir,
    E2E_OUTPUT_DIR: outputDir,
    E2E_ADMIN_PASSWORD: password,
    E2E_SKIP_BUILD: '1',
    E2E_SHARD_INDEX: String(index),
  };
  const args = ['playwright', 'test', '--config', 'e2e/playwright.config.ts'];
  if (shards > 1) args.push(`--shard=${index}/${shards}`);
  return run('npx', args, env).then((code) => {
    console.log(`[e2e] shard ${index}/${shards} exit=${code}`);
    return code;
  });
}

async function main(): Promise<number> {
  console.log(`[e2e] shards=${shards} basePort=${basePort}`);
  const buildFailure = buildAssets();
  if (buildFailure !== null) return buildFailure;
  const outputs: Array<{ index: number; dir: string }> = [];
  const jobs = [];
  for (let i = 0; i < shards; i += 1) jobs.push(startShard(i + 1, outputs));
  const codes = await Promise.all(jobs);
  writeMarkers(outputs);
  pruneOutputs(outputs);
  const failed = codes.some((code) => code !== 0);
  console.log(`[e2e] ${shards} 个 shard 完成：${failed ? '有失败' : '全部通过'}`);
  return failed ? 1 : 0;
}

const uninstallSignals = installSignals();
try {
  process.exitCode = await main();
} catch (err) {
  console.error('[e2e] 并行运行异常:', err);
  killChildren('SIGKILL');
  process.exitCode = 1;
} finally {
  cleanupOwnedDirs();
  uninstallSignals();
}
