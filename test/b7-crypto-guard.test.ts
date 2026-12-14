// B7 守卫：旧 src/infra/crypto.js 与 src/infra/paths.js 已删除；
// 3.0 生产/脚本只允许 src/platform/crypto.js，避免回到“缺 key 自动生成/import 时 mkdir”的旧语义。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');

test('旧 src/infra/crypto.js 与 src/infra/paths.js 已删除', () => {
  assert.equal(fs.existsSync(path.join(root, 'src/infra/crypto.js')), false);
  assert.equal(fs.existsSync(path.join(root, 'src/infra/paths.js')), false);
});
