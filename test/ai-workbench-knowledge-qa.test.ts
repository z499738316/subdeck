/*
 * 知识问答与来源边界（AC-14，Phase 4 批 5）：
 * - 来源 = 三根文档 + docs 下全部 md（仅排除 docs/archive/，不使用 README current 标记）；
 * - 当前版本隔离 / 未就绪固定文案 / 归档排除 / 凭据块拒绝 / 工具信封三层词表；
 * - 六角色终值与自定义角色可选 search_knowledge（角色策略校验见 role-management）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  KNOWLEDGE_VERSION,
  buildKnowledge,
  loadKnowledgeDocs,
  searchKnowledge,
} from '../src/modules/ai-workbench/knowledge/builder.js';
import { createKnowledgeService } from '../src/modules/ai-workbench/knowledge/service.js';
import { buildToolResultEnvelope } from '../src/modules/ai-workbench/runtime/prompts.js';
import { CREDENTIAL_PATTERN } from '../src/modules/ai-workbench/knowledge/builder.js';
import type { PlatformDatabase } from '../src/types/db.js';

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-p4b5-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

test('AC-14：真实文档来源 = 三根文档 + docs/**/*.md（排除 docs/archive/**），不使用 README current 标记', () => {
  const docs = loadKnowledgeDocs(process.cwd());
  const paths = docs.map((doc) => doc.docPath);
  for (const root of ['AGENTS.md', 'DESIGN.md', 'README.md']) {
    assert.ok(paths.includes(root), `包含根文档 ${root}`);
  }
  assert.ok(paths.some((docPath) => docPath.startsWith('docs/') && docPath.endsWith('.md')));
  assert.equal(
    paths.some((docPath) => docPath.startsWith('docs/archive/')),
    false,
  );
  // 代码事实：docs/** 全量（含非 docs/README current 标记文档，如 api-reference.md、docs/en/*）。
  const allDocsMd = fs
    .readdirSync(path.join(process.cwd(), 'docs'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith('.md') && !rel.startsWith('archive/'))
    .map((rel) => `docs/${rel}`)
    .sort();
  const loadedDocsMd = paths.filter((docPath) => docPath.startsWith('docs/')).sort();
  assert.deepEqual(loadedDocsMd, allDocsMd, 'docs/**/*.md 全量入库（仅排除 archive）');
  assert.ok(paths.includes('docs/api-reference.md') || paths.includes('docs/usage.md'));
  for (const docPath of paths) {
    assert.equal(path.isAbsolute(docPath), false, 'docPath 为仓库相对路径');
  }
});

function assertStoredKnowledge(
  db: PlatformDatabase,
  report: { ready: boolean },
  warnings: string[],
): void {
  assert.equal(report.ready, true);
  assert.ok(warnings.some((message) => message.includes('拒绝入库')));
  const sources = db
    .prepare('SELECT DISTINCT doc_path FROM ai_workbench_knowledge_chunks ORDER BY doc_path')
    .all() as Array<{ doc_path: string }>;
  assert.deepEqual(
    sources.map((row) => row.doc_path),
    ['AGENTS.md', 'docs/extra.md', 'docs/guide.md'],
    '归档与凭据块不入库',
  );
  const bad = db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_knowledge_chunks WHERE content LIKE '%sk-abcd1234%'",
    )
    .get() as { n: number };
  assert.equal(Number(bad.n), 0);
  assert.ok(CREDENTIAL_PATTERN.test('sk-abcd'), '凭据样式正则从 builder 导出复用');
}

function assertKnowledgeSearchAndEnvelope(
  db: PlatformDatabase,
  repoRoot: string,
  docs: Parameters<typeof buildKnowledge>[2],
): void {
  // 当前版本命中；旧版本块不命中。
  const hit = searchKnowledge(db, 'TTL');
  assert.equal(hit.ready, true);
  assert.ok(hit.hits.length > 0);
  assert.ok(['AGENTS.md', 'docs/guide.md'].includes(hit.hits[0].docPath));
  assert.equal(hit.hits[0].version, KNOWLEDGE_VERSION);
  db.prepare("UPDATE ai_workbench_knowledge_chunks SET doc_version = '0.0.1'").run();
  assert.equal(searchKnowledge(db, 'TTL').hits.length, 0, '只查当前版本，不回退旧版本');
  // 清空当前版本 → 服务层固定文案「知识库准备中」。
  db.prepare('DELETE FROM ai_workbench_knowledge_chunks').run();
  const service = createKnowledgeService({ db, repoRoot, docs });
  const notReady = service.search('TTL');
  assert.equal(notReady.ready, false);
  assert.equal(notReady.message, '知识库准备中');
  assert.deepEqual(notReady.hits, []);
  // 重建后经真实工具信封交付（trust=untrusted，键集合封闭，不含绝对路径）。
  buildKnowledge(db, repoRoot, docs, 2000);
  const ready = service.search('配置');
  assert.equal(ready.ready, true);
  assert.ok(ready.hits.length > 0);
  const envelope = buildToolResultEnvelope({ seq: 1, tool: 'search_knowledge', result: ready });
  assert.ok(envelope, '真实信封可交付');
  assert.equal(envelope?.envelope.trust, 'untrusted');
  const decoded = JSON.parse(envelope?.envelope.content as string) as {
    ready: boolean;
    hits: Array<Record<string, unknown>>;
  };
  assert.equal(decoded.ready, true);
  assert.deepEqual(Object.keys(decoded.hits[0]).sort(), ['docPath', 'snippet', 'title', 'version']);
  assert.equal(JSON.stringify(envelope?.envelope).includes(repoRoot), false, '不含仓库绝对路径');
  assert.equal(
    buildToolResultEnvelope({
      seq: 2,
      tool: 'search_knowledge',
      result: { hits: [{ snippet: '示例 sk-abcd1234 不应交付' }] },
    }),
    undefined,
    '凭据注入信封失败关闭',
  );
}

test('AC-14：当前版本隔离 / 未就绪固定文案 / 归档排除 / 凭据块拒绝 / 信封三层词表', (t) => {
  const db = makeDb(t);
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-p4b5-repo-'));
  fs.mkdirSync(path.join(repoRoot, 'docs', 'archive'), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'AGENTS.md'), 'x');
  fs.writeFileSync(path.join(repoRoot, 'docs', 'guide.md'), 'x');
  fs.writeFileSync(path.join(repoRoot, 'docs', 'extra.md'), 'x');
  fs.writeFileSync(path.join(repoRoot, 'docs', 'archive', 'old.md'), 'x');
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const docs = [
    { docPath: 'AGENTS.md', text: '# 项目\n## 口径\n订阅 TTL 由设置页保留天数决定。' },
    { docPath: 'docs/extra.md', text: '# 额外\n## 一\n说明一\n## 二\n说明二\n## 三\n说明三' },
    { docPath: 'docs/guide.md', text: '# 指南\n## 配置\n在设置页修改订阅 TTL。' },
    { docPath: 'docs/archive/old.md', text: '# 归档\n## 旧版\n旧版 TTL 写死在代码里。' },
    { docPath: 'docs/bad.md', text: '# 坏\n## 密钥\n示例 sk-abcd1234 不得入库。' },
  ];
  const warnings: string[] = [];
  const report = buildKnowledge(db, repoRoot, docs, 1000, (message) => warnings.push(message));
  assertStoredKnowledge(db, report, warnings);
  assertKnowledgeSearchAndEnvelope(db, repoRoot, docs);
});
