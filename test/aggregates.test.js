import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aggregates-test-'));
process.env.DATA_DIR = dataDir;

const {
  aggregatePublicPath,
  aggregateSubscriptionNames,
  buildRulesAggregateContent,
  findAggregateById,
  findAggregateBySlug,
  insertAggregate,
  listAggregates,
  normalizeAggregateInput,
  serializeAggregate,
} = await import('../src/aggregates.js');
const { buildTvboxAggregateBody, getTvboxCacheInfo } = await import(
  '../src/tvbox-aggregates.js'
);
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
    kind: 'mihomo_rules',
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

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

test('四种聚合类型使用各自的公开路径', () => {
  assert.equal(aggregatePublicPath({ kind: 'substore', slug: 'sub-a' }), '/sub/sub-a.yaml');
  assert.equal(aggregatePublicPath({ kind: 'rules', slug: 'rules-a' }), '/rules/rules-a.list');
  assert.equal(aggregatePublicPath({ kind: 'tvbox', slug: 'tvbox-a' }), '/tvbox/tvbox-a.json');
  assert.equal(aggregatePublicPath({ kind: 'ai', slug: 'ai-a' }), '/cc/ai-a');
});

test('normalizeAggregateInput 校验四种聚合类型', () => {
  const rule = addRuleResource({ name: '启用规则' });
  const disabledRule = addRuleResource({ name: '停用规则', enabled: false });
  const domainRule = addRuleResource({ name: '域名规则', behavior: 'domain' });

  const missingSubscriptions = normalizeAggregateInput({
    name: '订阅',
    slug: 'sub-a',
    kind: 'substore',
  });
  assert.match(missingSubscriptions.errors.join('\n'), /请至少选择一个订阅/);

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
  assert.deepEqual(changed.value.config, { behavior: 'domain', format: 'yaml' });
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
  assert.match(result.warnings.join('\n'), /自定义资源「本机 B」已停用，暂不参与聚合/);
  assert.match(result.warnings.join('\n'), /资源「非 TVBox 资源」不是 TVBox 源/);

  const empty = normalizeAggregateInput({
    name: '空 TVBox',
    slug: 'tvbox-empty',
    kind: 'tvbox',
    config: { sources: [], customResourceIds: [] },
  });
  assert.match(empty.errors.join('\n'), /至少添加一个/);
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

test('TVBox 多仓单资源部分失败时仍会刷新缓存', async () => {
  const normalized = normalizeAggregateInput({
    name: 'TVBox 多仓缓存聚合',
    slug: 'tvbox-multi-cache',
    kind: 'tvbox',
    config: {
      sources: [{ name: '多仓入口', url: 'https://1.1.1.1/multi-root.json' }],
    },
  });
  assert.deepEqual(normalized.errors, []);
  const aggregate = insertAggregate(normalized.value);

  let version = 1;
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value === 'https://1.1.1.1/multi-root.json') {
      return jsonResponse({
        urls: [
          { name: '可用单资源', url: 'https://1.1.1.1/multi-good.json' },
          { name: '失效单资源', url: 'https://8.8.8.8/multi-bad.json' },
        ],
      });
    }
    if (value === 'https://1.1.1.1/multi-good.json') {
      return jsonResponse({
        sites: [
          {
            key: `good-v${version}`,
            name: `可用线路 ${version}`,
            type: 0,
            api: 'http://good.example/api',
          },
        ],
      });
    }
    return new Response('not found', { status: 404 });
  };

  const first = await buildTvboxAggregateBody(aggregate);
  assert.equal(first.cache, 'fresh');
  assert.equal(first.sourceErrors.length, 1);
  assert.ok(JSON.parse(first.body).sites.some((site) => site.key === 'good-v1'));

  version = 2;
  const refreshed = await buildTvboxAggregateBody(aggregate, { force: true });
  assert.equal(refreshed.cache, 'fresh');
  assert.equal(refreshed.stale, false);
  assert.equal(refreshed.sourceErrors.length, 1);
  assert.ok(JSON.parse(refreshed.body).sites.some((site) => site.key === 'good-v2'));
});

test('TVBox 聚合缓存签名随本机源 revision 与启停变化失效', async () => {
  const custom = addTvboxResource({ name: '本机自定义源' });
  const normalized = normalizeAggregateInput({
    name: 'TVBox 缓存聚合',
    slug: 'tvbox-cache',
    kind: 'tvbox',
    config: {
      sources: [{ name: '远程源', url: 'https://1.1.1.1/cache.json' }],
      customResourceIds: [custom.id],
    },
  });
  assert.deepEqual(normalized.errors, []);
  const aggregate = insertAggregate(normalized.value);

  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return jsonResponse({
      sites: [
        { key: 'remote', name: '远程线路', type: 0, api: 'http://remote.example/api' },
      ],
    });
  };

  const first = await buildTvboxAggregateBody(aggregate);
  assert.equal(first.cache, 'fresh');
  assert.equal(fetchCount, 1);
  assert.deepEqual(
    JSON.parse(first.body).sites.map((site) => site.key).sort(),
    ['local', 'remote']
  );

  const second = await buildTvboxAggregateBody(aggregate);
  assert.equal(second.cache, 'memory');
  assert.equal(fetchCount, 1);

  const updatedResource = updateResource(custom.id, {
    ...custom,
    content: JSON.stringify({
      sites: [
        { key: 'local-v2', name: '本机线路 2', type: 0, api: 'http://custom2.example/api' },
      ],
    }),
  });
  assert.equal(updatedResource.revision, custom.revision + 1);

  const afterRevision = await buildTvboxAggregateBody(findAggregateById(aggregate.id));
  assert.equal(afterRevision.cache, 'fresh');
  assert.equal(fetchCount, 2);
  assert.ok(JSON.parse(afterRevision.body).sites.some((site) => site.key === 'local-v2'));

  updateResource(custom.id, { ...updatedResource, enabled: false });
  const afterDisable = await buildTvboxAggregateBody(findAggregateById(aggregate.id));
  assert.equal(afterDisable.cache, 'fresh');
  assert.equal(fetchCount, 3);
  assert.ok(!JSON.parse(afterDisable.body).sites.some((site) => site.key === 'local-v2'));

  const info = getTvboxCacheInfo(aggregate.id);
  assert.ok(info && info.bytes > 0);

  const serialized = serializeAggregate(findAggregateById(aggregate.id));
  assert.equal(serialized.publicPath, '/tvbox/tvbox-cache.json');
  assert.equal(serialized.stats.customResources, 1);
  assert.equal(serialized.stats.enabledCustomResources, 0);
  assert.ok(serialized.cache && serialized.cache.bytes > 0);
});
