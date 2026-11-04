import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aggregates-test-'));
process.env.DATA_DIR = dataDir;

const {
  AGGREGATE_FORMATS,
  AGGREGATE_KINDS,
  aggregatePublicPath,
  aggregateSubscriptionNames,
  buildRulesAggregateContent,
  findAggregateById,
  findAggregateBySlug,
  getAggregateFormats,
  insertAggregate,
  listAggregates,
  normalizeAggregateInput,
  resolveAggregateFormat,
  serializeAggregate,
} = await import('../src/aggregates.js');
const { buildTvboxAggregateBody, buildTvboxMergedBody, getTvboxCacheInfo, previewTvboxAggregate } =
  await import('../src/tvbox-aggregates.js');
const { db, insertResource, updateResource } = await import('../src/db.js');
const { HttpError } = await import('../src/errors.js');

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

let slugCounter = 0;

function addRuleResource(overrides = {}) {
  slugCounter += 1;
  return insertResource({
    slug: `rule-${slugCounter}`,
    name: `规则 ${slugCounter}`,
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: 'DOMAIN-SUFFIX,example.com,PROXY',
    accessToken: '',
    enabled: true,
    ...overrides,
  });
}

function addTvboxResource(overrides = {}) {
  slugCounter += 1;
  return insertResource({
    slug: `tvbox-${slugCounter}`,
    name: `TVBox ${slugCounter}`,
    kind: 'tvbox_json',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: JSON.stringify({
      sites: [
        { key: 'local', name: '本机线路', type: 0, api: 'http://custom.example/api' },
      ],
    }),
    accessToken: '',
    enabled: true,
    ...overrides,
  });
}

function addAiResource(overrides = {}) {
  slugCounter += 1;
  const { ai: aiOverrides, ...rest } = overrides;
  return insertResource({
    slug: `ai-${slugCounter}`,
    name: `AI 模型 ${slugCounter}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    aiKeyCipher: 'v1.test.encrypted',
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://api.example.com',
      model: 'claude-sonnet-4-5',
      auth: 'x-api-key',
      allowPrivate: false,
      ...aiOverrides,
    },
    ...rest,
  });
}

test('五种聚合类型使用各自的公开路径', () => {
  assert.deepEqual(AGGREGATE_KINDS, ['substore', 'rules', 'tvbox', 'ai', 'book_source']);
  assert.equal(aggregatePublicPath({ kind: 'substore', slug: 'sub-a' }), '/sub/sub-a.yaml');
  assert.equal(
    aggregatePublicPath({ kind: 'rules', slug: 'rules-a' }),
    '/rules/proxy/rules-a.list'
  );
  assert.equal(
    aggregatePublicPath({ kind: 'rules', slug: 'replace-a', config: { ruleType: 'replace' } }),
    '/rules/replacerule/replace-a.json'
  );
  assert.equal(
    aggregatePublicPath({ kind: 'rules', slug: 'toc-a', config: { ruleType: 'toc' } }),
    '/rules/tocrule/toc-a.json'
  );
  assert.equal(aggregatePublicPath({ kind: 'tvbox', slug: 'tvbox-a' }), '/tvbox/tvbox-a.json');
  assert.equal(aggregatePublicPath({ kind: 'book_source', slug: 'book-a' }), '/booksource/book-a.json');
  assert.equal(aggregatePublicPath({ kind: 'ai', slug: 'ai-a' }), '/cc/ai-a');
});

test('normalizeAggregateInput 校验五种聚合类型', () => {
  const rule = addRuleResource({ name: '启用规则' });
  const disabledRule = addRuleResource({ name: '停用规则', enabled: false });
  const domainRule = addRuleResource({ name: '域名规则', behavior: 'domain' });

  const missingSubscriptions = normalizeAggregateInput({
    name: '订阅',
    slug: 'sub-a',
    kind: 'substore',
  });
  assert.match(missingSubscriptions.errors.join('\n'), /请至少选择一个代理订阅/);

  const sub = normalizeAggregateInput({
    name: '订阅',
    slug: 'sub-a',
    kind: 'substore',
    subscriptions: ['主订阅', '备用订阅', '主订阅'],
  });
  assert.deepEqual(sub.errors, []);
  assert.equal(sub.value.kind, 'substore');
  assert.equal(sub.value.collection, '');
  assert.deepEqual(sub.value.config.subscriptions, ['主订阅', '备用订阅']);
  assert.deepEqual(aggregateSubscriptionNames(sub.value), ['主订阅', '备用订阅']);

  // 旧版 API 仍可只提交 collection，读取时由列表接口补充成员。
  const legacy = normalizeAggregateInput({
    name: '旧版订阅',
    slug: 'sub-legacy',
    kind: 'substore',
    collection: '旧组合',
  });
  assert.deepEqual(legacy.errors, []);
  assert.equal(legacy.value.collection, '旧组合');
  assert.deepEqual(aggregateSubscriptionNames(legacy.value), []);

  const rules = normalizeAggregateInput({
    name: '规则聚合',
    slug: 'rules-a',
    kind: 'rules',
    config: { behavior: 'classical', format: 'text' },
    ruleIds: [rule.id, disabledRule.id, domainRule.id, 999999],
  });
  assert.deepEqual(rules.errors, []);
  assert.deepEqual(rules.value.ruleIds, [rule.id, disabledRule.id, domainRule.id]);
  assert.equal(rules.value.config.behavior, 'classical');
  assert.match(rules.warnings.join('\n'), /已停用，暂不参与聚合/);
  assert.match(rules.warnings.join('\n'), /behavior 为 domain，与聚合输出 classical 不一致/);
  assert.match(rules.warnings.join('\n'), /#999999 不存在/);

  const wrongKind = normalizeAggregateInput({
    name: '错误类型',
    slug: 'bad-kind',
    kind: 'tvbox_aggregate',
    config: { sources: [{ url: 'https://1.1.1.1/a.json' }] },
  });
  assert.match(wrongKind.errors.join('\n'), /未知的聚合类型/);

  const noRule = normalizeAggregateInput({
    name: '空规则',
    slug: 'rules-empty',
    kind: 'rules',
    config: {},
    ruleIds: [],
  });
  assert.match(noRule.errors.join('\n'), /至少选择一个代理规则资源/);
});

test('隐藏聚合不出现在聚合列表，但公开 slug 仍可解析', () => {
  const normalized = normalizeAggregateInput({
    name: '某订阅 · 订阅链接',
    slug: 'hidden-sub',
    kind: 'substore',
    subscriptions: ['某订阅'],
    hidden: true,
  });
  assert.deepEqual(normalized.errors, []);
  const hidden = insertAggregate(normalized.value);
  assert.equal(hidden.hidden, true);

  assert.ok(!listAggregates().some((item) => item.id === hidden.id));
  assert.equal(findAggregateBySlug('hidden-sub')?.id, hidden.id);

  // 编辑已有隐藏聚合时未显式传入 hidden，不会把它变回可见。
  const updated = normalizeAggregateInput({ name: '改个名字' }, hidden);
  assert.equal(updated.value.hidden, true);
});

test('更新聚合时忽略传入的 kind，类型创建后不可变更', () => {
  const rule = addRuleResource({ name: '类型锁定规则' });
  const existing = normalizeAggregateInput({
    name: '规则聚合',
    slug: 'rules-locked',
    kind: 'rules',
    config: { behavior: 'classical', format: 'text' },
    ruleIds: [rule.id],
  }).value;

  const changed = normalizeAggregateInput(
    {
      name: '规则聚合改名',
      kind: 'tvbox',
      config: { behavior: 'domain', format: 'yaml' },
      ruleIds: [rule.id],
    },
    existing
  );

  assert.deepEqual(changed.errors, []);
  assert.equal(changed.value.kind, 'rules');
  assert.deepEqual(changed.value.config, {
    ruleType: 'proxy',
    behavior: 'domain',
    format: 'yaml',
  });
  assert.equal(changed.value.name, '规则聚合改名');
});

test('normalizeAggregateInput 处理 TVBox 聚合的本机源与停用资源', () => {
  const enabledLocal = addTvboxResource({ name: '本机 A' });
  const disabledLocal = addTvboxResource({ name: '本机 B', enabled: false });
  const ruleResource = addRuleResource({ name: '非 TVBox 资源' });

  const result = normalizeAggregateInput({
    name: 'TVBox 聚合',
    slug: 'tvbox-a',
    kind: 'tvbox',
    config: {
      sources: [
        { name: '第三方', url: 'https://1.1.1.1/tvbox.json' },
        { name: '停用第三方', url: 'https://8.8.8.8/off.json', enabled: false },
      ],
      customResourceIds: [enabledLocal.id, disabledLocal.id, ruleResource.id],
    },
  });

  assert.deepEqual(result.errors, []);
  assert.equal(result.value.kind, 'tvbox');
  assert.deepEqual(result.value.config.customResourceIds, [
    enabledLocal.id,
    disabledLocal.id,
    ruleResource.id,
  ]);
  assert.match(result.warnings.join('\n'), /TVBox 源「本机 B」已停用，暂不参与聚合/);
  assert.match(result.warnings.join('\n'), /「非 TVBox 资源」不是 TVBox 源/);

  const empty = normalizeAggregateInput({
    name: '空 TVBox',
    slug: 'tvbox-empty',
    kind: 'tvbox',
    config: { sources: [], customResourceIds: [] },
  });
  assert.match(empty.errors.join('\n'), /至少勾选一个/);
});

test('规则聚合兼容旧版 YAML payload 资源', () => {
  const legacy = addRuleResource({
    name: '旧 YAML 规则',
    content: "payload:\n  - 'DOMAIN-SUFFIX,yaml.example,PROXY'\n  - DOMAIN,plain.example,DIRECT\n",
  });
  const result = buildRulesAggregateContent({
    kind: 'rules',
    config: { behavior: 'classical', format: 'text' },
    ruleIds: [legacy.id],
    updatedAt: new Date().toISOString(),
  });
  assert.equal(result.stats.rules, 2);
  assert.match(result.content, /DOMAIN-SUFFIX,yaml\.example,PROXY/);
  assert.match(result.content, /DOMAIN,plain\.example,DIRECT/);
  assert.doesNotMatch(result.content, /payload:/);
});

test('规则聚合跳过停用与 behavior 不一致的资源并精确去重', () => {
  const first = addRuleResource({
    name: '规则 A',
    content:
      'DOMAIN-SUFFIX,a.example,PROXY\nDOMAIN-SUFFIX,b.example,DIRECT\n# 注释行\n\n',
  });
  const second = addRuleResource({
    name: '规则 B',
    content: 'DOMAIN-SUFFIX,a.example,PROXY\nIP-CIDR,10.0.0.0/8,DIRECT,no-resolve\n',
  });
  const disabled = addRuleResource({
    name: '停用规则',
    content: 'DOMAIN-SUFFIX,off.example,REJECT',
    enabled: false,
  });
  const domain = addRuleResource({
    name: '域名规则',
    behavior: 'domain',
    content: 'domain.example',
  });

  const aggregate = {
    kind: 'rules',
    config: { behavior: 'classical', format: 'text' },
    ruleIds: [first.id, second.id, disabled.id, domain.id],
    updatedAt: new Date().toISOString(),
  };
  const result = buildRulesAggregateContent(aggregate);

  assert.equal(result.stats.resources, 2);
  assert.equal(result.stats.rules, 3);
  assert.equal(result.stats.duplicates, 1);
  assert.equal(result.stats.skipped, 2);
  assert.match(result.content, /^# Sub-Deck 代理规则聚合$/m);
  assert.match(result.content, /DOMAIN-SUFFIX,a\.example,PROXY/);
  assert.match(result.content, /IP-CIDR,10\.0\.0\.0\/8,DIRECT,no-resolve/);
  assert.doesNotMatch(result.content, /off\.example/);
  assert.doesNotMatch(result.content, /^domain\.example$/m);
  assert.match(result.content, /已跳过「停用规则」：已停用/);
  assert.match(result.content, /已跳过「域名规则」：behavior 为 domain/);
  assert.equal(result.skipped.length, 2);

  const yaml = buildRulesAggregateContent({
    ...aggregate,
    config: { behavior: 'classical', format: 'yaml' },
  });
  assert.equal(yaml.contentType, 'text/yaml; charset=utf-8');
  assert.match(yaml.content, /payload:\n  - "DOMAIN-SUFFIX,a\.example,PROXY"/);

  assert.throws(
    () =>
      buildRulesAggregateContent({
        ...aggregate,
        ruleIds: [disabled.id],
      }),
    (err) => err instanceof HttpError && err.status === 502
  );
  assert.throws(
    () => buildRulesAggregateContent({ ...aggregate, ruleIds: [] }),
    (err) => err instanceof HttpError && err.status === 502
  );
});

test('normalizeAggregateInput 处理 AI 聚合的模型、策略与自动密钥', () => {
  const enabled = addAiResource({ name: '主模型' });
  const disabled = addAiResource({ name: '停用模型', enabled: false });
  const noKey = addAiResource({ name: '无密钥模型', aiKeyCipher: '' });
  const rule = addRuleResource({ name: '非 AI 资源' });

  const result = normalizeAggregateInput({
    name: 'AI 网关',
    slug: 'ai-gateway',
    kind: 'ai',
    config: {
      modelIds: [enabled.id, disabled.id, noKey.id, rule.id, 999999, enabled.id],
      strategy: 'round_robin',
      failover: false,
    },
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.value.kind, 'ai');
  assert.deepEqual(result.value.config.modelIds, [enabled.id, disabled.id, noKey.id]);
  assert.equal(result.value.config.strategy, 'round_robin');
  assert.equal(result.value.config.failover, false);
  assert.deepEqual(result.value.ruleIds, []);
  assert.deepEqual(result.value.options, {});
  assert.ok(result.value.accessToken.length >= 24);
  assert.match(result.warnings.join('\n'), /停用模型」已停用/);
  assert.match(result.warnings.join('\n'), /无密钥模型」还没有配置 API Key/);
  assert.match(result.warnings.join('\n'), /不是 AI 模型资源/);
  assert.match(result.warnings.join('\n'), /#999999 不存在/);
  assert.match(result.warnings.join('\n'), /已自动生成/);

  const explicitToken = normalizeAggregateInput({
    name: 'AI 网关 2',
    slug: 'ai-gateway-2',
    kind: 'ai',
    accessToken: 'gateway-token-123456',
    config: { modelIds: [enabled.id] },
  });
  assert.deepEqual(explicitToken.errors, []);
  assert.equal(explicitToken.value.accessToken, 'gateway-token-123456');
  assert.equal(explicitToken.value.config.strategy, 'random');
  assert.equal(explicitToken.value.config.failover, true);

  const empty = normalizeAggregateInput({
    name: '空 AI',
    slug: 'ai-empty',
    kind: 'ai',
    config: { modelIds: [] },
  });
  assert.match(empty.errors.join('\n'), /请至少选择一个 AI 模型/);

  const firstOnly = normalizeAggregateInput({
    name: '只跑第一个',
    slug: 'ai-first',
    kind: 'ai',
    config: { modelIds: [enabled.id, disabled.id], strategy: 'first', failover: false },
  });
  assert.deepEqual(firstOnly.errors, []);
  assert.equal(firstOnly.value.config.strategy, 'first');
  assert.equal(firstOnly.value.config.failover, false);
  assert.deepEqual(firstOnly.value.config.modelIds, [enabled.id, disabled.id]);
  const firstSerialized = serializeAggregate(insertAggregate(firstOnly.value));
  assert.equal(firstSerialized.stats.strategy, 'first');
  assert.equal(firstSerialized.stats.failover, false);

  const firstFailover = normalizeAggregateInput({
    name: '首个生效并故障转移',
    slug: 'ai-first-failover',
    kind: 'ai',
    config: { modelIds: [enabled.id], strategy: 'first', failover: true },
  });
  assert.deepEqual(firstFailover.errors, []);
  assert.equal(firstFailover.value.config.strategy, 'first');
  assert.equal(firstFailover.value.config.failover, true);
  assert.equal(serializeAggregate(insertAggregate(firstFailover.value)).stats.failover, true);

  const invalidStrategy = normalizeAggregateInput({
    name: '非法策略',
    slug: 'ai-invalid',
    kind: 'ai',
    config: { modelIds: [enabled.id], strategy: 'sequential' },
  });
  assert.equal(invalidStrategy.value.config.strategy, 'random');
  assert.match(invalidStrategy.warnings.join('\n'), /切换策略不合法/);

  const saved = insertAggregate(result.value);
  const renamed = normalizeAggregateInput({ name: 'AI 网关改名' }, saved);
  assert.deepEqual(renamed.value.config, result.value.config);
  assert.equal(renamed.value.accessToken, result.value.accessToken);
  assert.equal(renamed.value.name, 'AI 网关改名');

  const serialized = serializeAggregate(saved);
  assert.equal(serialized.publicPath, '/cc/ai-gateway');
  assert.equal(serialized.stats.models, 3);
  assert.equal(serialized.stats.enabledModels, 2);
  assert.equal(serialized.stats.readyModels, 1);
  assert.equal(serialized.stats.strategy, 'round_robin');
  assert.equal(serialized.stats.failover, false);
});

test('TVBox 聚合输出 urls 多仓索引，多仓资源展开、本机单源使用公开链接', async () => {
  const single = addTvboxResource({ name: '本机单源', slug: 'tvbox-single' });
  const multi = addTvboxResource({
    name: '多仓入口',
    slug: 'tvbox-multi',
    sourceUrl: 'https://repo.example.com/dir/index.json',
    content: JSON.stringify({
      urls: [
        { name: '子源 A', url: './a.json' },
        { name: '子源 B', url: 'https://cdn.example.com/b.json' },
        { name: '重复 B', url: 'https://cdn.example.com/b.json' },
      ],
    }),
  });

  const normalized = normalizeAggregateInput({
    name: 'TVBox 多仓索引',
    slug: 'tvbox-index',
    kind: 'tvbox',
    config: { customResourceIds: [single.id, multi.id] },
  });
  assert.deepEqual(normalized.errors, []);
  const aggregate = insertAggregate(normalized.value);

  globalThis.fetch = async () => {
    throw new Error('TVBox 多仓聚合不应访问上游地址');
  };

  const first = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://deck.example/',
  });
  assert.equal(first.cache, 'fresh');
  const config = JSON.parse(first.body);
  assert.deepEqual(Object.keys(config), ['urls']);
  assert.deepEqual(config.urls, [
    { name: '本机单源', url: 'https://deck.example/tvbox/tvbox-single.json' },
    { name: '子源 A', url: 'https://repo.example.com/dir/a.json' },
    { name: '子源 B', url: 'https://cdn.example.com/b.json' },
  ]);
  assert.equal(first.stats.sources, 2);
  assert.equal(first.stats.enabledResources, 2);
  assert.equal(first.stats.singleResources, 1);
  assert.equal(first.stats.multiRepoResources, 1);
  assert.equal(first.stats.multiRepoChildren, 2);
  assert.equal(first.stats.urls, 3);
  assert.match(first.warnings.join('\n'), /地址重复/);

  const second = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://deck.example',
  });
  assert.equal(second.cache, 'memory');
  assert.deepEqual(JSON.parse(second.body), config);

  const preview = previewTvboxAggregate(normalized.value.config, 'https://deck.example');
  assert.deepEqual(preview.config, config);
  assert.deepEqual(
    preview.urls.map((item) => Object.keys(item).sort()),
    [
      ['multiRepo', 'name', 'resourceName', 'url'],
      ['multiRepo', 'name', 'resourceName', 'url'],
      ['multiRepo', 'name', 'resourceName', 'url'],
    ]
  );

  const forced = await buildTvboxAggregateBody(aggregate, {
    force: true,
    publicBaseUrl: 'https://deck.example',
  });
  assert.equal(forced.cache, 'fresh');
  assert.deepEqual(JSON.parse(forced.body), config);
});
test('TVBox 兼容单仓输出只合并本机源，不改变多仓主链接', async () => {
  const first = addTvboxResource({
    name: '单仓 A',
    slug: 'merged-a',
    content: JSON.stringify({
      sites: [{ key: 'a', name: 'A 线路', type: 0, api: 'http://a.example/api' }],
      lives: [{ name: 'A 直播', url: 'http://a.example/live.m3u' }],
    }),
  });
  const second = addTvboxResource({
    name: '单仓 B',
    slug: 'merged-b',
    content: JSON.stringify({
      sites: [{ key: 'b', name: 'B 线路', type: 3, api: 'http://b.example/api' }],
    }),
  });
  const normalized = normalizeAggregateInput({
    name: 'TVBox 兼容单仓',
    slug: 'tvbox-merged',
    kind: 'tvbox',
    config: { customResourceIds: [first.id, second.id] },
  });
  assert.deepEqual(normalized.errors, []);
  const aggregate = insertAggregate(normalized.value);

  globalThis.fetch = async () => {
    throw new Error('TVBox 单仓聚合不应访问上游地址');
  };

  const merged = await buildTvboxMergedBody(aggregate);
  assert.equal(merged.cache, 'fresh');
  const config = JSON.parse(merged.body);
  assert.equal(config.urls, undefined);
  assert.deepEqual(config.sites.map((site) => site.key).sort(), ['a', 'b']);
  assert.deepEqual(config.lives.map((live) => live.name), ['A 直播']);
  assert.equal(merged.stats.sites, 2);
  assert.equal(merged.stats.lives, 1);
  // 兼容单仓不能占用多仓索引的 SQLite 缓存。
  assert.equal(getTvboxCacheInfo(aggregate.id), null);

  const cached = await buildTvboxMergedBody(aggregate);
  assert.equal(cached.cache, 'memory');
  assert.equal(cached.body, merged.body);

  // 主链接仍是 urls 多仓索引，两种格式互不覆盖。
  const index = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://deck.example',
  });
  assert.deepEqual(Object.keys(JSON.parse(index.body)), ['urls']);
  assert.deepEqual(
    JSON.parse(index.body).urls.map((item) => item.name),
    ['单仓 A', '单仓 B']
  );
  assert.ok(getTvboxCacheInfo(aggregate.id)?.bytes > 0);
});

test('TVBox 聚合缓存随本机源 revision、启停与公开地址变化失效', async () => {
  const single = addTvboxResource({ name: '本机单源', slug: 'cache-single' });
  const multi = addTvboxResource({
    name: '多仓缓存',
    slug: 'cache-multi',
    sourceUrl: 'https://repo.example.com/index.json',
    content: JSON.stringify({
      urls: [{ name: '版本 A', url: 'https://cdn.example.com/a.json' }],
    }),
  });
  const normalized = normalizeAggregateInput({
    name: 'TVBox 缓存聚合',
    slug: 'tvbox-cache',
    kind: 'tvbox',
    config: { customResourceIds: [single.id, multi.id] },
  });
  assert.deepEqual(normalized.errors, []);
  const aggregate = insertAggregate(normalized.value);

  globalThis.fetch = async () => {
    throw new Error('TVBox 多仓聚合不应访问上游地址');
  };

  const first = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://deck.example',
  });
  assert.equal(first.cache, 'fresh');
  assert.deepEqual(
    JSON.parse(first.body).urls.map((item) => item.name),
    ['本机单源', '版本 A']
  );

  const second = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://deck.example',
  });
  assert.equal(second.cache, 'memory');

  const updatedMulti = updateResource(multi.id, {
    ...multi,
    content: JSON.stringify({
      urls: [{ name: '版本 B', url: 'https://cdn.example.com/b.json' }],
    }),
  });
  assert.equal(updatedMulti.revision, multi.revision + 1);

  const afterRevision = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://deck.example',
  });
  assert.equal(afterRevision.cache, 'fresh');
  assert.deepEqual(
    JSON.parse(afterRevision.body).urls.map((item) => item.name),
    ['本机单源', '版本 B']
  );

  updateResource(single.id, { ...single, enabled: false });
  const afterDisable = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://deck.example',
  });
  assert.equal(afterDisable.cache, 'fresh');
  assert.deepEqual(
    JSON.parse(afterDisable.body).urls.map((item) => item.name),
    ['版本 B']
  );

  const afterBaseChange = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://other.example',
  });
  assert.equal(afterBaseChange.cache, 'fresh');
  assert.deepEqual(JSON.parse(afterBaseChange.body).urls, [
    { name: '版本 B', url: 'https://cdn.example.com/b.json' },
  ]);

  const info = getTvboxCacheInfo(aggregate.id);
  assert.ok(info && info.bytes > 0);

  const serialized = serializeAggregate(findAggregateById(aggregate.id));
  assert.equal(serialized.publicPath, '/tvbox/tvbox-cache.json');
  assert.equal(serialized.stats.customResources, 2);
  assert.equal(serialized.stats.enabledCustomResources, 1);
  assert.ok(serialized.cache && serialized.cache.bytes > 0);
});

test('TVBox 聚合跳过停用资源并保留旧版远程地址与访问密钥', async () => {
  const protectedResource = addTvboxResource({
    name: '受保护源',
    slug: 'protected-source',
    accessToken: 'secret-token-123',
  });
  const disabled = addTvboxResource({
    name: '停用源',
    slug: 'disabled-source',
    enabled: false,
  });
  const rule = addRuleResource({ name: '非 TVBox 资源' });

  const normalized = normalizeAggregateInput({
    name: 'TVBox 兼容聚合',
    slug: 'tvbox-legacy',
    kind: 'tvbox',
    config: {
      sources: [{ name: '旧版远程地址', url: 'https://legacy.example.com/tvbox.json' }],
      customResourceIds: [protectedResource.id, disabled.id, rule.id],
    },
  });
  assert.deepEqual(normalized.errors, []);
  const aggregate = insertAggregate(normalized.value);

  globalThis.fetch = async () => {
    throw new Error('TVBox 多仓聚合不应访问上游地址');
  };

  const result = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://deck.example',
  });
  assert.equal(result.cache, 'fresh');
  assert.deepEqual(JSON.parse(result.body).urls, [
    {
      name: '受保护源',
      url: 'https://deck.example/tvbox/protected-source.json?token=secret-token-123',
    },
    { name: '旧版远程地址', url: 'https://legacy.example.com/tvbox.json' },
  ]);
  assert.equal(result.stats.sourceErrors, 1);
  assert.match(result.warnings.join('\n'), /「停用源」已停用/);
  assert.match(result.warnings.join('\n'), /不是 TVBox 源/);
  assert.match(result.warnings.join('\n'), /会包含该密钥/);
});

test('TVBox 聚合没有任何可用条目时返回 502', async () => {
  const disabled = addTvboxResource({
    name: '唯一停用源',
    slug: 'only-disabled',
    enabled: false,
  });
  const normalized = normalizeAggregateInput({
    name: '空 TVBox 聚合',
    slug: 'tvbox-none',
    kind: 'tvbox',
    config: { customResourceIds: [disabled.id] },
  });
  assert.deepEqual(normalized.errors, []);
  const aggregate = insertAggregate(normalized.value);

  await assert.rejects(
    () => buildTvboxAggregateBody(aggregate),
    (err) =>
      err instanceof HttpError &&
      err.status === 502 &&
      /没有启用中的 TVBox 源/.test(err.message)
  );
});

test('订阅格式覆盖 Sub-Store 全部目标客户端', () => {
  const formats = getAggregateFormats();
  assert.deepEqual(
    formats.map((format) => format.label),
    [
      'Plain JSON',
      'Stash',
      'Clash.Meta (mihomo)',
      'Surfboard',
      'Surge',
      'SurgeMac',
      'Loon',
      'Egern',
      'Shadowrocket',
      'QX (Quantumult X)',
      'sing-box',
      'V2Ray',
      'V2Ray URI',
      '通用订阅',
    ]
  );
  const targets = Object.fromEntries(AGGREGATE_FORMATS.map((format) => [format.id, format.target]));
  assert.deepEqual(targets, {
    json: 'JSON',
    stash: 'Stash',
    mihomo: 'ClashMeta',
    surfboard: 'Surfboard',
    surge: 'Surge',
    surgemac: 'SurgeMac',
    loon: 'Loon',
    egern: 'Egern',
    shadowrocket: 'Shadowrocket',
    quantumultx: 'QuantumultX',
    singbox: 'singbox',
    v2ray: 'V2Ray',
    uri: 'URI',
    default: '',
  });
  for (const format of formats) {
    assert.match(format.ext, /^[a-z]+$/);
    assert.ok(format.contentType);
  }
});

test('resolveAggregateFormat 接受 Sub-Store 的目标别名', () => {
  const cases = {
    json: 'json',
    JSON: 'json',
    stash: 'stash',
    Stash: 'stash',
    meta: 'mihomo',
    mihomo: 'mihomo',
    Mihomo: 'mihomo',
    clash: 'mihomo',
    clashmeta: 'mihomo',
    'clash.meta': 'mihomo',
    'Clash.Meta': 'mihomo',
    ClashMeta: 'mihomo',
    surfboard: 'surfboard',
    surge: 'surge',
    SurgeMac: 'surgemac',
    loon: 'loon',
    egern: 'egern',
    shadowrocket: 'shadowrocket',
    ShadowRocket: 'shadowrocket',
    qx: 'quantumultx',
    QX: 'quantumultx',
    quantumultx: 'quantumultx',
    QuantumultX: 'quantumultx',
    singbox: 'singbox',
    'sing-box': 'singbox',
    v2: 'v2ray',
    v2ray: 'v2ray',
    V2Ray: 'v2ray',
    uri: 'uri',
    URI: 'uri',
    default: 'default',
    base64: 'default',
    通用: 'default',
    '通用订阅': 'default',
  };
  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(resolveAggregateFormat(input)?.id, expected, `别名 ${input}`);
  }
  assert.equal(resolveAggregateFormat('不存在的格式'), null);
});
