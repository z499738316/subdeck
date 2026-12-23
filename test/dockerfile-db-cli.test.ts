import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 运行镜像必须能直接执行数据库维护 CLI：
 * db-migrate / db-backup / db-backup-verify / db-restore / backup-decrypt / migrate-2.10.2-to-3.0。
 * 批次 0（选 B）后运行镜像只带 dist：入口在 dist/scripts，
 * `../src/**` 实现由 backend 阶段编译进 dist/src；/app/scripts 为保持既有命令入口的链接。
 * 静态校验构建阶段复制了入口源码、运行阶段复制了 dist/scripts 与 dist/src 并建立链接。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_ENTRIES = [
  'scripts/db-migrate.ts',
  'scripts/db-backup.ts',
  'scripts/db-backup-verify.ts',
  'scripts/db-restore.ts',
  'scripts/backup-decrypt.ts',
  'scripts/migrate-2.10.2-to-3.0.ts',
];
// tsc 构建产物：源 `.ts` → `dist/scripts/*.js`（批次 9a 起）。
const DIST_ENTRIES = SOURCE_ENTRIES.map((entry) => entry.replace(/\.ts$/, '.js'));

function normalize(file: string) {
  return file.split(path.sep).join('/');
}

// 源码闭包：批次 9a 起 scripts 为 .ts；`./x.js` 说明符按 TS ESM 规则解析到 `./x.ts`。
export function resolveRelativeModule(fromAbsolute: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(fromAbsolute), specifier);
  const candidates = [
    base,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.ts`,
    path.join(base, 'index.js'),
    path.join(base, 'index.ts'),
  ];
  if (/\.(js|mjs|cjs)$/.test(base)) {
    const stripped = base.replace(/\.(js|mjs|cjs)$/, '');
    candidates.push(`${stripped}.ts`);
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function scriptImportClosure(entry: string, baseDir: string = root, prefix: string = 'scripts/') {
  const seen = new Set<string>();
  const visit = (absolute: string) => {
    if (seen.has(absolute)) return;
    seen.add(absolute);
    const source = fs.readFileSync(absolute, 'utf8');
    for (const match of source.matchAll(/from\s+'([^']+)'/g)) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) continue;
      const target = resolveRelativeModule(absolute, specifier);
      if (!target)
        throw new Error(
          `${normalize(path.relative(baseDir, absolute))} 的导入无法解析：${specifier}`,
        );
      visit(target);
    }
  };
  visit(path.join(baseDir, entry));
  return [...seen]
    .map((file) => normalize(path.relative(baseDir, file)))
    .filter((file) => file.startsWith(prefix))
    .sort();
}

function stageOf(dockerfile: string, name: string) {
  const lines = dockerfile.split('\n');
  const start = lines.findIndex((line: string) =>
    new RegExp(`^FROM\\s+.*\\s+AS\\s+${name}\\s*$`).test(line),
  );
  assert.ok(start >= 0, `Dockerfile 缺少 AS ${name} 阶段`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line: string) => line.startsWith('FROM '));
  return [lines[start], ...(end >= 0 ? rest.slice(0, end) : rest)].join('\n');
}

function runtimeStage(dockerfile: string) {
  const index = dockerfile.lastIndexOf('\nFROM ');
  assert.ok(index >= 0, 'Dockerfile 缺少运行阶段');
  return dockerfile.slice(index + 1);
}

test('Dockerfile backend 阶段复制数据库 CLI 入口与 src 源码，构建 dist', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const backend = stageOf(dockerfile, 'backend');
  for (const entry of SOURCE_ENTRIES) {
    const closure = scriptImportClosure(entry);
    assert.ok(closure.includes(entry), `${entry} 的闭包缺少入口自身`);
    assert.ok(backend.includes(entry), `backend 阶段缺少数据库 CLI 入口：${entry}`);
  }
  assert.match(backend, /^COPY src \.\/src$/m, 'backend 阶段必须复制 src 供 tsc 编译');
  assert.match(backend, /scripts\/build-backend\.ts/, 'backend 阶段必须运行构建脚本');
  assert.match(backend, /RUN node --no-warnings scripts\/build-backend\.ts/);
});

test('Dockerfile 运行阶段使用 dist/scripts 与 dist/src，并保留 /app/scripts 命令入口', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const runtime = runtimeStage(dockerfile);
  assert.match(runtime, /^COPY --from=backend \/app\/dist\/scripts \.\/dist\/scripts$/m);
  assert.match(runtime, /^COPY --from=backend \/app\/dist\/src \.\/dist\/src$/m);
  assert.match(runtime, /^RUN ln -s \/app\/dist\/scripts \/app\/scripts$/m);
  assert.doesNotMatch(runtime, /^COPY src \.\/src$/m, '运行镜像不得包含 src 源码');
  for (const entry of SOURCE_ENTRIES)
    assert.doesNotMatch(runtime, new RegExp(`^COPY ${entry}`, 'm'));
});

test('Dockerfile 不再复制已移除的 slug 重随机迁移', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.doesNotMatch(dockerfile, /migrate-slug-rerandom|rerandom-/);
  assert.doesNotMatch(dockerfile, /migrate-slugs|migrate-access-tokens/);
});

test('dist/scripts 闭包：数据库 CLI 的相对 import 全部解析到 dist/src，运行期不引用源码', () => {
  const distRoot = path.join(root, 'dist');
  assert.ok(fs.existsSync(distRoot), 'dist 缺失时测试必须失败（npm test 先 build:backend）');
  for (const entry of DIST_ENTRIES) {
    const closure = scriptImportClosure(entry, distRoot, '');
    assert.ok(closure.includes(entry), `${entry} 的 dist 闭包缺少入口自身`);
    for (const rel of closure) {
      assert.ok(
        rel.startsWith('scripts/') || rel.startsWith('src/'),
        `${entry} 闭包出现越界路径：${rel}`,
      );
      assert.ok(fs.existsSync(path.join(distRoot, rel)), `${entry} 闭包目标缺失：${rel}`);
    }
    assert.ok(
      closure.some((rel) => rel.startsWith('src/platform/')),
      `${entry} 必须解析到 dist/src/platform`,
    );
  }
  assert.ok(fs.existsSync(path.join(distRoot, 'src', 'platform', 'db.js')));
  assert.ok(fs.existsSync(path.join(distRoot, 'src', 'platform', 'crypto.js')));
});
