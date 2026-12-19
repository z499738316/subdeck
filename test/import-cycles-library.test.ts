import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ROOTS,
  buildGraphFromSources,
  buildImportGraph,
  extractSpecifiers,
  findImportCycles,
  formatCycleReport,
  listSourceFiles,
  resolveSpecifier,
} from '../scripts/lib/import-cycles.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'check-import-cycles.ts');
const LIB = path.join(ROOT, 'scripts', 'lib', 'import-cycles.ts');
const PACKAGE_JSON = path.join(ROOT, 'package.json');
const FORBIDDEN_DEPS = ['madge', 'dpdm', 'dependency-cruiser', 'eslint-plugin-import-x'];

const CORE_FILES: Record<string, string> = {
  'server.ts': "import './src/main.js';\n",
  'scripts/tool.ts': 'export const tool = 1;\n',
  'src/main.ts': "import { a } from './a';\nimport './side';\n",
  'src/a.ts': [
    "import { b } from './b.js';",
    "import type { Secret } from './types';",
    "export type { Other } from './types';",
    "import fs from 'node:fs';",
    "const lazy = () => import('./lazy.js');",
    'const dyn = (name: string) => import(name);',
    "// import './comment-ignored';",
    " * import './star-ignored';",
  ].join('\n'),
  'src/b.ts': "export { c } from './c';\n",
  'src/c.ts': "import { a } from './a';\n",
  'src/side.ts': "import './index';\n",
  'src/index.ts': 'export const index = 1;\n',
  'src/use-dir.ts': "import { lib } from './lib';\n",
  'src/lib/index.ts': 'export const lib = 1;\n',
  'src/lazy.ts': "import './self';\n",
  'src/self.ts': "import './self.js';\n",
  'src/types.ts': 'export type Secret = number;\nexport type Other = string;\n',
  'web/src/app.ts': "import { util } from '@/lib/util.js';\n",
  'web/src/lib/util.ts': 'export const util = 1;\n',
};

const CORE_EDGES: Record<string, string[]> = {
  'server.ts': ['src/main.ts'],
  'scripts/tool.ts': [],
  'src/main.ts': ['src/a.ts', 'src/side.ts'],
  'src/a.ts': ['src/b.ts', 'src/lazy.ts'],
  'src/b.ts': ['src/c.ts'],
  'src/c.ts': ['src/a.ts'],
  'src/side.ts': ['src/index.ts'],
  'src/index.ts': [],
  'src/use-dir.ts': ['src/lib/index.ts'],
  'src/lib/index.ts': [],
  'src/lazy.ts': ['src/self.ts'],
  'src/self.ts': ['src/self.ts'],
  'src/types.ts': [],
  'web/src/app.ts': ['web/src/lib/util.ts'],
  'web/src/lib/util.ts': [],
};

const CORE_REPORT = {
  fileCount: 15,
  cycles: [
    {
      files: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
      chain: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/a.ts'],
    },
    { files: ['src/self.ts'], chain: ['src/self.ts', 'src/self.ts'] },
  ],
};

const CORE_REPORT_TEXT = [
  '导入环检查未通过：扫描 15 个文件，发现 2 个导入环。',
  '  src/a.ts -> src/b.ts -> src/c.ts -> src/a.ts',
  '  src/self.ts -> src/self.ts',
].join('\n');

function writeWorkspace(t: TestContext, files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-import-cycles-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(dir, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

function toRel(dir: string, file: string): string {
  return path.relative(dir, file).split(path.sep).join('/');
}

function relList(dir: string, files: Iterable<string>): string[] {
  return Array.from(files, (file) => toRel(dir, file));
}

function runCli(cwd: string, args: string[] = []) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
  return {
    status: result.status,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
    error: result.error,
  };
}

function assertRelativeSanitized(text: string, workspace: string) {
  assert.equal(text.includes(workspace), false, '输出不应包含临时目录绝对路径');
  assert.equal(text.includes(ROOT), false, '输出不应包含仓库绝对路径');
  assert.equal(text.includes('\\'), false, '输出必须是 POSIX 路径');
  assert.equal(/\/(?:tmp|data|root|home|var)\//.test(text), false, '输出不应含绝对路径段');
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

test('DEFAULT_ROOTS 与 extractSpecifiers 扫描口径（静态/副作用/动态字面量/忽略类型与裸包）', () => {
  assert.deepEqual(DEFAULT_ROOTS, ['server.ts', 'src', 'scripts', 'web/src']);
  const sample = [
    "import x from './a';",
    "import type { T } from './t';",
    "export type { U } from './u';",
    "export * from './re';",
    "import fs from 'node:fs';",
    "import './side';",
    "const d = import('./dyn.js');",
    'const n = import(name);',
    'const t = import(`./tpl`);',
    "// import './line-comment';",
    " * import './star-comment';",
  ].join('\n');
  assert.deepEqual(extractSpecifiers(sample), ['./a', './re', 'node:fs', './side', './dyn.js']);
  const multiline = "import {\n  a,\n  type B,\n} from './multi';\nimport './side';\n";
  assert.deepEqual(extractSpecifiers(multiline), ['./multi', './side']);
  assert.deepEqual(extractSpecifiers('const x = 1;'), []);
});

test('resolveSpecifier：.js→.ts、目录 index、@/ 别名、query 与裸包忽略', () => {
  const cwd = path.resolve(os.tmpdir(), 'subdeck-import-cycles-resolve-fixture');
  const file = (...parts: string[]) => path.join(cwd, ...parts);
  const files = new Set([
    file('src', 'a.ts'),
    file('src', 'b.ts'),
    file('src', 'c.tsx'),
    file('src', 'exact.js'),
    file('src', 'lib', 'index.ts'),
    file('web', 'src', 'util.ts'),
    file('web', 'src', 'data.ts'),
  ]);
  const from = file('src', 'a.ts');
  assert.equal(resolveSpecifier(cwd, from, './b.js', files), file('src', 'b.ts'));
  assert.equal(resolveSpecifier(cwd, from, './b', files), file('src', 'b.ts'));
  assert.equal(resolveSpecifier(cwd, from, './c', files), file('src', 'c.tsx'));
  assert.equal(resolveSpecifier(cwd, from, './exact.js', files), file('src', 'exact.js'));
  assert.equal(resolveSpecifier(cwd, from, './b.js?x=1', files), file('src', 'b.ts'));
  assert.equal(
    resolveSpecifier(cwd, file('src', 'use.ts'), './lib', files),
    file('src', 'lib', 'index.ts'),
  );
  assert.equal(
    resolveSpecifier(cwd, file('src', 'lib', 'index.ts'), '../b', files),
    file('src', 'b.ts'),
  );
  assert.equal(
    resolveSpecifier(cwd, file('web', 'src', 'app.ts'), '@/util.js', files),
    file('web', 'src', 'util.ts'),
  );
  assert.equal(
    resolveSpecifier(cwd, file('web', 'src', 'app.ts'), '@/data?raw', files),
    file('web', 'src', 'data.ts'),
  );
  for (const spec of ['node:fs', '@scope/pkg', './missing', '../outside']) {
    assert.equal(resolveSpecifier(cwd, from, spec, files), null, spec);
  }
});

test('listSourceFiles：默认四根、排序去重、跳过 node_modules/.git/dist/coverage 与不支持扩展', (t) => {
  const dir = writeWorkspace(t, {
    'node_modules/pkg/a.ts': 'export const n = 1;\n',
    '.git/hook.ts': 'export const g = 1;\n',
    'dist/out.ts': 'export const d = 1;\n',
    'coverage/cov.ts': 'export const c = 1;\n',
    'src/keep.ts': 'export const a = 1;\n',
    'src/keep.mjs': 'export const b = 1;\n',
    'src/keep.cjs': 'export const c = 1;\n',
    'src/keep.tsx': 'export const d = 1;\n',
    'src/skip.json': '{}\n',
    'src/skip.css': 'a{}\n',
    'web/src/view.tsx': 'export const e = 1;\n',
    'loose.ts': 'export const f = 1;\n',
  });
  const listed = listSourceFiles(dir);
  assert.deepEqual(relList(dir, listed), [
    'src/keep.cjs',
    'src/keep.mjs',
    'src/keep.ts',
    'src/keep.tsx',
    'web/src/view.tsx',
  ]);
  assert.equal(
    listed.every((file) => path.isAbsolute(file)),
    true,
  );
  assert.deepEqual(listed, [...listed].sort());
  assert.deepEqual(listSourceFiles(dir, ['missing-root']), []);
  assert.deepEqual(relList(dir, listSourceFiles(dir, ['src'])), [
    'src/keep.cjs',
    'src/keep.mjs',
    'src/keep.ts',
    'src/keep.tsx',
  ]);
});

test('buildImportGraph 与 buildGraphFromSources：边解析/排序/调用方兼容', (t) => {
  const dir = writeWorkspace(t, CORE_FILES);
  const graph = buildImportGraph(dir);
  assert.deepEqual(relList(dir, graph.keys()), Object.keys(CORE_FILES).sort());
  const allFiles = listSourceFiles(dir);
  assert.equal(graph.size, allFiles.length);
  for (const [from, deps] of Object.entries(CORE_EDGES)) {
    assert.deepEqual(relList(dir, graph.get(path.join(dir, from)) ?? []), deps, from);
  }
  const sources = new Map(allFiles.map((file) => [file, CORE_FILES[toRel(dir, file)]]));
  const fromSources = buildGraphFromSources(dir, sources);
  assert.deepEqual([...fromSources], [...graph]);
});

test('buildGraphFromSources 纯函数：别名/动态字面量/自环/缺失忽略且键与边按序', () => {
  const cwd = path.join(os.tmpdir(), 'subdeck-import-cycles-synthetic-repo');
  const srcA = path.join(cwd, 'src', 'a.ts');
  const srcB = path.join(cwd, 'src', 'b.ts');
  const webC = path.join(cwd, 'web', 'src', 'c.ts');
  const sources = new Map([
    [
      srcA,
      "import './b';\nimport './missing';\nimport type { X } from './b';\nconst x = import('./a.js');\n",
    ],
    [srcB, "import '@/c';\nimport 'node:fs';\n"],
    [webC, 'export const c = 1;\n'],
  ]);
  const graph = buildGraphFromSources(cwd, sources);
  assert.deepEqual([...graph.keys()], [srcA, srcB, webC].sort());
  assert.deepEqual(graph.get(srcA), [srcA, srcB].sort());
  assert.deepEqual(graph.get(srcB), [webC]);
  assert.deepEqual(graph.get(webC), []);
});

test('findImportCycles：3 节点、自环、最短链、排序与 formatCycleReport', (t) => {
  const dir = writeWorkspace(t, CORE_FILES);
  const report = findImportCycles(dir);
  assert.deepEqual(report, CORE_REPORT);
  assert.deepEqual(findImportCycles(dir), report);
  for (const cycle of report.cycles) {
    for (const entry of [...cycle.files, ...cycle.chain]) {
      assert.equal(path.isAbsolute(entry), false);
      assert.equal(entry.includes('\\'), false);
      assert.equal(entry.includes(dir), false);
    }
  }
  const formatted = formatCycleReport(report);
  assert.deepEqual(formatted, { ok: false, text: CORE_REPORT_TEXT });
  assertRelativeSanitized(formatted.text, dir);
  assert.deepEqual(formatCycleReport({ fileCount: 3, cycles: [] }), {
    ok: true,
    text: '导入环检查通过：扫描 3 个文件，0 个导入环。',
  });
});

test('findImportCycles：2 节点别名环与 4 节点 SCC 最短链', (t) => {
  const dir = writeWorkspace(t, {
    'web/src/alias-a.ts': "import '@/alias-b';\n",
    'web/src/alias-b.ts': "import './alias-a.js';\n",
    'src/a.ts': "import './b';\nimport './c';\n",
    'src/b.ts': "import './a';\n",
    'src/c.ts': "import './d';\n",
    'src/d.ts': "import './a';\n",
  });
  const report = findImportCycles(dir);
  assert.deepEqual(report, {
    fileCount: 6,
    cycles: [
      {
        files: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'],
        chain: ['src/a.ts', 'src/b.ts', 'src/a.ts'],
      },
      {
        files: ['web/src/alias-a.ts', 'web/src/alias-b.ts'],
        chain: ['web/src/alias-a.ts', 'web/src/alias-b.ts', 'web/src/alias-a.ts'],
      },
    ],
  });
  assert.deepEqual(findImportCycles(dir), report);
  const text = formatCycleReport(report).text;
  assert.ok(text.includes('扫描 6 个文件，发现 2 个导入环'));
  assert.ok(text.includes('  src/a.ts -> src/b.ts -> src/a.ts'));
  assertRelativeSanitized(text, dir);
});

test('CLI：有环 fixtures exit 1、stderr 仅相对 POSIX 路径、支持根参数收窄', (t) => {
  const dir = writeWorkspace(t, CORE_FILES);
  const result = runCli(dir);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, `${CORE_REPORT_TEXT}\n`);
  assertRelativeSanitized(result.stderr, dir);
  assert.equal(result.stderr.includes(dir), false);
  assert.equal(result.stderr.includes(os.tmpdir()), false);
  const narrowed = runCli(dir, ['src']);
  assert.equal(narrowed.status, 1);
  assert.equal(narrowed.stdout, '');
  assert.equal(
    narrowed.stderr,
    [
      '导入环检查未通过：扫描 11 个文件，发现 2 个导入环。',
      '  src/a.ts -> src/b.ts -> src/c.ts -> src/a.ts',
      '  src/self.ts -> src/self.ts',
    ].join('\n') + '\n',
  );
  assertRelativeSanitized(narrowed.stderr, dir);
});

test('CLI：0 环 fixtures exit 0、打印文件数且输出无绝对/仓库路径', (t) => {
  const dir = writeWorkspace(t, {
    'server.ts': "import './src/main.js';\n",
    'src/main.ts': "import './util';\n",
    'src/util.ts': 'export const u = 1;\n',
    'scripts/tool.ts': 'export const t = 1;\n',
    'web/src/app.ts': 'export const a = 1;\n',
    'node_modules/pkg/noise.ts': "import '../src/main';\n",
  });
  const result = runCli(dir);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '导入环检查通过：扫描 5 个文件，0 个导入环。\n');
  assert.equal(result.stderr, '');
  assert.equal(result.stdout.includes(dir), false);
  assert.equal(result.stdout.includes('\\'), false);
  const narrowed = runCli(dir, ['web/src']);
  assert.equal(narrowed.status, 0);
  assert.equal(narrowed.stdout, '导入环检查通过：扫描 1 个文件，0 个导入环。\n');
  const report = findImportCycles(dir);
  assert.deepEqual(report, { fileCount: 5, cycles: [] });
  assert.deepEqual(formatCycleReport(report), {
    ok: true,
    text: '导入环检查通过：扫描 5 个文件，0 个导入环。',
  });
});

test('真实仓库只读：0 导入环、四根扫描齐全、CLI 输出相对且不含绝对路径', () => {
  const report = findImportCycles(ROOT);
  assert.deepEqual(report.cycles, []);
  assert.ok(report.fileCount > 0);
  const files = listSourceFiles(ROOT);
  assert.equal(report.fileCount, files.length);
  assert.equal(
    files.every((file) => path.isAbsolute(file)),
    true,
  );
  assert.deepEqual(files, [...files].sort());
  assert.ok(files.includes(path.join(ROOT, 'server.ts')));
  assert.ok(files.includes(path.join(ROOT, 'scripts', 'lib', 'import-cycles.ts')));
  assert.ok(files.includes(path.join(ROOT, 'src', 'shared', 'slug.ts')));
  assert.ok(files.some((file) => toRel(ROOT, file).startsWith('web/src/')));
  assert.ok(files.some((file) => toRel(ROOT, file).startsWith('scripts/')));
  for (const file of files) {
    const rel = toRel(ROOT, file);
    assert.equal(rel.startsWith('..'), false);
    assert.equal(/(^|\/)(node_modules|\.git|dist|coverage)(\/|$)/.test(rel), false, rel);
  }
  const result = runCli(ROOT);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^导入环检查通过：扫描 \d+ 个文件，0 个导入环。\n$/);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout.includes(ROOT), false);
  assert.equal(result.stdout.includes('/data/'), false);
  assert.equal(result.stdout.includes('\\'), false);
});

test('import-cycles 零依赖静态边界：无新增重型依赖、仅 node:fs/node:path、无 shell/eval', () => {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  for (const name of FORBIDDEN_DEPS) {
    assert.equal(
      pkg.dependencies?.[name],
      undefined,
      `导入环检查工具不得进入 dependencies：${name}`,
    );
  }
  const presentAnywhere = FORBIDDEN_DEPS.filter(
    (name) => pkg.dependencies?.[name] !== undefined || pkg.devDependencies?.[name] !== undefined,
  );
  assert.deepEqual(
    presentAnywhere,
    [],
    '当前保留零依赖实现，不应引入 madge/dpdm/dependency-cruiser/import-x',
  );
  const source = stripComments(fs.readFileSync(LIB, 'utf8'));
  assert.equal(/\bchild_process\b|\bexecSync\b|\bspawn\b|\brequire\s*\(/.test(source), false);
  assert.equal(/\beval\s*\(|\bnew\s+Function\b|node:vm/.test(source), false);
  assert.equal(/\bprocess\.env\b|\bconsole\./.test(source), false);
  const specifiers = [...source.matchAll(/^import\s+(?:.*?\s+from\s+)?['"]([^'"]+)['"]/gm)].map(
    (match) => match[1],
  );
  assert.deepEqual([...new Set(specifiers)].sort(), ['node:fs', 'node:path']);
  const cliSource = stripComments(fs.readFileSync(CLI, 'utf8'));
  assert.equal(/\bchild_process\b|\beval\s*\(|\bnew\s+Function\b/.test(cliSource), false);
  assert.ok(cliSource.includes("from './lib/import-cycles.ts'"));
});
