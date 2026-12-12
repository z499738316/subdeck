#!/usr/bin/env node
/**
 * 并行 e2e：构建一次，按 shard 启动独立 server + DATA_DIR + 端口 + 视觉/输出目录。
 *
 * 每个 shard 仍是 Playwright workers=1（避免同一 server/DB 上的并发竞争），
 * 但 shard 之间互不共享数据、端口和截图目录。默认 2 个 shard，可用 E2E_SHARDS=1..4 覆盖。
 * 用法：npm run e2e:sharded
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const requested = Number(process.env.E2E_SHARDS || 2);
const shards = Number.isInteger(requested) ? Math.min(4, Math.max(1, requested)) : 2;
const basePort = Number(process.env.E2E_PORT || 18787);
const password = process.env.E2E_ADMIN_PASSWORD || crypto.randomBytes(24).toString('base64url');
const runId = `${Date.now()}-${process.pid}`;
const cleanup: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanup.push(dir);
  return dir;
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise<number>((resolve) => {
    const child = spawn(cmd, args, {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, ...env },
    });
    child.on('error', (err) => {
      console.error(`[e2e] 启动失败：${err.message}`);
      resolve(1);
    });
    child.on('close', (code) => resolve(code ?? 1));
  });
}

(async () => {
  console.log(`[e2e] shards=${shards} basePort=${basePort}`);
  const build = spawnSync('npm', ['run', 'build:web'], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (build.status !== 0) {
    console.error('[e2e] build:web 失败，未启动 shard');
    process.exit(build.status || 1);
  }
  const backend = spawnSync('npm', ['run', 'build:backend'], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (backend.status !== 0) {
    console.error('[e2e] build:backend 失败，未启动 shard');
    process.exit(backend.status || 1);
  }

  const jobs = [];
  for (let i = 0; i < shards; i += 1) {
    const index = i + 1;
    const dataDir = tempDir(`subdeck-r1-e2e-shard-${index}-`);
    const visualDir = tempDir(`subdeck-e2e-visual-shard-${index}-`);
    const outputDir = path.join(root, 'test-results', `shard-${index}-${runId}`);
    fs.rmSync(outputDir, { recursive: true, force: true });
    const env = {
      E2E_PORT: String(basePort + i),
      E2E_DATA_DIR: dataDir,
      E2E_VISUAL_DIR: visualDir,
      E2E_OUTPUT_DIR: outputDir,
      E2E_ADMIN_PASSWORD: password,
      E2E_SKIP_BUILD: '1',
      E2E_SHARD_INDEX: String(index),
    };
    const args = ['playwright', 'test', '--config', 'e2e/playwright.config.ts'];
    if (shards > 1) args.push(`--shard=${index}/${shards}`);
    jobs.push(
      run('npx', args, env).then((code) => {
        console.log(`[e2e] shard ${index}/${shards} exit=${code}`);
        return code;
      }),
    );
  }

  const codes = await Promise.all(jobs);
  for (const dir of cleanup) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响测试结论 */
    }
  }
  const failed = codes.some((code) => code !== 0);
  console.log(`[e2e] ${shards} 个 shard 完成：${failed ? '有失败' : '全部通过'}`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error('[e2e] 并行运行异常:', err);
  process.exit(1);
});
