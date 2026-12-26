/*
 * contract:check 的 AI 暴露检查端到端（AC-07-1 / 安全 prep T2-04，返工轮主张更正③）：
 * - 违规路径：临时副本删掉一条 x-ai → 退出码 1，输出逐字违规消息（gate:dev 在此步终止）；
 * - 规则加载失败路径：规则模块不可加载 → 经 fail() 输出明确错误，退出码仍为 1（不静默放行）。
 * 两种都以源码直接运行 scripts/contract/check.ts；临时目录用后清理，不写仓库。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join('scripts', 'contract', 'check.ts');
const COPIED = [
  'contracts/openapi.json',
  'web/src/lib/contracts/generated.ts',
  'docs/api-reference.md',
];

type Cleanup = { after(fn: () => unknown): unknown };

type RunResult = { status: number | null; stdout: string; stderr: string };

function run(args: string[]): RunResult {
  const result = spawnSync(process.execPath, ['--no-warnings', ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function tempDir(t: Cleanup, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** check.ts --root 只读取提交物的三份文件：复制到临时副本再篡改，不碰仓库。 */
function copyCommittedRoot(t: Cleanup): string {
  const dir = tempDir(t, 'subdeck-ai-gate-');
  for (const rel of COPIED) {
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, rel), target);
  }
  return dir;
}

test('contract:check：操作缺少 x-ai 时退出码 1，输出逐字违规消息', (t) => {
  const dir = copyCommittedRoot(t);
  const docPath = path.join(dir, 'contracts', 'openapi.json');
  const doc = JSON.parse(fs.readFileSync(docPath, 'utf8')) as {
    paths: Record<string, Record<string, Record<string, unknown>>>;
  };
  // 首批能力声明落地后 /api/v1/resources 已是能力对象；改用保持不暴露的访问日志列表。
  assert.equal(doc.paths['/api/v1/logs/access'].get['x-ai'], false, '该操作原本声明为不暴露');
  delete doc.paths['/api/v1/logs/access'].get['x-ai'];
  fs.writeFileSync(docPath, `${JSON.stringify(doc, null, 2)}\n`);
  const result = run([SCRIPT, '--root', dir]);
  assert.equal(result.status, 1, '未声明必须使契约检查失败');
  const output = `${result.stdout}${result.stderr}`;
  assert.match(
    output,
    /GET \/api\/v1\/logs\/access：缺少 AI 暴露声明，须设置 config\.ai（声明或 false）/,
  );
  assert.match(output, /\[contract:check\] 发现 \d+ 个契约问题/);
});

test('contract:check：规则模块加载失败时经 fail() 输出明确错误并保持退出码 1', (t) => {
  const dir = tempDir(t, 'subdeck-ai-gate-hook-');
  // 只在本子进程注册 load 钩子，让规则模块不可加载（其余模块照常）。
  const hook = path.join(dir, 'block-rules.mjs');
  fs.writeFileSync(
    hook,
    [
      "import { registerHooks } from 'node:module';",
      'registerHooks({',
      '  load(url, context, nextLoad) {',
      "    if (/\\/ai-workbench\\/rules\\.(ts|js)$/.test(url)) throw new Error('blocked by test');",
      '    return nextLoad(url, context);',
      '  },',
      '});',
      '',
    ].join('\n'),
  );
  const result = run(['--import', hook, SCRIPT]);
  assert.equal(result.status, 1, '规则不可用时必须失败关闭');
  assert.match(result.stderr, /\[contract:check\] 执行失败：AI 暴露规则模块加载失败：/);
  assert.match(result.stderr, /blocked by test/);
  assert.doesNotMatch(result.stdout, /\[contract:check\] 通过/);
});
