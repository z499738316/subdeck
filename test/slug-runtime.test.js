import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * 生产收敛的运行时验证：资源/聚合/AI/MCP/TVBox/家庭状态页都必须走
 * src/shared/slug.js 唯一内核，不再有本地 slugify、时间戳或随机回退。
 * 使用临时 DATA_DIR 与真实 db.js（不启动 server.js、不连生产库）。
 */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-slug-runtime-'));
process.env.DATA_DIR = dataDir;
process.env.ADMIN_PASSWORD = '';

const { db, findResourceBySlug, insertResource } = await import('../src/db.js');
const { allocateResourceSlug, normalizeResourceInput, resourceSlugTaken } =
  await import('../src/resources.js');
const { findAggregateBySlug, insertAggregate, normalizeAggregateInput } =
  await import('../src/aggregates.js');
const { normalizeNewResource } = await import('../src/modules/ai-assistant/result.js');
const { toolProposeCreateResource } = await import('../src/modules/ai-tools/tools/admin.js');
const { createResourceCrudHandlers } = await import('../src/modules/resources/crud.js');
const { buildTvboxConfig } = await import('../src/tvbox.js');
const { getFamilyStatusPageConfig, STATUS_PAGE_DEFAULT_SLUG, updateFamilyStatusPage } =
  await import('../src/family.js');
const {
  aggregationSlugExists,
  createAggregationServer,
  createMcpAggregation,
  createMcpServer,
  validateMcpSlug,
} = await import('../src/mcp.js');

const originalFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const SLUG_ERROR = '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符';

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function resourceInput(overrides = {}) {
  const result = normalizeResourceInput({
    name: 'Runtime Source',
    kind: 'raw',
    content: 'hello',
    ...overrides,
  });
  assert.deepEqual(result.errors, [], `资源输入不应报错: ${result.errors.join('; ')}`);
  return result.value;
}

function aggregateInput(overrides = {}) {
  const result = normalizeAggregateInput({
    name: 'Runtime Aggregate',
    kind: 'substore',
    subscriptions: ['测试订阅'],
    ...overrides,
  });
  assert.deepEqual(result.errors, [], `聚合输入不应报错: ${result.errors.join('; ')}`);
  return result.value;
}

function createDuplicateHandler() {
  const responses = [];
  const handlers = createResourceCrudHandlers({
    sendJson(res, status, body) {
      responses.push({ status, body });
    },
    sendError(res, status, body) {
      responses.push({ status, body });
    },
    readJson: async () => ({}),
    audit() {},
    assertResourceSlugAvailable() {},
  });
  return { handlers, responses };
}

/* ------------------------------ 资源 ------------------------------ */

test('资源：未提交 slug 统一随机生成 <prefix>-<8 位 base36>', () => {
  const english = resourceInput({ name: 'Hello Resource' });
  assert.match(english.slug, /^raw-[a-z0-9]{8}$/);
  assert.notEqual(english.slug, 'hello-resource');

  const cases = [
    { kind: 'rules', ruleType: 'toc', prefix: 'rules-toc' },
    { kind: 'rules', ruleType: 'replace', prefix: 'rules-replace' },
    { kind: 'rules', ruleType: 'proxy', prefix: 'rules' },
    { kind: 'tvbox_json', prefix: 'tvbox' },
    { kind: 'legado_book_source', prefix: 'booksrc' },
    { kind: 'opml', prefix: 'opml' },
    { kind: 'raw', prefix: 'raw' },
  ];
  for (const { kind, ruleType, prefix } of cases) {
    // 中文名与英文名一样随机，不再使用名称或自增 id。
    const value = resourceInput({ name: '纯中文名称', kind, ruleType, content: '' });
    assert.match(value.slug, new RegExp(`^${prefix}-[a-z0-9]{8}$`), kind);
  }
});

test('资源：显式非法、保留字、超长 slug 被拒绝', () => {
  const invalidSlugs = [
    'Bad Slug',
    'api',
    'subdeck',
    'favicon.ico',
    'a'.repeat(57),
    '-lead',
    'tail-',
  ];
  for (const slug of invalidSlugs) {
    const result = normalizeResourceInput({ name: '显式资源', kind: 'raw', slug, content: 'x' });
    assert.ok(result.errors.includes(SLUG_ERROR), `未拒绝 slug: ${slug}`);
  }
  const ok = normalizeResourceInput({
    name: '合法资源',
    kind: 'raw',
    slug: 'a'.repeat(56),
    content: 'x',
  });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.value.slug, 'a'.repeat(56));
});

test('资源：更新未提交 slug 时沿用 existing.slug', () => {
  const existing = insertResource(resourceInput({ name: 'Keep Name', slug: 'keep-slug' }));
  const updated = normalizeResourceInput({ name: 'Renamed', content: 'next' }, existing);
  assert.deepEqual(updated.errors, []);
  assert.equal(updated.value.slug, 'keep-slug');
});

test('资源与聚合共享命名空间：随机候选避开已占用 slug', () => {
  const aggregate = insertAggregate(
    aggregateInput({ name: 'Shared Namespace', slug: 'shared-namespace' }),
  );
  assert.equal(aggregate.slug, 'shared-namespace');
  assert.equal(findAggregateBySlug('shared-namespace').id, aggregate.id);
  assert.equal(resourceSlugTaken('shared-namespace'), true);

  // 注入重复候选：第一个已被占用，必须重试第二个而不是追加 -2。
  insertResource(resourceInput({ name: 'Blocker', slug: 'raw-aaaaaaaa', content: 'x' }));
  const suffixes = ['aaaaaaaa', 'bbbbbbbb'];
  let index = 0;
  const slug = allocateResourceSlug({ kind: 'raw', randomSuffix: () => suffixes[index++] });
  assert.equal(slug, 'raw-bbbbbbbb');
  assert.equal(index, 2);
});

test('资源：复制生成随机 slug，不再沿用 <slug>-copy', async () => {
  const existing = insertResource(
    resourceInput({ name: 'Dup Source', slug: 'dup-source', content: 'original' }),
  );
  const { handlers, responses } = createDuplicateHandler();
  await handlers.handleDuplicateResource({}, {}, { params: [String(existing.id)] });
  assert.equal(responses.length, 1);
  assert.equal(responses[0].status, 201);
  assert.equal(responses[0].body.resource.name, 'Dup Source 副本');
  assert.match(responses[0].body.resource.slug, /^raw-[a-z0-9]{8}$/);
  assert.notEqual(responses[0].body.resource.slug, 'dup-source-copy');
  assert.equal(
    findResourceBySlug(responses[0].body.resource.slug).id,
    responses[0].body.resource.id,
  );
});

/* ------------------------------ 聚合 ------------------------------ */

test('聚合：未提交 slug 统一随机，前缀随 kind/ruleType', () => {
  const english = aggregateInput({ name: 'Hello Sub' });
  assert.match(english.slug, /^sub-[a-z0-9]{8}$/);
  assert.notEqual(english.slug, 'hello-sub');

  const chinese = aggregateInput({ name: '中文聚合' });
  assert.match(chinese.slug, /^sub-[a-z0-9]{8}$/);

  const replaceRule = insertResource(
    resourceInput({ name: 'Replace Rules', kind: 'rules', ruleType: 'replace', content: '' }),
  );
  const rulesReplace = aggregateInput({
    name: '中文规则聚合',
    kind: 'rules',
    config: { ruleType: 'replace' },
    ruleIds: [replaceRule.id],
  });
  assert.match(rulesReplace.slug, /^rules-replace-[a-z0-9]{8}$/);
});

test('聚合：显式非法/保留字 slug 报错，更新沿用 existing.slug', () => {
  for (const slug of ['Bad Slug', 'api', 'a'.repeat(57)]) {
    const result = normalizeAggregateInput({
      name: '显式聚合',
      kind: 'substore',
      subscriptions: ['测试订阅'],
      slug,
    });
    assert.ok(result.errors.includes(SLUG_ERROR), `未拒绝 slug: ${slug}`);
  }

  const existing = insertAggregate(
    aggregateInput({ name: 'Agg Keep', subscriptions: ['测试订阅'], slug: 'agg-keep' }),
  );
  const updated = normalizeAggregateInput(
    { name: 'Agg Renamed', subscriptions: ['测试订阅'] },
    existing,
  );
  assert.deepEqual(updated.errors, []);
  assert.equal(updated.value.slug, 'agg-keep');
});

/* ---------------------------- AI 助手/工具 ---------------------------- */

test('AI 助手：未提交 slug 随机，显式 slug 原样保留且冲突 409', () => {
  const first = normalizeNewResource({ name: 'AI Hello', kind: 'raw', content: 'x' });
  assert.match(first.slug, /^raw-[a-z0-9]{8}$/);

  const explicit = normalizeNewResource({
    name: 'AI Explicit',
    kind: 'raw',
    slug: 'ai-explicit',
    content: 'x',
  });
  assert.equal(explicit.slug, 'ai-explicit');
  insertResource(resourceInput({ name: 'AI Explicit', slug: explicit.slug, content: 'x' }));

  assert.throws(
    () =>
      normalizeNewResource({
        name: 'AI Conflict',
        kind: 'raw',
        slug: 'ai-explicit',
        content: 'x',
      }),
    (error) => error.status === 409 && error.message === '该公开链接已被使用',
  );

  // 聚合占用的 slug 也返回 409，且提示来源。
  insertAggregate(aggregateInput({ name: 'Agg Takes Slug', slug: 'ai-taken-by-agg' }));
  assert.throws(
    () =>
      normalizeNewResource({
        name: 'AI Aggregate Conflict',
        kind: 'raw',
        slug: 'ai-taken-by-agg',
        content: 'x',
      }),
    (error) => error.status === 409 && error.message === '该公开链接已被同名聚合使用',
  );

  // 显式提交但语法非法/保留字：400，不再静默回退随机。
  for (const slug of ['api', 'Bad Slug']) {
    assert.throws(
      () => normalizeNewResource({ name: 'AI Invalid', kind: 'raw', slug, content: 'x' }),
      (error) => error.status === 400 && error.message === SLUG_ERROR,
    );
  }
});

test('AI 工具：创建提案随机 slug，显式冲突 409', () => {
  const ctx = { actions: [] };
  const args = { name: 'Proposal Same Name', kind: 'raw', content: 'x' };
  const first = toolProposeCreateResource(args, ctx);
  const second = toolProposeCreateResource(args, ctx);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(ctx.actions.length, 2);
  assert.match(first.resource.slug, /^raw-[a-z0-9]{8}$/);
  assert.match(second.resource.slug, /^raw-[a-z0-9]{8}$/);
  assert.notEqual(first.resource.slug, second.resource.slug);

  const submitted = toolProposeCreateResource(
    { name: 'Proposal Third', kind: 'raw', slug: 'proposal-explicit', content: 'x' },
    ctx,
  );
  assert.equal(submitted.ok, true);
  assert.equal(submitted.resource.slug, 'proposal-explicit');

  assert.throws(
    () =>
      toolProposeCreateResource(
        { name: 'Proposal Dup', kind: 'raw', slug: 'proposal-explicit', content: 'x' },
        ctx,
      ),
    (error) => error.status === 409 && error.message === '该公开链接已被使用',
  );
  assert.throws(
    () =>
      toolProposeCreateResource(
        { name: 'Proposal Reserved', kind: 'raw', slug: 'api', content: 'x' },
        ctx,
      ),
    (error) => error.status === 400 && error.message === SLUG_ERROR,
  );
});

/* ------------------------------- MCP ------------------------------- */

test('MCP：validateMcpSlug 保留四类原因且上限为 56', () => {
  assert.equal(validateMcpSlug('').reason, 'empty');
  assert.equal(validateMcpSlug('a'.repeat(57)).reason, 'too_long');
  assert.equal(validateMcpSlug('Bad').reason, 'format');
  assert.equal(validateMcpSlug('api').reason, 'reserved');
  assert.equal(validateMcpSlug('favicon.ico').reason, 'format');
  assert.deepEqual(validateMcpSlug('  good-slug  '), { ok: true, value: 'good-slug' });
  assert.deepEqual(validateMcpSlug('a'.repeat(56)), { ok: true, value: 'a'.repeat(56) });
});

test('MCP：资源/聚合/成员三层各自前缀，保留字名称回退', () => {
  const server = createMcpServer({ name: '中文 MCP', transport: 'stdio', command: 'node' });
  assert.equal(server.slug, `mcp-${server.id}`);
  const reservedName = createMcpServer({ name: 'api', transport: 'stdio', command: 'node' });
  assert.equal(reservedName.slug, `mcp-${reservedName.id}`);

  const aggregation = createMcpAggregation({ name: '中文聚合' });
  assert.equal(aggregation.slug, `mcp-agg-${aggregation.id}`);
  assert.equal(aggregationSlugExists(aggregation.slug), true);

  const member = createAggregationServer(aggregation.id, {
    name: '中文成员',
    transport: 'stdio',
    command: 'node',
  });
  assert.equal(member.slug, `mcp-${member.id}`);
});

test('MCP：成员命名空间按聚合隔离，不同聚合可出现相同 slug', () => {
  const agg1 = createMcpAggregation({ name: '隔离聚合 A' });
  const agg2 = createMcpAggregation({ name: '隔离聚合 B' });
  const member1 = createAggregationServer(agg1.id, {
    name: '成员甲',
    transport: 'stdio',
    command: 'node',
  });
  const member2 = createAggregationServer(agg2.id, {
    name: '成员乙',
    transport: 'stdio',
    command: 'node',
  });
  assert.equal(member1.slug, 'mcp-1');
  assert.equal(member2.slug, 'mcp-1');
  assert.equal(member1.aggregationId, agg1.id);
  assert.equal(member2.aggregationId, agg2.id);
});

test('MCP：显式非法/保留/超长 slug 与重复 slug 在入口拒绝', () => {
  const base = { name: '显式 MCP', transport: 'stdio', command: 'node' };
  const invalidCases = [
    ['Bad', 'invalid_slug'],
    ['api', 'reserved_slug'],
    ['a'.repeat(57), 'invalid_slug'],
  ];
  for (const [slug, code] of invalidCases) {
    assert.throws(
      () => createMcpServer({ ...base, slug }),
      (error) => error.status === 400 && error.extra?.code === code,
      `未拒绝 MCP slug: ${slug}`,
    );
  }

  const existing = createMcpServer(base);
  assert.throws(
    () => createMcpServer({ ...base, slug: existing.slug }),
    (error) => error.status === 409 && error.extra?.code === 'slug_conflict',
  );
  assert.throws(
    () => createMcpAggregation({ name: '显式聚合', slug: 'api' }),
    (error) => error.status === 400 && error.extra?.code === 'reserved_slug',
  );
});

/* ------------------------------ TVBox ------------------------------ */

test('TVBox：同名源渲染 slug 冲突从 -2 起，仅影响本次渲染', async () => {
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value.includes('/a.json')) {
      return jsonResponse({
        sites: [{ key: 'k', name: 'A 线路', type: 1, api: 'http://a.example/api' }],
      });
    }
    if (value.includes('/b.json')) {
      return jsonResponse({
        sites: [{ key: 'k', name: 'B 线路', type: 1, api: 'http://b.example/api' }],
      });
    }
    return new Response('not found', { status: 404 });
  };

  const result = await buildTvboxConfig({
    sources: [
      { name: 'Same Name', url: 'https://1.1.1.1/a.json' },
      { name: 'Same Name', url: 'https://8.8.8.8/b.json' },
    ],
  });
  const keys = result.config.sites.map((site) => site.key);
  assert.equal(keys.length, 2);
  assert.deepEqual(keys.sort(), ['k', 'k__same-name-2']);
  assert.equal(result.stats.keyCollisionsRenamed, 1);
});

/* --------------------------- 家庭状态页 --------------------------- */

test('家庭状态页：默认值、合法值幂等与禁用空值分支', () => {
  assert.equal(STATUS_PAGE_DEFAULT_SLUG, 'status');
  assert.equal(getFamilyStatusPageConfig().slug, '');

  // 未启用且未提交 slug：保持空路径。
  const disabledEmpty = updateFamilyStatusPage({ enabled: false });
  assert.equal(disabledEmpty.config.slug, '');
  assert.equal(disabledEmpty.config.publicPath, '');

  // 启用但未提交 slug：回退默认 status。
  const enabledDefault = updateFamilyStatusPage({ enabled: true });
  assert.equal(enabledDefault.config.slug, 'status');
  assert.equal(enabledDefault.config.publicPath, '/status/status');

  // 停用但沿用现有 slug：不清空已有路径。
  const disabledKeep = updateFamilyStatusPage({ enabled: false });
  assert.equal(disabledKeep.config.slug, 'status');

  // 停用且显式提交空 slug：保持空，不继续暴露地址。
  const explicitEmpty = updateFamilyStatusPage({ enabled: false, slug: '' });
  assert.equal(explicitEmpty.config.slug, '');

  // 合法值原样保留且幂等。
  const valid = updateFamilyStatusPage({ slug: 'my-status' });
  assert.equal(valid.config.slug, 'my-status');
  const again = updateFamilyStatusPage({ slug: 'my-status' });
  assert.equal(again.config.slug, 'my-status');
  assert.equal(again.config.publicPath, '/status/my-status');

  // 保留字显式提交：400，不写入。
  const before = getFamilyStatusPageConfig().slug;
  assert.throws(
    () => updateFamilyStatusPage({ slug: 'api' }),
    (error) =>
      error.status === 400 &&
      error.message === '状态页路径只能包含小写字母、数字和短横线，且不超过 56 个字符',
  );
  assert.equal(getFamilyStatusPageConfig().slug, before);

  // 大写/点/下划线/超长：400，不写入。
  for (const slug of ['My-Status', 'a.b', 'a_b', 'a'.repeat(57)]) {
    assert.throws(
      () => updateFamilyStatusPage({ slug }),
      (error) =>
        error.status === 400 &&
        error.message === '状态页路径只能包含小写字母、数字和短横线，且不超过 56 个字符',
    );
    assert.equal(getFamilyStatusPageConfig().slug, before);
  }

  // 中文显式提交：不符合管理端输入规则，400 且不写入。
  assert.throws(
    () => updateFamilyStatusPage({ slug: '我的状态' }),
    (error) =>
      error.status === 400 &&
      error.message === '状态页路径只能包含小写字母、数字和短横线，且不超过 56 个字符',
  );
  assert.equal(getFamilyStatusPageConfig().slug, before);
});
