/*
 * 知识块（Phase 1 批次 3，AC-12 / T15）：构建幂等、归档排除、密钥样式拒绝入库、
 * 检索命中 / 未命中 / 未就绪、超长查询、工具信封来源标记与只读管理接口。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  buildKnowledge,
  searchKnowledge,
  loadKnowledgeDocs,
  KNOWLEDGE_VERSION,
} from '../src/modules/ai-workbench/knowledge/builder.js';
import type { PlatformDatabase } from '../src/types/db.js';

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-know-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

const DOCS = [
  {
    docPath: 'AGENTS.md',
    text: '# 项目\n## 概览\n这是一份说明文档，介绍订阅与网关。\n## 配置\n访问密钥最多可配置多枚，用于区分客户端。',
  },
  { docPath: 'docs/guide.md', text: '# 指南\n## 到期行为\n订阅到期后公开链接返回占位内容。' },
  { docPath: 'docs/archive/old.md', text: '# 归档\n## 旧文档\n归档内容不得进入知识库。' },
];

test('AC-12/K1/K2：构建入库与幂等；归档目录不入库；块带版本号', (t) => {
  const db = makeDb(t);
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-repo-'));
  fs.mkdirSync(path.join(repoRoot, 'docs', 'archive'), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'docs', 'guide.md'), DOCS[1].text);
  fs.writeFileSync(path.join(repoRoot, 'docs', 'archive', 'old.md'), DOCS[2].text);
  fs.writeFileSync(path.join(repoRoot, 'AGENTS.md'), DOCS[0].text);
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));

  const first = buildKnowledge(db, repoRoot, DOCS, 1000);
  assert.equal(first.ready, true);
  assert.ok(first.inserted > 0);
  const countRows = () =>
    (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_knowledge_chunks').get() as { n: number })
      .n;
  assert.equal(countRows(), first.inserted);
  const archived = db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_knowledge_chunks WHERE doc_path LIKE 'docs/archive/%'",
    )
    .get() as { n: number };
  assert.equal(archived.n, 0, '归档目录不入库');
  const version = db
    .prepare('SELECT DISTINCT doc_version FROM ai_workbench_knowledge_chunks')
    .all() as Array<{ doc_version: string }>;
  assert.equal(version.length, 1);
  // 二次构建幂等：未变不重写
  const second = buildKnowledge(db, repoRoot, DOCS, 2000);
  assert.equal(second.inserted, 0);
  assert.equal(second.rewritten, 0);
  const builtAt = db
    .prepare('SELECT MIN(built_at) AS t FROM ai_workbench_knowledge_chunks')
    .get() as { t: number };
  assert.equal(builtAt.t, 1000, '未变化块不重写（built_at 不变）');
  assert.equal(countRows(), first.inserted);
});

test('AC-12/K3：含密钥样式或敏感残留的块拒绝入库并告警；其余干净块正常入库', (t) => {
  const db = makeDb(t);
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-repo2-'));
  fs.mkdirSync(path.join(repoRoot, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'AGENTS.md'), 'x');
  fs.writeFileSync(path.join(repoRoot, 'docs', 'bad.md'), 'x');
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const warnings: string[] = [];
  const report = buildKnowledge(
    db,
    repoRoot,
    [
      { docPath: 'AGENTS.md', text: '# 文档\n## 干净段落\n这是正常内容，说明订阅口径。' },
      {
        docPath: 'docs/bad.md',
        text: '# 坏文档\n## 样例\n示例密钥 sk-ab-占位-不足三十六位-不应入库。',
      },
    ],
    1000,
    (message) => warnings.push(message),
  );
  assert.ok(report.rejected >= 1);
  assert.ok(
    warnings.some((message) => message.includes('拒绝入库')),
    '拒绝入库有告警',
  );
  const bad = db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_knowledge_chunks WHERE content LIKE '%sk-ab-占位%'",
    )
    .get() as { n: number };
  assert.equal(bad.n, 0, '含密钥样式的块不入库');
  const clean = db
    .prepare("SELECT COUNT(*) AS n FROM ai_workbench_knowledge_chunks WHERE doc_path = 'AGENTS.md'")
    .get() as { n: number };
  assert.ok(clean.n >= 1, '干净块正常入库');
});

test('AC-12/K4/K5/K6/K7：检索命中 / 未命中 / 未就绪 / 只查当前版本 / 转义与参数化', (t) => {
  const db = makeDb(t);
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-repo3-'));
  fs.mkdirSync(path.join(repoRoot, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'AGENTS.md'), 'x');
  fs.writeFileSync(path.join(repoRoot, 'docs', 'guide.md'), 'x');
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  // 未就绪：空表
  const notReady = searchKnowledge(db, '配置');
  assert.equal(notReady.ready, false);
  assert.equal(notReady.hits.length, 0);

  const report = buildKnowledge(db, repoRoot, DOCS, 1000);
  assert.equal(report.ready, true);
  const hit = searchKnowledge(db, '到期');
  assert.equal(hit.ready, true);
  assert.ok(hit.hits.length >= 1);
  assert.ok(hit.hits.length <= 5);
  assert.equal(hit.hits[0].docPath, 'docs/guide.md');
  assert.ok(hit.hits[0].snippet.includes('占位'));
  assert.equal(hit.hits[0].version, KNOWLEDGE_VERSION);
  const miss = searchKnowledge(db, '完全不存在的词汇xyz');
  assert.equal(miss.ready, true);
  assert.equal(miss.hits.length, 0);
  // 上一版本块不返回（只查当前版本）
  db.prepare(
    "UPDATE ai_workbench_knowledge_chunks SET doc_version = '0.0.1' WHERE doc_path = 'docs/guide.md'",
  ).run();
  assert.equal(searchKnowledge(db, '到期').hits.length, 0, '只命中当前版本');
  // SQL 元字符不报错（参数化 + LIKE 转义）
  for (const query of ['%', '_', "' OR 1=1 --", '\\', '%%%']) {
    const result = searchKnowledge(db, query);
    assert.equal(typeof result.ready, 'boolean');
  }
  // 超长查询截断（服务层上限 200 字符），不抛错
  const long = searchKnowledge(db, '配'.repeat(5000));
  assert.equal(typeof long.ready, 'boolean');
});

test('AC-12/K8 路径收窄：loadKnowledgeDocs 只包含允许根与 docs 现行文档（排除 archive）', (t) => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-repo4-'));
  fs.mkdirSync(path.join(repoRoot, 'docs', 'archive'), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'docs', 'live.md'), '# 现行\n## 一\n内容');
  fs.writeFileSync(path.join(repoRoot, 'docs', 'archive', 'gone.md'), '# 归档\n## 一\n内容');
  fs.writeFileSync(path.join(repoRoot, 'AGENTS.md'), '# 根\n## 一\n内容');
  fs.writeFileSync(path.join(repoRoot, 'secret.txt'), '不应读取');
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const docs = loadKnowledgeDocs(repoRoot);
  const paths = docs.map((doc) => doc.docPath).sort();
  assert.ok(paths.includes('AGENTS.md'));
  assert.ok(paths.includes('docs/live.md'));
  assert.equal(
    paths.some((item) => item.startsWith('docs/archive/')),
    false,
  );
  assert.equal(paths.includes('secret.txt'), false);
  // 伪造越界路径拒绝入库
  const db = makeDb(t);
  const warnings: string[] = [];
  buildKnowledge(
    db,
    repoRoot,
    [
      { docPath: '../outside.md', text: 'x' },
      { docPath: '/etc/passwd', text: 'x' },
    ],
    1,
    (m) => warnings.push(m),
  );
  assert.ok(warnings.length >= 2, '越界路径被拒绝');
});
