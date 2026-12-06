import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SOURCE_TABLES } from '../src/platform/migrator/plan.js';

/*
 * B2-AC-07：迁移报告/升级文档/schema 文档存在、章节完整、41 表覆盖、
 * 升级与回滚步骤、脱敏扫描；docs/README.md 登记由父研发最后完成。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_DOC = path.join(REPO_ROOT, 'docs', 'schema-3.0.md');
const UPGRADE_DOC = path.join(REPO_ROOT, 'docs', 'migrations', '3.0-upgrade.md');
const REPORT_DOC = path.join(REPO_ROOT, 'docs', 'reports', 'rewrite-3.0', 'b2-migration-report.md');
const DOCS_INDEX = path.join(REPO_ROOT, 'docs', 'README.md');
// 内部审计报告被 scripts/open-source-manifest.json 的 `docs/reports/**` 排除，不随公开仓库发布；
// 公开树运行时报告不存在，报告断言跳过，schema/升级文档断言始终执行。
const hasReportDoc = fs.existsSync(REPORT_DOC);

function readDoc(filePath) {
  assert.equal(fs.existsSync(filePath), true, `${path.basename(filePath)} 缺失`);
  return fs.readFileSync(filePath, 'utf8');
}

function frontmatter(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(match, '缺少 frontmatter');
  return Object.fromEntries(
    match[1].split('\n').map((line) => {
      const [key, ...rest] = line.split(':');
      return [key.trim(), rest.join(':').trim()];
    }),
  );
}

function assertSections(text, sections) {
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
  const upgrade = frontmatter(readDoc(UPGRADE_DOC));
  assert.equal(upgrade.status, 'current');
  assert.equal(upgrade.canonical_for, '["migration-3.0-upgrade"]');
});

test(
  '内部迁移报告 frontmatter（不随公开仓库发布，公开树跳过）',
  { skip: hasReportDoc ? false : 'docs/reports/** 被公开清单排除' },
  () => {
    const report = frontmatter(readDoc(REPORT_DOC));
    assert.equal(report.status, 'archived');
    assert.equal(report.owner, 'dev');
    assert.equal(report.canonical_for, '[]');
  },
);

test(
  '迁移报告覆盖 41 张源表并包含逐表/逐列映射（公开树跳过）',
  { skip: hasReportDoc ? false : 'docs/reports/** 被公开清单排除' },
  () => {
    const text = readDoc(REPORT_DOC);
    for (const table of SOURCE_TABLES) {
      assert.equal(text.includes(`| \`${table}\` |`), true, `报告缺少源表 ${table}`);
    }
    assertSections(text, [
      '## 2. 2.10.2 源表总览',
      '## 3. 逐表/逐列映射',
      '## 4. 资产保留与集合校验',
      '## 5. 演练结果摘要',
    ]);
    assert.match(text, /逐列复制/);
    assert.match(text, /不复制：.*`ai_key`/);
    assert.match(text, /不复制：.*`cached_content`/);
  },
);

test(
  '已知限制、B3 接入与回滚步骤齐全（公开树跳过）',
  { skip: hasReportDoc ? false : 'docs/reports/** 被公开清单排除' },
  () => {
    const text = readDoc(REPORT_DOC);
    assertSections(text, [
      '## 6. 已知限制',
      '## 7. B3 接入说明',
      '## 8. 回滚步骤',
      '缓存',
      '体检',
      '采样',
      '访问日志',
      '会话不保留',
      'family_services',
      'MIGRATION_JS_UNSUPPORTED',
      '轮换',
      'initDb',
      'request_id',
      '2.10.2 旧库',
      'db-restore',
      '不做原地降级',
    ]);
    assert.match(text, /integrity_check/);
    assert.match(text, /foreign_key_check/);
  },
);

test('升级文档包含步骤、校验、回滚、故障恢复与退出码', () => {
  const text = readDoc(UPGRADE_DOC);
  assertSections(text, [
    '## 2. 升级步骤',
    '## 3. 校验清单',
    '## 4. 回滚',
    '## 5. 故障恢复',
    '## 6. 命令行与退出码',
    '## 1. 前提',
    'db-backup.mjs',
    'db-restore.mjs',
    'migrate-2.10.2-to-3.0.mjs',
    'db-migrate.mjs',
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
  for (const filePath of [SCHEMA_DOC, UPGRADE_DOC, ...(hasReportDoc ? [REPORT_DOC] : [])]) {
    const text = fs.readFileSync(filePath, 'utf8');
    for (const needle of FORBIDDEN) {
      assert.equal(text.includes(needle), false, `${path.basename(filePath)} 含 ${needle}`);
    }
    for (const pattern of SECRET_LIKE) {
      assert.equal(pattern.test(text), false, `${path.basename(filePath)} 命中疑似密钥样式`);
    }
  }
});

test('docs/README.md 登记 schema-3.0 与 3.0-upgrade（父研发最后合并）', () => {
  const index = readDoc(DOCS_INDEX);
  assert.equal(index.includes('docs/schema-3.0.md'), true);
  assert.equal(index.includes('docs/migrations/3.0-upgrade.md'), true);
});
