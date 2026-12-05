// B7 守卫：业务代码不得 import 旧 src/infra/crypto.js。
// 该文件含 getSecretKey() 缺失时生成新 key 的分支，3.0 生产入口只允许 src/platform/crypto.js；
// 允许 src/infra/crypto.js 文件自身存在（B8 删除），但 src/server.js/scripts 不得引用。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const TARGET = path.join(root, 'src/infra/crypto.js');
const SPEC_RE = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(m?js|cjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function resolveSpecifier(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const abs = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [abs, `${abs}.js`, `${abs}.mjs`, path.join(abs, 'index.js')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

test('src/server.js/scripts 无 import 旧 src/infra/crypto.js（文件+行号）', () => {
  const files = [
    path.join(root, 'server.js'),
    ...walk(path.join(root, 'src')),
    ...walk(path.join(root, 'scripts')),
  ];
  const hits = [];
  for (const file of files) {
    const relPath = path.relative(root, file).split(path.sep).join('/');
    const source = fs.readFileSync(file, 'utf8');
    let match;
    SPEC_RE.lastIndex = 0;
    while ((match = SPEC_RE.exec(source))) {
      if (resolveSpecifier(file, match[1]) !== TARGET) continue;
      const line = source.slice(0, match.index).split('\n').length;
      hits.push(`${relPath}:${line} ${match[1]}`);
    }
  }
  assert.deepEqual(hits, [], hits.join('\n'));
});
