/**
 * W4-2 生成可重复与漂移拦截：可重复生成、篡改文档/OpenAPI 漂移、输出参数安全。
 * 全部使用临时目录并在 finally 清理；不写真实仓库、不联网。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compareCommitted } from '../scripts/contract/check.ts';
import type { GeneratedContractFiles } from '../scripts/contract/check.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/api-reference.ts');

function tempDir(prefix = 'subdeck-api-doc-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root: string, rel: string, content: string | Buffer): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function copyInto(root: string, rel: string): void {
  writeFile(root, rel, fs.readFileSync(path.join(ROOT, rel)));
}

function runNode(script: string, args: string[], env?: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, ['--no-warnings', script, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: env ? { ...process.env, ...env } : process.env,
  });
}

function clean(root: string): void {
  fs.rmSync(root, { recursive: true, force: true });
}

function makeCopiedRoot(): string {
  const root = tempDir('subdeck-api-doc-root-');
  copyInto(root, 'contracts/openapi.json');
  copyInto(root, 'web/src/lib/contracts/generated.ts');
  copyInto(root, 'docs/api-reference.md');
  return root;
}

test('两次生成在不同临时目录与 TZ 下逐字节一致且无路径/时间漂移', () => {
  const dirs = [tempDir(), tempDir()];
  try {
    const first = runNode(SCRIPT, ['--out', dirs[0]], { TZ: 'UTC' });
    const second = runNode(SCRIPT, ['--out', dirs[1]], { TZ: 'Asia/Shanghai' });
    assert.equal(first.status, 0, first.stderr);
    assert.equal(second.status, 0, second.stderr);
    const a = fs.readFileSync(path.join(dirs[0], 'api-reference.md'));
    const b = fs.readFileSync(path.join(dirs[1], 'api-reference.md'));
    assert.ok(a.equals(b), '不同目录/TZ 下生成结果必须逐字节一致');
    const text = a.toString('utf8');
    assert.ok(text.endsWith('\n'));
    for (const dir of dirs) assert.ok(!text.includes(dir), '生成物不得包含临时目录路径');
    assert.ok(!text.includes(ROOT), '生成物不得包含仓库绝对路径');
    assert.ok(!text.includes('"servers"'));
  } finally {
    for (const dir of dirs) clean(dir);
  }
});

test('提交文档与重新生成一致；缺失文档被 compareCommitted 标记', () => {
  const dir = tempDir();
  try {
    const generated = runNode(SCRIPT, ['--out', dir]);
    assert.equal(generated.status, 0, generated.stderr);
    const fresh = fs.readFileSync(path.join(dir, 'api-reference.md'));
    assert.ok(fresh.equals(fs.readFileSync(path.join(ROOT, 'docs/api-reference.md'))));
    const fixture = makeCopiedRoot();
    try {
      const temp: GeneratedContractFiles = {
        dir,
        openapi: fs.readFileSync(path.join(ROOT, 'contracts/openapi.json')),
        types: fs.readFileSync(path.join(ROOT, 'web/src/lib/contracts/generated.ts')),
        apiReference: fresh,
      };
      assert.deepEqual(compareCommitted(temp, fixture), []);
      const refPath = path.join(fixture, 'docs/api-reference.md');
      fs.writeFileSync(refPath, `${fs.readFileSync(refPath, 'utf8')}\n漂移\n`);
      const drifted = compareCommitted(temp, fixture);
      assert.ok(
        drifted.some((item) => item.includes('docs/api-reference.md') && item.includes('漂移')),
      );
      fs.rmSync(refPath);
      const missing = compareCommitted(temp, fixture);
      assert.ok(missing.some((item) => item.includes('docs/api-reference.md')));
    } finally {
      clean(fixture);
    }
  } finally {
    clean(dir);
  }
});

test('--check 在临时副本中检测文档与 OpenAPI 漂移且不改写文件', () => {
  const root = makeCopiedRoot();
  try {
    const cleanRun = runNode(SCRIPT, ['--root', root, '--check']);
    assert.equal(cleanRun.status, 0, cleanRun.stderr);
    const docPath = path.join(root, 'docs/api-reference.md');
    const originalDoc = fs.readFileSync(docPath);
    fs.writeFileSync(docPath, `${originalDoc.toString('utf8')}\n手工追加漂移行\n`);
    const drifted = originalDoc.toString('utf8') + '\n手工追加漂移行\n';
    const docDrift = runNode(SCRIPT, ['--root', root, '--check']);
    assert.notEqual(docDrift.status, 0, '文档被篡改后必须失败');
    assert.match(`${docDrift.stdout}${docDrift.stderr}`, /docs\/api-reference\.md/);
    assert.match(`${docDrift.stdout}${docDrift.stderr}`, /漂移/);
    assert.equal(fs.readFileSync(docPath, 'utf8'), drifted, '检查不得改写被篡改文件');
    fs.writeFileSync(docPath, originalDoc);
    const openApiPath = path.join(root, 'contracts/openapi.json');
    const api = JSON.parse(fs.readFileSync(openApiPath, 'utf8'));
    api.info.description = `${api.info.description} 漂移`;
    fs.writeFileSync(openApiPath, `${JSON.stringify(api, null, 2)}\n`);
    const apiDrift = runNode(SCRIPT, ['--root', root, '--check']);
    assert.notEqual(apiDrift.status, 0, 'OpenAPI 修改未重新生成必须失败');
    assert.match(`${apiDrift.stdout}${apiDrift.stderr}`, /漂移/);
    fs.writeFileSync(docPath, originalDoc);
  } finally {
    clean(root);
  }
});

test('--root 读取拒绝父目录符号链接', () => {
  const root = tempDir('subdeck-api-doc-symlink-');
  const real = tempDir('subdeck-api-doc-real-');
  try {
    copyInto(real, 'contracts/openapi.json');
    copyInto(root, 'docs/api-reference.md');
    fs.symlinkSync(real, path.join(root, 'contracts'));
    const result = runNode(SCRIPT, ['--root', root, '--check']);
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}${result.stderr}`, /符号链接/);
  } finally {
    clean(root);
    clean(real);
  }
});

test('--out 拒绝符号链接目录，--check 与 --out 互斥', () => {
  const root = tempDir();
  try {
    const real = path.join(root, 'real');
    fs.mkdirSync(real);
    const link = path.join(root, 'link');
    fs.symlinkSync(real, link);
    const result = runNode(SCRIPT, ['--out', link]);
    assert.notEqual(result.status, 0, '符号链接输出目录必须被拒绝');
    assert.ok(!fs.existsSync(path.join(real, 'api-reference.md')));
    const nested = runNode(SCRIPT, ['--out', path.join(link, 'sub')]);
    assert.notEqual(nested.status, 0, '符号链接父目录必须被拒绝');
    assert.ok(!fs.existsSync(path.join(real, 'sub')));
    const conflict = runNode(SCRIPT, ['--check', '--out', real]);
    assert.notEqual(conflict.status, 0);
  } finally {
    clean(root);
  }
});

test('contract:check 源码已接入 API 参考漂移比较', () => {
  const source = fs.readFileSync(path.join(ROOT, 'scripts/contract/check.ts'), 'utf8');
  const lib = fs.readFileSync(path.join(ROOT, 'scripts/lib/api-reference.ts'), 'utf8');
  assert.match(source, /API_REFERENCE_REL/);
  assert.match(lib, /docs\/api-reference\.md/);
  assert.match(source, /API 参考漂移/);
});
