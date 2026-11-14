import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { extractSpecifiers, findImportCycles } from '../scripts/lib/import-cycles.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = path.join(repoRoot, 'scripts/check-import-cycles.mjs');

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-cycles-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

function cyclesOf(files, roots = ['src', 'web/src']) {
  const dir = fixture(files);
  try {
    return findImportCycles(dir, roots);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('仓库全图 0 个导入环', () => {
  const result = findImportCycles(repoRoot);
  assert.ok(result.fileCount > 100);
  assert.deepEqual(result.cycles, []);
});

test('无环图通过', () => {
  const result = cyclesOf({
    'src/a.js': "import { b } from './b.js';\n",
    'src/b.js': 'export const b = 1;\n',
  });
  assert.equal(result.fileCount, 2);
  assert.deepEqual(result.cycles, []);
});

test('两文件互相 import 报环并给出链路', () => {
  const { cycles } = cyclesOf({
    'src/a.js': "import { b } from './b.js';\nexport const a = 1;\n",
    'src/b.js': "import {\n  a,\n} from './a.js';\nexport const b = a;\n",
  });
  assert.equal(cycles.length, 1);
  assert.deepEqual(cycles[0].files, ['src/a.js', 'src/b.js']);
  assert.deepEqual(cycles[0].chain, ['src/a.js', 'src/b.js', 'src/a.js']);
});

test('export from、副作用 import、动态 import、自环、目录 index 都计入', () => {
  const { cycles } = cyclesOf({
    'src/a.js': "export * from './b.js';\n",
    'src/b.js': "import './c/index.js';\n",
    'src/c/index.js': "const m = await import('../a.js');\n",
    'src/self.js': "import { x } from './self.js';\nexport const x = 1;\n",
  });
  assert.deepEqual(
    cycles.map((c) => c.files),
    [['src/a.js', 'src/b.js', 'src/c/index.js'], ['src/self.js']],
  );
});

test('web @/ 别名与 TS 扩展名解析；import type 不计入', () => {
  const alias = cyclesOf({
    'web/src/x.ts': "import { y } from '@/y';\nexport const x = 1;\n",
    'web/src/y.tsx': "import { x } from './x';\nexport const y = x;\n",
  });
  assert.equal(alias.cycles.length, 1);
  const typeOnly = cyclesOf({
    'web/src/x.ts': "import type { Y } from './y';\nexport type X = Y;\n",
    'web/src/y.ts': "import { x } from './x';\nexport type Y = string;\n",
  });
  assert.deepEqual(typeOnly.cycles, []);
});

test('注释行与裸包名不计入；字符串里的字面量 import() 保守计入', () => {
  assert.deepEqual(extractSpecifiers(" * import a from './a.js'\nimport fs from 'node:fs';"), [
    'node:fs',
  ]);
  const { cycles } = cyclesOf({
    'src/a.js': "import x from 'eslint';\nconst s = \"see import('./b.js') docs\";\n",
    'src/b.js': "import './a.js';\n",
  });
  assert.equal(cycles.length, 1);
});

test('CLI：有环退出 1 并列出链路，无环退出 0', () => {
  const dir = fixture({ 'src/a.js': "import './b.js';\n", 'src/b.js': "import './a.js';\n" });
  try {
    const bad = spawnSync(process.execPath, [cliPath, 'src'], { cwd: dir, encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /发现 1 个导入环/);
    assert.match(bad.stderr, /src\/a\.js -> src\/b\.js -> src\/a\.js/);
    fs.writeFileSync(path.join(dir, 'src/b.js'), 'export {};\n');
    const ok = spawnSync(process.execPath, [cliPath, 'src'], { cwd: dir, encoding: 'utf8' });
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /扫描 2 个文件，0 个导入环/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
