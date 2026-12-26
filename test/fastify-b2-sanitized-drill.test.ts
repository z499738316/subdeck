import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createFixture,
  listTables,
  openFixture,
  removeDir,
  sha256File,
} from './fixtures/2.10.2/seed.ts';

/*
 * 2.10.2 夹具生成器契约（2026-12-26：2.10.2→3.0 迁移 CLI 已随大版本清理移除，
 * 原脱敏演练/密文保留用例删除，仅保留夹具与种子的生成契约：
 * 41 表、可重复、不含真实域名/IP/密钥/生产路径）。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_DIR = path.join(REPO_ROOT, 'test', 'fixtures', '2.10.2');

function hostnames(text: string) {
  return [...text.matchAll(/https?:\/\/([^'"\s/]+)/g)].map((match) => match[1]);
}

function ipv4Addresses(text: string) {
  return [...text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)].map((match) => match[0]);
}

test('夹具与种子可重复生成，且不含真实域名/IP/密钥/生产路径', () => {
  const schema = fs.readFileSync(path.join(FIXTURE_DIR, 'schema.sql'), 'utf8');
  const seed = fs.readFileSync(path.join(FIXTURE_DIR, 'seed.ts'), 'utf8');
  assert.equal((schema.match(/^CREATE TABLE /gm) || []).length, 41);
  for (const text of [schema, seed]) {
    assert.equal(text.includes('.testdata'), false);
    assert.equal(/sk-[A-Za-z0-9]{10,}/.test(text), false);
    assert.equal(/hk_[A-Za-z0-9]{32,}/.test(text), false);
    assert.equal(/spt_[A-Za-z0-9]{32,}/.test(text), false);
    assert.equal(
      new RegExp(['BEGIN', '(RSA |EC |OPENSSH )?PRIVATE KEY'].join(' ')).test(text),
      false,
    );
    assert.equal(text.includes(['', 'data', 'myProject'].join('/')), false);
    assert.equal(text.includes(['', 'var', 'lib', ''].join('/')), false);
    assert.equal(text.includes(['', 'root', ''].join('/')), false);
  }
  for (const hostname of hostnames(seed)) {
    assert.equal(
      hostname === 'example.test' || hostname.endsWith('.example.test'),
      true,
      `非合成域名：${hostname}`,
    );
  }
  for (const address of ipv4Addresses(seed)) {
    assert.equal(address.startsWith('192.0.2.'), true, `非 TEST-NET 地址：${address}`);
  }
  const first = createFixture();
  const second = createFixture();
  try {
    assert.equal(listTables(openFixture(first.dbPath)).length, 41);
    assert.equal(listTables(openFixture(second.dbPath)).length, 41);
    assert.notEqual(sha256File(first.dbPath), sha256File(second.dbPath));
  } finally {
    removeDir(first.dir);
    removeDir(second.dir);
  }
});
