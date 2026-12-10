import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 运行镜像必须能直接执行数据库维护 CLI：
 * db-migrate / db-backup / db-restore / backup-decrypt / migrate-2.10.2-to-3.0。
 * 批次 0（选 B）后运行镜像只带 dist：入口在 dist/scripts，
 * `../src/**` 实现由 backend 阶段编译进 dist/src；/app/scripts 为保持既有命令入口的链接。
 * 静态校验构建阶段复制了入口源码、运行阶段复制了 dist/scripts 与 dist/src 并建立链接。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRIES = [
  'scripts/db-migrate.mjs',
  'scripts/db-backup.mjs',
  'scripts/db-restore.mjs',
  'scripts/backup-decrypt.mjs',
  'scripts/migrate-2.10.2-to-3.0.mjs',
];

function normalize(file) {
  return file.split(path.sep).join('/');
}

function scriptImportClosure(entry) {
  const seen = new Set();
  const visit = (relative) => {
    const absolute = path.resolve(root, relative);
    if (seen.has(absolute)) return;
    seen.add(absolute);
    const source = fs.readFileSync(absolute, 'utf8');
    for (const match of source.matchAll(/from\s+'([^']+)'/g)) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) continue;
      let target = path.resolve(path.dirname(absolute), specifier);
      if (!fs.existsSync(target) && fs.existsSync(`${target}.js`)) target = `${target}.js`;
      visit(normalize(path.relative(root, target)));
    }
  };
  visit(entry);
  return [...seen]
    .map((file) => normalize(path.relative(root, file)))
    .filter((file) => file.startsWith('scripts/'))
    .sort();
}

function stageOf(dockerfile, name) {
  const lines = dockerfile.split('\n');
  const start = lines.findIndex((line) =>
    new RegExp(`^FROM\\s+.*\\s+AS\\s+${name}\\s*$`).test(line),
  );
  assert.ok(start >= 0, `Dockerfile 缺少 AS ${name} 阶段`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('FROM '));
  return [lines[start], ...(end >= 0 ? rest.slice(0, end) : rest)].join('\n');
}

function runtimeStage(dockerfile) {
  const index = dockerfile.lastIndexOf('\nFROM ');
  assert.ok(index >= 0, 'Dockerfile 缺少运行阶段');
  return dockerfile.slice(index + 1);
}

test('Dockerfile backend 阶段复制数据库 CLI 入口与 src 源码，构建 dist', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const backend = stageOf(dockerfile, 'backend');
  for (const entry of ENTRIES) {
    const closure = scriptImportClosure(entry);
    assert.ok(closure.includes(entry), `${entry} 的闭包缺少入口自身`);
    assert.ok(backend.includes(entry), `backend 阶段缺少数据库 CLI 入口：${entry}`);
  }
  assert.match(backend, /^COPY src \.\/src$/m, 'backend 阶段必须复制 src 供 tsc 编译');
  assert.match(backend, /scripts\/build-backend\.mjs/, 'backend 阶段必须运行构建脚本');
  assert.match(backend, /RUN node --no-warnings scripts\/build-backend\.mjs/);
});

test('Dockerfile 运行阶段使用 dist/scripts 与 dist/src，并保留 /app/scripts 命令入口', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const runtime = runtimeStage(dockerfile);
  assert.match(runtime, /^COPY --from=backend \/app\/dist\/scripts \.\/dist\/scripts$/m);
  assert.match(runtime, /^COPY --from=backend \/app\/dist\/src \.\/dist\/src$/m);
  assert.match(runtime, /^RUN ln -s \/app\/dist\/scripts \/app\/scripts$/m);
  assert.doesNotMatch(runtime, /^COPY src \.\/src$/m, '运行镜像不得包含 src 源码');
  for (const entry of ENTRIES) assert.doesNotMatch(runtime, new RegExp(`^COPY ${entry}`, 'm'));
});

test('Dockerfile 不再复制已移除的 slug 重随机迁移', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.doesNotMatch(dockerfile, /migrate-slug-rerandom|rerandom-/);
  assert.doesNotMatch(dockerfile, /migrate-slugs|migrate-access-tokens/);
});
