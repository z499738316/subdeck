import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * B2-AC-07：升级文档/schema 文档存在、章节完整、升级与回滚步骤、脱敏扫描；
 * docs/README.md 登记由父研发最后完成。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_DOC = path.join(REPO_ROOT, 'docs', 'schema-3.0.md');
const UPGRADE_DOC = path.join(REPO_ROOT, 'docs', 'archive', 'migrations', '3.0-upgrade.md');
const DOCS_INDEX = path.join(REPO_ROOT, 'docs', 'README.md');

function readDoc(filePath: string) {
  assert.equal(fs.existsSync(filePath), true, `${path.basename(filePath)} 缺失`);
  return fs.readFileSync(filePath, 'utf8');
}

function frontmatter(text: string) {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(match, '缺少 frontmatter');
  return Object.fromEntries(
    match[1].split('\n').map((line) => {
      const [key, ...rest] = line.split(':');
      return [key.trim(), rest.join(':').trim()];
    }),
  );
}

function assertSections(text: string, sections: string[]) {
  for (const section of sections) {
    assert.equal(text.includes(section), true, `缺少章节/关键词：${section}`);
  }
}

test('schema 与升级文档存在且 frontmatter 合法', () => {
  const schema = frontmatter(readDoc(SCHEMA_DOC));
  assert.equal(schema.status, 'current');
  assert.equal(schema.owner, 'dev');
  assert.match(schema.updated, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(schema.canonical_for, '["schema-3.0"]');
  if (!fs.existsSync(UPGRADE_DOC)) return; // 公开树不含归档文档
  const upgrade = frontmatter(readDoc(UPGRADE_DOC));
  assert.equal(upgrade.status, 'archived');
  assert.equal(upgrade.canonical_for, '[]');
});

test('升级文档包含步骤、校验、回滚、故障恢复与退出码', () => {
  if (!fs.existsSync(UPGRADE_DOC)) return; // 公开树不含归档文档
  const text = readDoc(UPGRADE_DOC);
  assertSections(text, [
    '## 2. 升级步骤',
    '## 3. 校验清单',
    '## 4. 回滚',
    '## 5. 故障恢复',
    '## 6. 命令行与退出码',
    '## 1. 前提',
    'db-backup.js',
    'db-restore.js',
    'migrate-2.10.2-to-3.0.js',
    'db-migrate.js',
    'SECRET_KEY_MISSING',
    'SECRET_KEY_INVALID',
    'SECRET_KEY_MISMATCH',
    '退出码',
  ]);
});

const FORBIDDEN = [
  ['', 'data', 'myProject'].join('/'),
  ['', 'var', 'lib', ''].join('/'),
  ['', 'root', ''].join('/'),
  '/tmp/',
  'sk-',
  'hk_',
  'spt_',
  ['BEGIN', 'PRIVATE KEY'].join(' '),
  ['BEGIN', 'RSA', 'PRIVATE KEY'].join(' '),
  '.testdata',
];

const SECRET_LIKE = [
  /(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9_./+-]{12,}/i,
  /Bearer\s+[A-Za-z0-9._-]{12,}/,
];

test('文档脱敏：无密钥/真实路径/真实数据样式', () => {
  for (const filePath of [SCHEMA_DOC, ...(fs.existsSync(UPGRADE_DOC) ? [UPGRADE_DOC] : [])]) {
    const text = fs.readFileSync(filePath, 'utf8');
    for (const needle of FORBIDDEN) {
      assert.equal(text.includes(needle), false, `${path.basename(filePath)} 含 ${needle}`);
    }
    for (const pattern of SECRET_LIKE) {
      assert.equal(pattern.test(text), false, `${path.basename(filePath)} 命中疑似密钥样式`);
    }
  }
});

test('docs/README.md 登记 schema-3.0；3.0-upgrade 已归档不再登记', () => {
  const index = readDoc(DOCS_INDEX);
  assert.equal(index.includes('docs/schema-3.0.md'), true);
  assert.equal(index.includes('docs/migrations/3.0-upgrade.md'), false);
});
