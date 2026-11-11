import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * P9 发布：运行镜像必须能直接执行 scripts/migrate-slug-rerandom.js。
 * 静态校验 Dockerfile 运行阶段复制了迁移入口及其完整 import 闭包，
 * 防止后续新增 lib 文件时镜像内 --report/--apply 因缺文件失败。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function normalize(file) {
  return file.split(path.sep).join('/');
}

function importClosure(entry) {
  const seen = new Set();
  const visit = (relative) => {
    const absolute = path.resolve(root, relative);
    if (seen.has(absolute)) return;
    seen.add(absolute);
    const source = fs.readFileSync(absolute, 'utf8');
    for (const match of source.matchAll(/from\s+'([^']+)'/g)) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) continue;
      visit(normalize(path.relative(root, path.resolve(path.dirname(absolute), specifier))));
    }
  };
  visit(entry);
  return [...seen].map((file) => normalize(path.relative(root, file))).sort();
}

function runtimeStage(dockerfile) {
  const index = dockerfile.lastIndexOf('\nFROM ');
  assert.ok(index >= 0, 'Dockerfile 缺少运行阶段');
  return dockerfile.slice(index + 1);
}

test('Dockerfile 运行阶段包含 slug 重随机迁移 CLI 的完整 import 闭包', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const runtime = runtimeStage(dockerfile);
  const closure = importClosure('scripts/migrate-slug-rerandom.js');

  assert.ok(closure.includes('scripts/migrate-slug-rerandom.js'), '闭包缺少迁移入口');
  const scriptFiles = closure.filter((file) => file.startsWith('scripts/'));
  for (const file of scriptFiles) {
    assert.ok(runtime.includes(file), `运行镜像缺少迁移依赖：${file}`);
  }
  assert.match(runtime, /COPY src \.\/src/, 'src/shared/slug.js 等 src 依赖必须在镜像内');
});
