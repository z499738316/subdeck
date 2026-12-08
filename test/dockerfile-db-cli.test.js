import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 运行镜像必须能直接执行数据库维护 CLI：
 * db-migrate / db-backup / db-restore / migrate-2.10.2-to-3.0。
 * 静态校验 Dockerfile 运行阶段复制了入口及其脚本侧 import 闭包；
 * 入口依赖的 src/platform 实现由 `COPY src ./src` 覆盖。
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

function runtimeStage(dockerfile) {
  const index = dockerfile.lastIndexOf('\nFROM ');
  assert.ok(index >= 0, 'Dockerfile 缺少运行阶段');
  return dockerfile.slice(index + 1);
}

test('Dockerfile 运行阶段包含数据库 CLI 的完整脚本侧 import 闭包', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const runtime = runtimeStage(dockerfile);
  for (const entry of ENTRIES) {
    const closure = scriptImportClosure(entry);
    assert.ok(closure.includes(entry), `${entry} 的闭包缺少入口自身`);
    for (const file of closure)
      assert.ok(runtime.includes(file), `运行镜像缺少数据库 CLI 依赖：${file}`);
  }
  assert.match(runtime, /COPY src \.\/src/, 'src/platform 等实现必须在镜像内');
});

test('Dockerfile 不再复制已移除的 slug 重随机迁移', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.doesNotMatch(dockerfile, /migrate-slug-rerandom|rerandom-/);
  assert.doesNotMatch(dockerfile, /migrate-slugs|migrate-access-tokens/);
});
