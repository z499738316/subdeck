// AC-02 资源直链停用：rules/tvbox/booksource/opml/raw 的旧资源路径 GET/HEAD、
// 带/不带旧 token、启用/停用全部 404（no-store、无 ETag/重定向/401/403），
// 未知 slug 与旧 slug 响应一致；聚合的同类路径仍正常发布（内容级合并）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';
import type { PlatformDatabase } from '../src/types/db.js';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { seedMigratedAccessKey } from './helpers/b3b-seed.ts';

const LEGACY_TOKEN = 'r3-legacy-resource-token';
let instance: Awaited<ReturnType<typeof startSyntheticInstance>> | null = null;
let db: PlatformDatabase | null = null;

type LegacyResourceInput = {
  slug: string;
  name: string;
  kind: string;
  ruleType?: string;
  behavior?: string;
  format?: string;
  content?: string;
  enabled?: number;
};
type LegacyAggregateInput = {
  slug: string;
  name: string;
  kind: string;
  config?: unknown;
  ruleIds?: number[];
  accessToken?: string;
  enabled?: number;
};
type LegacyFixtures = {
  ruleEnabled: number;
  ruleDisabled: number;
  replaceId: number;
  tocId: number;
  tvboxId: number;
  bookId: number;
  opmlId: number;
  rawId: number;
  opmlContent: string;
  rawContent: string;
};
type PublicResponse = {
  status: number;
  headers: Record<string, string>;
  text: string;
  buffer: Buffer;
  body: unknown;
};

function now() {
  return new Date().toISOString();
}

function insertLegacyResource({
  slug,
  name,
  kind,
  ruleType = '',
  behavior = 'classical',
  format = 'text',
  content = '',
  enabled = 1,
}: LegacyResourceInput) {
  const stamp = now();
  const result = getDb()
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, rule_type, behavior, format, interval, description, content,
         enabled, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 86400, '', ?, ?, 1, ?, ?)`,
    )
    .run(slug, name, kind, ruleType, behavior, format, content, enabled, stamp, stamp);
  return Number(result.lastInsertRowid);
}

function insertAggregateRow({
  slug,
  name,
  kind,
  config = {},
  ruleIds = [],
  accessToken = '',
  enabled = 1,
}: LegacyAggregateInput) {
  const stamp = now();
  const result = getDb()
    .prepare(
      `INSERT INTO aggregates
      (slug, name, kind, collection, config, rule_ids, rule_policies, options,
       access_token, access_keys_migrated, enabled, hidden, revision, created_at, updated_at)
     VALUES (?, ?, ?, '', ?, ?, '{}', '{}', ?, 1, ?, 0, 1, ?, ?)`,
    )
    .run(
      slug,
      name,
      kind,
      JSON.stringify(config),
      JSON.stringify(ruleIds),
      null,
      enabled,
      stamp,
      stamp,
    );
  const id = Number(result.lastInsertRowid);
  if (accessToken) {
    const dataDir = path.dirname(getInstance().dbPath);
    const key = fs.readFileSync(path.join(dataDir, 'secret.key'));
    seedMigratedAccessKey(getDb(), key, id, accessToken);
  }
  return id;
}

async function publicRequest(
  pathname: string,
  { method = 'GET', headers = {} }: { method?: string; headers?: Record<string, string> } = {},
): Promise<PublicResponse> {
  return getInstance().request(pathname, { method, auth: false, headers });
}

function expectNotFound(
  response: PublicResponse,
  label: string,
  { head = false }: { head?: boolean } = {},
) {
  assert.equal(response.status, 404, `${label}: ${response.text}`);
  if (head) assert.equal(response.text, '', `${label} HEAD 无 body`);
  else assert.equal(response.text, 'Not Found', label);
  assert.equal(response.headers['cache-control'], 'no-store', `${label} no-store`);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', label);

  assert.equal(response.headers['last-modified'], undefined, `${label} 无 Last-Modified`);
  assert.equal(response.headers.location, undefined, `${label} 无重定向`);
  assert.equal(response.headers['www-authenticate'], undefined, label);
  assert.ok(![301, 302, 401, 403].includes(response.status), label);
}

async function expectPathNotFound(pathname: string, label: string) {
  expectNotFound(await publicRequest(pathname), label);
  expectNotFound(
    await publicRequest(pathname, { headers: { 'if-none-match': '*' } }),
    `${label} If-None-Match`,
  );
  expectNotFound(await publicRequest(pathname, { method: 'HEAD' }), `${label} HEAD`, {
    head: true,
  });
}

let fixtures: LegacyFixtures | null = null;

// 批次 10j：模块级夹具在 before 装配；访问器给出非空视图（未初始化即失败）。
function getInstance(): Awaited<ReturnType<typeof startSyntheticInstance>> {
  assert.ok(instance, 'instance 未启动');
  return instance;
}

function getDb(): PlatformDatabase {
  assert.ok(db, 'db 未打开');
  return db;
}

function getFixtures(): LegacyFixtures {
  assert.ok(fixtures, 'fixtures 未初始化');
  return fixtures;
}

function insertLegacyRuleResources() {
  const item = (slug: string, name: string, ruleType: string, content: string, enabled = 1) =>
    insertLegacyResource({ slug, name, kind: 'rules', ruleType, content, enabled });
  return {
    ruleEnabled: item(
      'r3-legacy-rule',
      '旧代理规则',
      'proxy',
      'DOMAIN-SUFFIX,legacy-rule.example,REJECT\n',
    ),
    ruleDisabled: item(
      'r3-legacy-rule-off',
      '旧代理规则停用',
      'proxy',
      'DOMAIN-SUFFIX,legacy-rule.example,REJECT\n',
      0,
    ),
    replaceId: item(
      'r3-legacy-replace',
      '旧净化规则',
      'replace',
      JSON.stringify([{ id: 1, name: '旧净化', pattern: '\\s+ad\\s+', replacement: '' }]),
    ),
    tocId: item(
      'r3-legacy-toc',
      '旧目录规则',
      'toc',
      JSON.stringify([{ id: 2, name: '旧目录', rule: '第\\S+章' }]),
    ),
  };
}

function insertLegacyContentResources() {
  const tvboxContent = JSON.stringify({
    sites: [{ key: 'legacy', name: '旧站点', type: 0, api: 'https://legacy-tvbox.example/api' }],
    lives: [],
  });
  const bookContent = JSON.stringify([
    { bookSourceName: '旧书源', bookSourceUrl: 'https://legacy-book.example', enabled: true },
  ]);
  const opmlContent = JSON.stringify({
    version: 1,
    title: '旧 OPML',
    feeds: [{ title: '旧 Feed', xmlUrl: 'https://legacy-opml.example/feed.xml' }],
  });
  return {
    tvboxId: insertLegacyResource({
      slug: 'r3-legacy-tvbox',
      name: '旧 TVBox 源',
      kind: 'tvbox_json',
      format: 'json',
      content: tvboxContent,
    }),
    bookId: insertLegacyResource({
      slug: 'r3-legacy-book',
      name: '旧书源',
      kind: 'legado_book_source',
      content: bookContent,
    }),
    opmlId: insertLegacyResource({
      slug: 'r3-legacy-opml',
      name: '旧 OPML',
      kind: 'opml',
      content: opmlContent,
    }),
    rawId: insertLegacyResource({
      slug: 'r3-legacy-raw',
      name: '旧 raw',
      kind: 'raw',
      content: 'legacy raw body\n',
    }),
    opmlContent,
    rawContent: 'legacy raw body\n',
  };
}

test.before(async () => {
  instance = await startSyntheticInstance({ preload: false });
  await getInstance().login();
  db = new Database(getInstance().dbPath);
  getDb().exec('PRAGMA busy_timeout = 5000');
  getDb().exec('PRAGMA journal_mode = WAL');
  fixtures = { ...insertLegacyRuleResources(), ...insertLegacyContentResources() };
});

test.after(async () => {
  try {
    db?.close();
  } catch {
    /* ignore */
  }
  if (instance) await getInstance().dispose();
});

test('rules proxy/replace/toc 旧资源路径：GET/HEAD/旧 token/启停全部 404', async () => {
  const paths = [
    `/rules/proxy/r3-legacy-rule.list`,
    `/rules/proxy/r3-legacy-rule.sing-box.json`,
    `/rules/proxy/r3-legacy-rule.adguard.txt`,
    `/rules/proxy/r3-legacy-rule-off.list`,
    `/rules/proxy/r3-legacy-rule-off.sing-box.json`,
    `/rules/replacerule/r3-legacy-replace.json`,
    `/rules/tocrule/r3-legacy-toc.json`,
    // 历史形态（无类型段）同样不保留别名。
    `/rules/r3-legacy-rule.list`,
  ];
  for (const pathname of paths) {
    await expectPathNotFound(pathname, `${pathname} 匿名`);
    await expectPathNotFound(`${pathname}?token=${LEGACY_TOKEN}`, `${pathname} 旧 token`);
    await expectPathNotFound(`${pathname}?token=wrong-token`, `${pathname} 错误 token`);
  }
});

test('tvbox（含 format=single）/booksource/opml/raw 旧资源路径全部 404', async () => {
  const paths = [
    '/tvbox/r3-legacy-tvbox.json',
    '/tvbox/r3-legacy-tvbox.json?format=single',
    '/booksource/r3-legacy-book.json',
    '/opml/r3-legacy-opml.xml',
    '/raw/r3-legacy-raw.txt',
  ];
  for (const pathname of paths) {
    await expectPathNotFound(pathname, `${pathname} 匿名`);
    await expectPathNotFound(`${pathname}?token=${LEGACY_TOKEN}`, `${pathname} 旧 token`);
    await expectPathNotFound(`${pathname}?token=wrong-token`, `${pathname} 错误 token`);
  }
});

test('旧 slug 与未知 slug 的 404 响应一致（不泄露资源是否存在）', async () => {
  const pairs = [
    ['/rules/proxy/r3-legacy-rule.list', '/rules/proxy/r3-never-exists.list'],
    ['/tvbox/r3-legacy-tvbox.json', '/tvbox/r3-never-exists.json'],
    ['/booksource/r3-legacy-book.json', '/booksource/r3-never-exists.json'],
    ['/opml/r3-legacy-opml.xml', '/opml/r3-never-exists.xml'],
    ['/raw/r3-legacy-raw.txt', '/raw/r3-never-exists.txt'],
  ];
  for (const [legacy, unknown] of pairs) {
    const a = await publicRequest(legacy);
    const b = await publicRequest(unknown);
    assert.equal(a.status, b.status, legacy);
    assert.equal(a.text, b.text, legacy);
    assert.equal(a.headers['cache-control'], b.headers['cache-control'], legacy);
    assert.equal(a.headers['content-type'], b.headers['content-type'], legacy);
    assert.equal(a.headers.etag, b.headers.etag, legacy);
    assert.equal(a.headers['x-subdeck-mode'], b.headers['x-subdeck-mode'], legacy);
  }
});

async function assertRuleAggregateStillPublished() {
  insertAggregateRow({
    slug: 'r3-agg-rules',
    name: '规则聚合',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [getFixtures().ruleEnabled],
    accessToken: 'r3-agg-token-rules',
  });
  const rules = await publicRequest(
    `/rules/proxy/r3-agg-rules?token=${encodeURIComponent('r3-agg-token-rules')}`,
  );
  assert.equal(rules.status, 200, rules.text);
  assert.match(rules.text, /legacy-rule\.example/);
  assert.equal(rules.headers['x-subdeck-mode'], 'rules-aggregate');
  expectPathNotFound('/rules/proxy/r3-agg-rules', '规则聚合缺失 token');
  // 聚合存在时旧 .list 后缀仍被路径守卫拒绝。
  expectPathNotFound(
    `/rules/proxy/r3-agg-rules.list?token=${encodeURIComponent('r3-agg-token-rules')}`,
    '规则聚合旧 .list',
  );
}

async function assertTvboxAggregateStillPublished() {
  insertAggregateRow({
    slug: 'r3-agg-tvbox',
    name: 'TVBox 聚合',
    kind: 'tvbox',
    config: { sources: [], customResourceIds: [getFixtures().tvboxId] },
  });
  const single = await publicRequest('/tvbox/r3-agg-tvbox?format=single');
  assert.equal(single.status, 200, single.text);
  assert.ok(single.text.includes('legacy-tvbox.example'));
  const multi = await publicRequest('/tvbox/r3-agg-tvbox');
  assert.equal(multi.status, 200, multi.text);
  assert.ok(!multi.text.includes('/tvbox/r3-legacy-tvbox'));
  // 旧 .json 后缀即使聚合存在也 404。
  expectPathNotFound('/tvbox/r3-agg-tvbox.json', 'TVBox 聚合旧 .json');
  expectPathNotFound('/tvbox/r3-agg-tvbox.json?format=single', 'TVBox 单仓旧 .json');
}

async function assertBookAndFileAggregatesStillPublished() {
  insertAggregateRow({
    slug: 'r3-agg-book',
    name: '书源聚合',
    kind: 'book_source',
    config: { mode: 'selected', resourceIds: [getFixtures().bookId], healthFilter: 'all' },
  });
  const book = await publicRequest('/booksource/r3-agg-book');
  assert.equal(book.status, 200, book.text);
  assert.ok(book.text.includes('legacy-book.example'));
  expectPathNotFound('/booksource/r3-agg-book.json', '书源聚合旧 .json');

  insertAggregateRow({
    slug: 'r3-agg-file-opml',
    name: '文件聚合一',
    kind: 'file',
    config: { format: 'opml', resourceIds: [getFixtures().opmlId] },
  });
  const opml = await publicRequest('/opml/r3-agg-file-opml');
  assert.equal(opml.status, 200, opml.text);
  assert.ok(opml.text.includes('legacy-opml.example/feed.xml'));
  expectPathNotFound('/opml/r3-agg-file-opml.xml', 'OPML 聚合旧 .xml');
  insertAggregateRow({
    slug: 'r3-agg-file-raw',
    name: '文件聚合二',
    kind: 'file',
    config: { format: 'raw', resourceIds: [getFixtures().rawId] },
  });
  const raw = await publicRequest('/raw/r3-agg-file-raw');
  assert.equal(raw.status, 200, raw.text);
  assert.equal(raw.text, getFixtures().rawContent);
  expectPathNotFound('/raw/r3-agg-file-raw.txt', 'raw 聚合旧 .txt');
}

test('聚合同类路径仍 200：rules/tvbox/book/file（内容级合并，不回落资源）', async () => {
  await assertRuleAggregateStillPublished();
  await assertTvboxAggregateStillPublished();
  await assertBookAndFileAggregatesStillPublished();
  // 资源路径（含相同旧 token）仍 404，不受聚合存在影响。
  await expectPathNotFound(
    `/rules/proxy/r3-legacy-rule.list?token=${LEGACY_TOKEN}`,
    '聚合存在时旧资源仍 404',
  );
  await expectPathNotFound('/tvbox/r3-legacy-tvbox.json', '聚合存在时旧 TVBox 仍 404');
  await expectPathNotFound('/opml/r3-legacy-opml.xml', '聚合存在时旧 OPML 仍 404');
  await expectPathNotFound('/raw/r3-legacy-raw.txt', '聚合存在时旧 raw 仍 404');
});

async function assertShadowRuleAggregate() {
  const ruleId = insertLegacyResource({
    slug: 'r3-shadow-rule',
    name: '同名规则资源',
    kind: 'rules',
    ruleType: 'proxy',
    content: 'DOMAIN-SUFFIX,shadow.rule.resource,REJECT\n',
  });
  insertAggregateRow({
    slug: 'r3-shadow-rule',
    name: '同名规则聚合',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [ruleId],
  });
  const rule = await publicRequest('/rules/proxy/r3-shadow-rule');
  assert.equal(rule.status, 200, rule.text);
  assert.match(rule.text, /shadow\.rule\.resource/);
  assert.equal(rule.headers['x-subdeck-mode'], 'rules-aggregate');
  await expectPathNotFound('/rules/proxy/r3-shadow-rule.list', '同名规则聚合旧 .list');
}

async function assertShadowRawAggregate() {
  const rawId = insertLegacyResource({
    slug: 'r3-shadow-raw',
    name: '同名 raw 资源',
    kind: 'raw',
    content: 'shadow raw resource\n',
  });
  insertAggregateRow({
    slug: 'r3-shadow-raw',
    name: '同名 raw 聚合',
    kind: 'file',
    config: { format: 'raw', resourceIds: [rawId] },
  });
  const raw = await publicRequest('/raw/r3-shadow-raw');
  assert.equal(raw.status, 200, raw.text);
  assert.equal(raw.text, 'shadow raw resource\n');
  assert.equal(raw.headers['x-subdeck-mode'], 'file-aggregate');
  await expectPathNotFound('/raw/r3-shadow-raw.txt', '同名文件聚合旧 .txt');
}

test('历史同名冲突只查聚合：规则与文件同名 slug 命中聚合而非资源', async () => {
  await assertShadowRuleAggregate();
  await assertShadowRawAggregate();
});
