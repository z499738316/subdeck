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
  previewAggregateConfig,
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

test('六种聚合类型使用各自的公开路径', () => {
  assert.deepEqual(AGGREGATE_KINDS, [
    'substore',
    'rules',
    'tvbox',
    'ai',
    'book_source',
    'profile',
  ]);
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
  assert.equal(
    aggregatePublicPath({ kind: 'profile', slug: 'profile-a' }),
    '/profile/profile-a.yaml'
  );
});

test('normalizeAggregateInput 校验六种聚合类型', () => {
  runNormalizeAggregateInputKindsTest();
});

function runNormalizeAggregateInputKindsTest() {
  const { rule, disabledRule, domainRule } = createNormalizeRuleFixtures();
  assertNormalizeSubstoreInput();
  assertNormalizeLegacySubstoreInput();
  assertNormalizeRulesInput(rule, disabledRule, domainRule);
  assertNormalizeWrongKindAndEmptyRules();
}

function createNormalizeRuleFixtures() {
  const rule = addRuleResource({ name: '启用规则' });
  const disabledRule = addRuleResource({ name: '停用规则', enabled: false });
  const domainRule = addRuleResource({ name: '域名规则', behavior: 'domain' });
  return { rule, disabledRule, domainRule };
}

function assertNormalizeSubstoreInput() {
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
}

function assertNormalizeLegacySubstoreInput() {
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
}

function assertNormalizeRulesInput(rule, disabledRule, domainRule) {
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
}

function assertNormalizeWrongKindAndEmptyRules() {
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
}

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
  runRulesAggregateSkipTest();
});

function runRulesAggregateSkipTest() {
  const { disabled, aggregate } = createRulesSkipFixture();
  assertRulesAggregateDeduped(aggregate);
  assertRulesAggregateYaml(aggregate);
  assertRulesAggregateThrows(aggregate, disabled);
}

function createRulesSkipFixture() {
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
  return { disabled, aggregate };
}

function assertRulesAggregateDeduped(aggregate) {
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
}

function assertRulesAggregateYaml(aggregate) {
  const yaml = buildRulesAggregateContent({
    ...aggregate,
    config: { behavior: 'classical', format: 'yaml' },
  });
  assert.equal(yaml.contentType, 'text/yaml; charset=utf-8');
  assert.match(yaml.content, /payload:\n {2}- "DOMAIN-SUFFIX,a\.example,PROXY"/);
}

function assertRulesAggregateThrows(aggregate, disabled) {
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
}

test('normalizeAggregateInput 处理 AI 聚合的模型、策略与自动密钥', () => {
  runAiAggregateNormalizeTest();
});

function runAiAggregateNormalizeTest() {
  const { enabled, disabled, noKey, rule } = createAiNormalizeFixtures();
  const result = assertAiAggregateWarnings(enabled, disabled, noKey, rule);
  assertAiExplicitTokenAndEmpty(enabled);
  assertAiFirstStrategy(enabled, disabled);
  assertAiInvalidStrategy(enabled);
  assertAiSavedSerialize(result);
}

function createAiNormalizeFixtures() {
  const enabled = addAiResource({ name: '主模型' });
  const disabled = addAiResource({ name: '停用模型', enabled: false });
  const noKey = addAiResource({ name: '无密钥模型', aiKeyCipher: '' });
  const rule = addRuleResource({ name: '非 AI 资源' });
  return { enabled, disabled, noKey, rule };
}

function assertAiAggregateWarnings(enabled, disabled, noKey, rule) {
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
  assert.equal(result.value.config.strategy, 'weighted');
  assert.deepEqual(result.value.config.modelWeights, {
    [String(enabled.id)]: 10,
    [String(disabled.id)]: 10,
    [String(noKey.id)]: 10,
  });
  assert.equal(result.value.config.failover, false);
  assert.deepEqual(result.value.ruleIds, []);
  assert.deepEqual(result.value.options, {});
  assert.ok(result.value.accessToken.length >= 24);
  assert.match(result.warnings.join('\n'), /停用模型」已停用/);
  assert.match(result.warnings.join('\n'), /无密钥模型」还没有配置 API Key/);
  assert.match(result.warnings.join('\n'), /不是 AI 模型资源/);
  assert.match(result.warnings.join('\n'), /#999999 不存在/);
  assert.match(result.warnings.join('\n'), /切换策略「轮询」已升级为「权重」/);
  assert.match(result.warnings.join('\n'), /已自动生成/);
  return result;
}

function assertAiExplicitTokenAndEmpty(enabled) {
  const explicitToken = normalizeAggregateInput({
    name: 'AI 网关 2',
    slug: 'ai-gateway-2',
    kind: 'ai',
    accessToken: 'gateway-token-123456',
    config: { modelIds: [enabled.id] },
  });
  assert.deepEqual(explicitToken.errors, []);
  assert.equal(explicitToken.value.accessToken, 'gateway-token-123456');
  assert.equal(explicitToken.value.config.strategy, 'weighted');
  assert.equal(explicitToken.value.config.failover, true);
  assert.deepEqual(explicitToken.value.config.modelWeights, { [String(enabled.id)]: 10 });
  assert.ok(!explicitToken.warnings.some((warning) => /切换策略/.test(warning)));

  const empty = normalizeAggregateInput({
    name: '空 AI',
    slug: 'ai-empty',
    kind: 'ai',
    config: { modelIds: [] },
  });
  assert.match(empty.errors.join('\n'), /请至少选择一个 AI 模型/);
}

function assertAiFirstStrategy(enabled, disabled) {
  const firstOnly = normalizeAggregateInput({
    name: '只跑第一个',
    slug: 'ai-first',
    kind: 'ai',
    config: { modelIds: [enabled.id, disabled.id], strategy: 'first', failover: false },
  });
  assert.deepEqual(firstOnly.errors, []);
  assert.deepEqual(firstOnly.value.config, {
    scene: 'chat',
    modelIds: [enabled.id, disabled.id],
    strategy: 'first',
    failover: false,
    modelWeights: {
      [String(enabled.id)]: 10,
      [String(disabled.id)]: 10,
    },
  });
  // AC-1.3 / AC-1.5：first 保存后重新读取，策略、顺序、权重、故障转移完整回显。
  const firstSaved = insertAggregate(firstOnly.value);
  const firstSerialized = serializeAggregate(firstSaved);
  assert.equal(firstSerialized.stats.strategy, 'first');
  assert.equal(firstSerialized.stats.failover, false);
  const firstReread = findAggregateById(firstSaved.id);
  assert.deepEqual(firstReread.config, firstOnly.value.config);
  assert.equal(firstReread.config.strategy, 'first');

  const firstFailover = normalizeAggregateInput({
    name: '首个生效并故障转移',
    slug: 'ai-first-failover',
    kind: 'ai',
    config: { modelIds: [enabled.id], strategy: 'first', failover: true },
  });
  assert.deepEqual(firstFailover.errors, []);
  assert.equal(firstFailover.value.config.strategy, 'first');
  assert.equal(firstFailover.value.config.failover, true);
  assert.deepEqual(firstFailover.value.config.modelWeights, { [String(enabled.id)]: 10 });
  assert.equal(serializeAggregate(insertAggregate(firstFailover.value)).stats.failover, true);
}

function assertAiInvalidStrategy(enabled) {
  const invalidStrategy = normalizeAggregateInput({
    name: '非法策略',
    slug: 'ai-invalid',
    kind: 'ai',
    config: { modelIds: [enabled.id], strategy: 'sequential' },
  });
  assert.equal(invalidStrategy.value.config.strategy, 'weighted');
  assert.match(invalidStrategy.warnings.join('\n'), /切换策略不合法，已使用权重/);
  assert.deepEqual(invalidStrategy.value.config.modelWeights, { [String(enabled.id)]: 10 });
}

function assertAiSavedSerialize(result) {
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
  assert.equal(serialized.stats.strategy, 'weighted');
  assert.equal(serialized.stats.failover, false);
}

test('AI 聚合权重按 1-100、默认 10 宽松归一化', () => {
  runAiAggregateWeightsTest();
});

function runAiAggregateWeightsTest() {
  const { first, second, third, disabled, noKey } = createAiWeightFixtures();
  const saved = assertAiWeightsNormalized(first, second, third, disabled, noKey);
  assertAiWeightNumericStrings(first, second, third);
  assertAiWeightDefaults(first, second);
  assertAiWeightInvalid(first, second, third);
  assertAiWeightEmpties(first, second, third);
  assertAiWeightBadTypes(first, second, third);
  assertAiWeightBadShape(first, second);
  assertAiWeightUpdatePreserves(saved, first, second);
}

function createAiWeightFixtures() {
  const first = addAiResource({ name: '权重模型甲' });
  const second = addAiResource({ name: '权重模型乙' });
  const third = addAiResource({ name: '权重模型丙' });
  const disabled = addAiResource({ name: '停用权重模型', enabled: false });
  const noKey = addAiResource({ name: '缺密钥权重模型', aiKeyCipher: '' });
  return { first, second, third, disabled, noKey };
}

function assertAiWeightsNormalized(first, second, third, disabled, noKey) {
  const saved = normalizeAggregateInput({
    name: '权重聚合',
    slug: 'ai-weighted',
    kind: 'ai',
    config: {
      modelIds: [first.id, second.id, third.id, disabled.id, noKey.id],
      strategy: 'weighted',
      failover: true,
      modelWeights: {
        [String(first.id)]: 5,
        [String(second.id)]: 15,
        [String(third.id)]: 80,
        [String(disabled.id)]: 1,
        [String(noKey.id)]: 100,
        // 未选中模型的权重条目应静默丢弃。
        '999999': 42,
        [String(first.id + 1000)]: 'not-a-number',
      },
    },
  });
  assert.deepEqual(saved.errors, []);
  assert.equal(saved.value.config.strategy, 'weighted');
  assert.deepEqual(saved.value.config.modelWeights, {
    [String(first.id)]: 5,
    [String(second.id)]: 15,
    [String(third.id)]: 80,
    [String(disabled.id)]: 1,
    [String(noKey.id)]: 100,
  });
  assert.ok(
    !saved.warnings.some((warning) => /的权重不合法|模型权重格式不正确/.test(warning))
  );
  return saved;
}

function assertAiWeightNumericStrings(first, second, third) {
  // 数字字符串可接受，边界 1 / 100 保留。
  const numericStrings = normalizeAggregateInput({
    name: '数字字符串权重',
    slug: 'ai-weight-strings',
    kind: 'ai',
    config: {
      modelIds: [first.id, second.id, third.id],
      strategy: 'weighted',
      modelWeights: {
        [String(first.id)]: '1',
        [String(second.id)]: ' 100 ',
        [String(third.id)]: '050',
      },
    },
  });
  assert.deepEqual(numericStrings.errors, []);
  assert.deepEqual(numericStrings.value.config.modelWeights, {
    [String(first.id)]: 1,
    [String(second.id)]: 100,
    [String(third.id)]: 50,
  });
}

function assertAiWeightDefaults(first, second) {
  // 未配置 modelWeights → 全部默认 10。
  const defaults = normalizeAggregateInput({
    name: '默认权重',
    slug: 'ai-weight-defaults',
    kind: 'ai',
    config: { modelIds: [first.id, second.id] },
  });
  assert.deepEqual(defaults.errors, []);
  assert.deepEqual(defaults.value.config.modelWeights, {
    [String(first.id)]: 10,
    [String(second.id)]: 10,
  });
}

function assertAiWeightInvalid(first, second, third) {
  // 0 / 负数 / 小数 / >100 / 非数字 → 10 + 逐项 warning，errors 仍为空（HTTP 不 400）。
  const invalid = normalizeAggregateInput({
    name: '非法权重',
    slug: 'ai-weight-invalid',
    kind: 'ai',
    config: {
      modelIds: [first.id, second.id, third.id],
      strategy: 'weighted',
      modelWeights: {
        [String(first.id)]: 0,
        [String(second.id)]: 101,
        [String(third.id)]: 1.5,
      },
    },
  });
  assert.deepEqual(invalid.errors, []);
  assert.deepEqual(invalid.value.config.modelWeights, {
    [String(first.id)]: 10,
    [String(second.id)]: 10,
    [String(third.id)]: 10,
  });
  const invalidWarnings = invalid.warnings.join('\n');
  assert.match(invalidWarnings, /「权重模型甲」的权重不合法，已使用默认权重 10/);
  assert.match(invalidWarnings, /「权重模型乙」的权重不合法，已使用默认权重 10/);
  assert.match(invalidWarnings, /「权重模型丙」的权重不合法，已使用默认权重 10/);
}

function assertAiWeightEmpties(first, second, third) {
  // null / 空字符串 / 纯空白 → 10，不告警。
  const empties = normalizeAggregateInput({
    name: '空权重',
    slug: 'ai-weight-empty',
    kind: 'ai',
    config: {
      modelIds: [first.id, second.id, third.id],
      strategy: 'weighted',
      modelWeights: {
        [String(first.id)]: null,
        [String(second.id)]: '',
        [String(third.id)]: '   ',
      },
    },
  });
  assert.deepEqual(empties.errors, []);
  assert.deepEqual(empties.value.config.modelWeights, {
    [String(first.id)]: 10,
    [String(second.id)]: 10,
    [String(third.id)]: 10,
  });
  assert.ok(!empties.warnings.some((warning) => /权重/.test(warning)));
}

function assertAiWeightBadTypes(first, second, third) {
  // 布尔 / 对象 / 数组不能隐式转成权重。
  const badTypes = normalizeAggregateInput({
    name: '类型错误权重',
    slug: 'ai-weight-bad-types',
    kind: 'ai',
    config: {
      modelIds: [first.id, second.id, third.id],
      strategy: 'weighted',
      modelWeights: {
        [String(first.id)]: true,
        [String(second.id)]: { value: 50 },
        [String(third.id)]: [50],
      },
    },
  });
  assert.deepEqual(badTypes.errors, []);
  assert.deepEqual(badTypes.value.config.modelWeights, {
    [String(first.id)]: 10,
    [String(second.id)]: 10,
    [String(third.id)]: 10,
  });
  assert.equal(
    badTypes.warnings.filter((warning) => /的权重不合法，已使用默认权重 10/.test(warning)).length,
    3
  );
}

function assertAiWeightBadShape(first, second) {
  // 非法形状（数组）→ 全部 10 + 单条 warning。
  const badShape = normalizeAggregateInput({
    name: '形状错误权重',
    slug: 'ai-weight-shape',
    kind: 'ai',
    config: {
      modelIds: [first.id, second.id],
      strategy: 'weighted',
      modelWeights: [30, 70],
    },
  });
  assert.deepEqual(badShape.errors, []);
  assert.deepEqual(badShape.value.config.modelWeights, {
    [String(first.id)]: 10,
    [String(second.id)]: 10,
  });
  assert.equal(
    badShape.warnings.filter((warning) => warning === '模型权重格式不正确，已使用默认权重 10')
      .length,
    1
  );
}

function assertAiWeightUpdatePreserves(saved, first, second) {
  // AC-2.5：只改名不传 config 保留权重；传 config 缺 modelWeights → 全部 10。
  const inserted = insertAggregate(saved.value);
  assert.deepEqual(findAggregateById(inserted.id).config, saved.value.config);
  const renamed = normalizeAggregateInput({ name: '权重聚合改名' }, inserted);
  assert.deepEqual(renamed.value.config, inserted.config);
  const replaced = normalizeAggregateInput(
    {
      name: '权重聚合改名',
      config: { modelIds: [first.id, second.id], strategy: 'weighted', failover: true },
    },
    inserted
  );
  assert.deepEqual(replaced.value.config.modelWeights, {
    [String(first.id)]: 10,
    [String(second.id)]: 10,
  });
}

test('旧 random / round_robin 读取归一化为权重且不写库', () => {
  runLegacyAiStrategyReadTest();
});

function runLegacyAiStrategyReadTest() {
  const first = addAiResource({ name: '旧策略模型甲' });
  const second = addAiResource({ name: '旧策略模型乙' });

  function insertLegacy(slug, config) {
    return insertAggregate({
      slug,
      name: slug,
      kind: 'ai',
      collection: '',
      config,
      ruleIds: [],
      rulePolicies: {},
      options: {},
      accessToken: 'legacy-token-123456',
      enabled: true,
      hidden: false,
    });
  }

  const { randomRow } = assertLegacyRandomRead(insertLegacy, first, second);
  const { roundRobinRow } = assertLegacyRoundRobinRead(insertLegacy, first, second);
  const { invalidRow, badShapeRow } = assertLegacyInvalidWeightsRead(insertLegacy, first, second);
  assertLegacyReadDoesNotWriteBack(first, second, randomRow, roundRobinRow, invalidRow, badShapeRow);
}

function assertLegacyRandomRead(insertLegacy, first, second) {
  const randomRow = insertLegacy('ai-legacy-random', {
    modelIds: [first.id, second.id],
    strategy: 'random',
    failover: false,
  });
  const randomRead = findAggregateById(randomRow.id);
  assert.equal(randomRead.config.strategy, 'weighted');
  assert.equal(randomRead.config.failover, false);
  assert.deepEqual(randomRead.config.modelIds, [first.id, second.id]);
  assert.deepEqual(randomRead.config.modelWeights, {
    [String(first.id)]: 10,
    [String(second.id)]: 10,
  });
  assert.equal(serializeAggregate(randomRead).stats.strategy, 'weighted');
  return { randomRow };
}

function assertLegacyRoundRobinRead(insertLegacy, first, second) {
  const roundRobinRow = insertLegacy('ai-legacy-round-robin', {
    modelIds: [first.id, second.id],
    strategy: 'round_robin',
    failover: true,
  });
  const roundRobinRead = findAggregateById(roundRobinRow.id);
  assert.equal(roundRobinRead.config.strategy, 'weighted');
  assert.deepEqual(roundRobinRead.config.modelWeights, {
    [String(first.id)]: 10,
    [String(second.id)]: 10,
  });
  return { roundRobinRow };
}

function assertLegacyInvalidWeightsRead(insertLegacy, first, second) {
  // 库中非法权重读取时静默回退 10，不写库。
  const invalidRow = insertLegacy('ai-legacy-invalid-weights', {
    modelIds: [first.id, second.id],
    strategy: 'round_robin',
    failover: true,
    modelWeights: { [String(first.id)]: 0, [String(second.id)]: 'abc' },
  });
  const invalidRead = findAggregateById(invalidRow.id);
  assert.deepEqual(invalidRead.config.modelWeights, {
    [String(first.id)]: 10,
    [String(second.id)]: 10,
  });
  const badShapeRow = insertLegacy('ai-legacy-bad-shape', {
    modelIds: [first.id],
    strategy: 'random',
    modelWeights: [30],
  });
  assert.deepEqual(findAggregateById(badShapeRow.id).config.modelWeights, {
    [String(first.id)]: 10,
  });
  return { invalidRow, badShapeRow };
}

function assertLegacyReadDoesNotWriteBack(
  first,
  second,
  randomRow,
  roundRobinRow,
  invalidRow,
  badShapeRow
) {
  // 读取路径不得回写数据库，旧枚举仍在库中，等待编辑保存时升级。
  const rawConfig = (id) =>
    JSON.parse(db.prepare('SELECT config FROM aggregates WHERE id = ?').get(id).config);
  assert.equal(rawConfig(randomRow.id).strategy, 'random');
  assert.equal(rawConfig(randomRow.id).modelWeights, undefined);
  assert.equal(rawConfig(roundRobinRow.id).strategy, 'round_robin');
  assert.equal(rawConfig(roundRobinRow.id).modelWeights, undefined);
  assert.equal(rawConfig(invalidRow.id).strategy, 'round_robin');
  assert.deepEqual(rawConfig(invalidRow.id).modelWeights, {
    [String(first.id)]: 0,
    [String(second.id)]: 'abc',
  });
  assert.equal(rawConfig(badShapeRow.id).strategy, 'random');
  assert.deepEqual(rawConfig(badShapeRow.id).modelWeights, [30]);
}

test('写入旧策略与缺失策略时的归一化与 warning', () => {
  const model = addAiResource({ name: '写入策略模型' });

  const randomWrite = normalizeAggregateInput({
    name: '旧随机写入',
    slug: 'ai-legacy-write-random',
    kind: 'ai',
    config: { modelIds: [model.id], strategy: 'random' },
  });
  assert.deepEqual(randomWrite.errors, []);
  assert.equal(randomWrite.value.config.strategy, 'weighted');
  assert.deepEqual(randomWrite.value.config.modelWeights, { [String(model.id)]: 10 });
  assert.match(randomWrite.warnings.join('\n'), /切换策略「随机切换」已升级为「权重」/);

  const roundRobinWrite = normalizeAggregateInput({
    name: '旧轮询写入',
    slug: 'ai-legacy-write-round-robin',
    kind: 'ai',
    config: { modelIds: [model.id], strategy: 'round_robin' },
  });
  assert.deepEqual(roundRobinWrite.errors, []);
  assert.equal(roundRobinWrite.value.config.strategy, 'weighted');
  assert.deepEqual(roundRobinWrite.value.config.modelWeights, { [String(model.id)]: 10 });
  assert.match(roundRobinWrite.warnings.join('\n'), /切换策略「轮询」已升级为「权重」/);

  // 缺 strategy → weighted，不因缺失告警。
  const missing = normalizeAggregateInput({
    name: '缺策略写入',
    slug: 'ai-write-missing-strategy',
    kind: 'ai',
    config: { modelIds: [model.id] },
  });
  assert.deepEqual(missing.errors, []);
  assert.equal(missing.value.config.strategy, 'weighted');
  assert.ok(!missing.warnings.some((warning) => /切换策略/.test(warning)));

  // 旧策略写入后落库为新枚举 + 权重。
  const stored = insertAggregate(roundRobinWrite.value);
  const rawStored = JSON.parse(
    db.prepare('SELECT config FROM aggregates WHERE id = ?').get(stored.id).config
  );
  assert.equal(rawStored.strategy, 'weighted');
  assert.deepEqual(rawStored.modelWeights, { [String(model.id)]: 10 });
});

test('AI 聚合读接口与预览为每个已选模型返回权重且不泄漏密钥', async () => {
  await runAiAggregatePreviewWeightsTest();
});

async function runAiAggregatePreviewWeightsTest() {
  const { ready, noKey, disabled, input } = createAiPreviewFixtures();
  await assertAiAggregateReadWeights(input, ready, noKey, disabled);
  await assertAiAggregatePreviewWeights(input, ready, noKey, disabled);
  await assertAiAggregateDefaultWeights(ready, noKey);
}

function createAiPreviewFixtures() {
  const ready = addAiResource({ name: '可用模型', aiKeyCipher: 'v1.secret.encrypted' });
  const noKey = addAiResource({ name: '缺密钥模型', aiKeyCipher: '' });
  const disabled = addAiResource({ name: '停用模型', enabled: false });

  const input = {
    name: '预览权重聚合',
    slug: 'ai-preview-weights',
    kind: 'ai',
    accessToken: 'preview-token-123456',
    config: {
      modelIds: [ready.id, noKey.id, disabled.id],
      strategy: 'first',
      failover: true,
      modelWeights: { [String(ready.id)]: 30, [String(noKey.id)]: 20, [String(disabled.id)]: 50 },
    },
  };
  return { ready, noKey, disabled, input };
}

async function assertAiAggregateReadWeights(input, ready, noKey, disabled) {
  const normalized = normalizeAggregateInput(input);
  assert.deepEqual(normalized.errors, []);
  const inserted = insertAggregate(normalized.value);
  const read = serializeAggregate(findAggregateById(inserted.id));
  assert.equal(read.config.strategy, 'first');
  assert.deepEqual(read.config.modelWeights, {
    [String(ready.id)]: 30,
    [String(noKey.id)]: 20,
    [String(disabled.id)]: 50,
  });
  const readJson = JSON.stringify(read);
  assert.doesNotMatch(readJson, /v1\.secret\.encrypted/);
  assert.doesNotMatch(readJson, /aiKeyCipher|baseUrl|apiKey/i);
}

async function assertAiAggregatePreviewWeights(input, ready, noKey, disabled) {
  const preview = await previewAggregateConfig(input, 'https://deck.example');
  assert.equal(preview.kind, 'ai');
  assert.equal(preview.stats.strategy, 'first');
  const content = JSON.parse(preview.content);
  assert.equal(content.strategy, 'first');
  assert.equal(content.models.length, 3);
  const byId = new Map(content.models.map((model) => [model.id, model]));
  assert.equal(byId.get(ready.id).weight, 30);
  assert.equal(byId.get(noKey.id).weight, 20);
  assert.equal(byId.get(disabled.id).weight, 50);
  assert.equal(byId.get(ready.id).enabled, true);
  assert.equal(byId.get(ready.id).hasKey, true);
  assert.equal(byId.get(noKey.id).hasKey, false);
  assert.equal(byId.get(disabled.id).enabled, false);
  assert.doesNotMatch(preview.content, /v1\.secret\.encrypted/);
  assert.doesNotMatch(preview.content, /aiKeyCipher|baseUrl|apiKey/i);
}

async function assertAiAggregateDefaultWeights(ready, noKey) {
  // 未配置权重时预览默认 10。
  const defaultPreview = await previewAggregateConfig(
    {
      name: '预览默认权重',
      slug: 'ai-preview-default-weights',
      kind: 'ai',
      accessToken: 'preview-token-123456',
      config: { modelIds: [ready.id, noKey.id], strategy: 'weighted', failover: true },
    },
    'https://deck.example'
  );
  assert.deepEqual(
    JSON.parse(defaultPreview.content).models.map((model) => model.weight),
    [10, 10]
  );
}

test('AI 聚合常规策略：保存/读取/统计/预览保留 normal，权重问题不提示', async () => {
  const first = addAiResource({ name: '同名模型甲' });
  const second = addAiResource({ name: '同名模型乙', ai: { model: 'claude-sonnet-4-5' } });
  const input = {
    name: '常规聚合',
    slug: 'ai-normal',
    kind: 'ai',
    accessToken: 'normal-token-123456',
    config: {
      modelIds: [first.id, second.id],
      strategy: 'normal',
      failover: true,
      // 非法权重仍按既有规则保存为 10，但常规策略不产生权重提示。
      modelWeights: { [String(first.id)]: 20, [String(second.id)]: 0 },
    },
  };
  const normalized = normalizeAggregateInput(input);
  assert.deepEqual(normalized.errors, []);
  assert.equal(normalized.value.config.strategy, 'normal');
  assert.deepEqual(normalized.value.config.modelWeights, {
    [String(first.id)]: 20,
    [String(second.id)]: 10,
  });
  assert.ok(
    !normalized.warnings.some((warning) => /权重/.test(warning)),
    '常规策略下权重问题既不阻塞也不提示'
  );

  const inserted = insertAggregate(normalized.value);
  const raw = JSON.parse(db.prepare('SELECT config FROM aggregates WHERE id = ?').get(inserted.id).config);
  assert.equal(raw.strategy, 'normal');
  const read = serializeAggregate(findAggregateById(inserted.id));
  assert.equal(read.config.strategy, 'normal');
  assert.deepEqual(read.config.modelWeights, normalized.value.config.modelWeights);
  assert.equal(read.stats.strategy, 'normal');
  assert.equal(read.stats.failover, true);

  const preview = await previewAggregateConfig(input, 'https://deck.example');
  assert.equal(preview.kind, 'ai');
  assert.equal(preview.stats.strategy, 'normal');
  const content = JSON.parse(preview.content);
  assert.equal(content.strategy, 'normal');
  assert.deepEqual(
    content.models.map((model) => model.weight),
    [20, 10],
    '常规策略不参与路由，但权重仍完整保留在预览/读接口'
  );

  const legacyStillWeighted = normalizeAggregateInput({
    name: '旧策略仍为权重',
    slug: 'ai-normal-legacy',
    kind: 'ai',
    config: { modelIds: [first.id], strategy: 'round_robin' },
  });
  assert.equal(legacyStillWeighted.value.config.strategy, 'weighted');
});

test('AI 权重不新增数据库列，config 仍是 JSON', () => {
  const columns = db
    .prepare('PRAGMA table_info(aggregates)')
    .all()
    .map((column) => column.name);
  assert.ok(columns.includes('config'));
  assert.ok(!columns.some((name) => /weight/i.test(name)));

  const model = addAiResource({ name: 'schema 模型' });
  const normalized = normalizeAggregateInput({
    name: 'schema 聚合',
    slug: 'ai-schema',
    kind: 'ai',
    config: {
      modelIds: [model.id],
      strategy: 'weighted',
      modelWeights: { [String(model.id)]: 42 },
    },
  });
  assert.deepEqual(normalized.errors, []);
  const inserted = insertAggregate(normalized.value);
  const raw = db.prepare('SELECT config FROM aggregates WHERE id = ?').get(inserted.id);
  assert.equal(typeof raw.config, 'string');
  assert.deepEqual(JSON.parse(raw.config).modelWeights, { [String(model.id)]: 42 });
});

test('TVBox 聚合输出 urls 多仓索引，多仓资源展开、本机单源使用公开链接', async () => {
  await runTvboxIndexAggregateTest();
});

async function runTvboxIndexAggregateTest() {
  const { single, multi } = createTvboxIndexFixtures();
  const { aggregate, normalized, config } = await assertTvboxIndexBody(single, multi);
  await assertTvboxIndexMemoryCache(aggregate, config);
  assertTvboxIndexPreview(normalized, config);
  await assertTvboxIndexForced(aggregate, config);
}

function createTvboxIndexFixtures() {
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
  return { single, multi };
}

async function assertTvboxIndexBody(single, multi) {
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
  return { aggregate, normalized, config };
}

async function assertTvboxIndexMemoryCache(aggregate, config) {
  const second = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://deck.example',
  });
  assert.equal(second.cache, 'memory');
  assert.deepEqual(JSON.parse(second.body), config);
}

function assertTvboxIndexPreview(normalized, config) {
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
}

async function assertTvboxIndexForced(aggregate, config) {
  const forced = await buildTvboxAggregateBody(aggregate, {
    force: true,
    publicBaseUrl: 'https://deck.example',
  });
  assert.equal(forced.cache, 'fresh');
  assert.deepEqual(JSON.parse(forced.body), config);
}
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
  await runTvboxCacheInvalidationTest();
});

async function runTvboxCacheInvalidationTest() {
  const { single, multi, aggregate } = createTvboxCacheFixtures();
  await assertTvboxCacheWarmAndReuse(aggregate);
  await assertTvboxCacheInvalidatedByRevision(aggregate, multi);
  await assertTvboxCacheInvalidatedByDisable(aggregate, single);
  await assertTvboxCacheInvalidatedByBaseUrl(aggregate);
  assertTvboxCacheInfoAndSerialized(aggregate);
}

function createTvboxCacheFixtures() {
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
  return { single, multi, aggregate };
}

async function assertTvboxCacheWarmAndReuse(aggregate) {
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
}

async function assertTvboxCacheInvalidatedByRevision(aggregate, multi) {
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
}

async function assertTvboxCacheInvalidatedByDisable(aggregate, single) {
  updateResource(single.id, { ...single, enabled: false });
  const afterDisable = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://deck.example',
  });
  assert.equal(afterDisable.cache, 'fresh');
  assert.deepEqual(
    JSON.parse(afterDisable.body).urls.map((item) => item.name),
    ['版本 B']
  );
}

async function assertTvboxCacheInvalidatedByBaseUrl(aggregate) {
  const afterBaseChange = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: 'https://other.example',
  });
  assert.equal(afterBaseChange.cache, 'fresh');
  assert.deepEqual(JSON.parse(afterBaseChange.body).urls, [
    { name: '版本 B', url: 'https://cdn.example.com/b.json' },
  ]);
}

function assertTvboxCacheInfoAndSerialized(aggregate) {
  const info = getTvboxCacheInfo(aggregate.id);
  assert.ok(info && info.bytes > 0);

  const serialized = serializeAggregate(findAggregateById(aggregate.id));
  assert.equal(serialized.publicPath, '/tvbox/tvbox-cache.json');
  assert.equal(serialized.stats.customResources, 2);
  assert.equal(serialized.stats.enabledCustomResources, 1);
  assert.ok(serialized.cache && serialized.cache.bytes > 0);
}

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
