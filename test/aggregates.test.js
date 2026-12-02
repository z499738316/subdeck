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
      sites: [{ key: 'local', name: '本机线路', type: 0, api: 'http://custom.example/api' }],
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

test('七种聚合类型使用各自的公开路径', () => {
  assert.deepEqual(AGGREGATE_KINDS, [
    'substore',
    'rules',
    'tvbox',
    'ai',
    'book_source',
    'profile',
    'file',
  ]);
  assert.equal(aggregatePublicPath({ kind: 'substore', slug: 'sub-a' }), '/sub/sub-a');
  assert.equal(
    aggregatePublicPath({ kind: 'rules', slug: 'rules-a' }),
    '/rules/proxy/rules-a.list',
  );
  assert.equal(
    aggregatePublicPath({ kind: 'rules', slug: 'replace-a', config: { ruleType: 'replace' } }),
    '/rules/replacerule/replace-a.json',
  );
  assert.equal(
    aggregatePublicPath({ kind: 'rules', slug: 'toc-a', config: { ruleType: 'toc' } }),
    '/rules/tocrule/toc-a.json',
  );
  assert.equal(aggregatePublicPath({ kind: 'tvbox', slug: 'tvbox-a' }), '/tvbox/tvbox-a.json');
  assert.equal(
    aggregatePublicPath({ kind: 'book_source', slug: 'book-a' }),
    '/booksource/book-a.json',
  );
  assert.equal(aggregatePublicPath({ kind: 'ai', slug: 'ai-a' }), '/cc/ai-a');
  assert.equal(
    aggregatePublicPath({ kind: 'profile', slug: 'profile-a' }),
    '/profile/profile-a.yaml',
  );
  assert.equal(
    aggregatePublicPath({ kind: 'file', slug: 'file-a', config: { format: 'opml' } }),
    '/opml/file-a.xml',
  );
  assert.equal(
    aggregatePublicPath({ kind: 'file', slug: 'file-b', config: { format: 'raw' } }),
    '/raw/file-b.txt',
  );
  // 已存格式损坏时 fail-closed：不生成可命中的公开路径。
  assert.equal(
    aggregatePublicPath({ kind: 'file', slug: 'file-bad', config: { format: 'yaml' } }),
    '',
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
  assert.match(rules.warnings.join('\n'), /停用，暂不参与聚合/);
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
    existing,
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
  assert.match(result.warnings.join('\n'), /TVBox 源「本机 B」停用，暂不参与聚合/);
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
    content: 'DOMAIN-SUFFIX,a.example,PROXY\nDOMAIN-SUFFIX,b.example,DIRECT\n# 注释行\n\n',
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
    (err) => err instanceof HttpError && err.status === 502,
  );
  assert.throws(
    () => buildRulesAggregateContent({ ...aggregate, ruleIds: [] }),
    (err) => err instanceof HttpError && err.status === 502,
  );
}

function newAiConfigFixtures() {
  const ready = addAiResource({ name: '目标甲' });
  const disabled = addAiResource({ name: '目标乙', enabled: false });
  const noKey = addAiResource({ name: '缺密钥', aiKeyCipher: '' });
  const target = {
    resourceId: ready.id,
    model: 'claude-sonnet-4-5',
    type: 'chat',
    priority: '40',
    weight: '60',
  };
  return { ready, disabled, noKey, target };
}

function assertNewAiConfigHappy({ ready, target }) {
  const result = normalizeAggregateInput({
    name: 'AI 聚合',
    slug: 'ai-gateway',
    kind: 'ai',
    config: {
      mode: 'regular',
      targets: [target],
      scene: 'embedding',
      budget: { enabled: true, dailyTokens: 1000 },
    },
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.value.kind, 'ai');
  assert.deepEqual(Object.keys(result.value.config), ['mode', 'targets', 'budget']);
  assert.equal(result.value.config.mode, 'regular');
  assert.deepEqual(result.value.config.targets, [
    { resourceId: ready.id, model: 'claude-sonnet-4-5', type: 'chat', priority: 40, weight: 60 },
  ]);
  assert.equal(Object.hasOwn(result.value.config, 'scene'), false, '旧 scene 不写入新配置');
  assert.match(result.value.accessToken, /^sk-[A-Za-z0-9]{48}$/);
  assert.match(result.warnings.join('\n'), /已自动生成/);
}

function assertNewAiConfigErrors({ target }) {
  const empty = normalizeAggregateInput({
    name: '空 AI',
    slug: 'ai-empty',
    kind: 'ai',
    config: { targets: [] },
  });
  assert.match(empty.errors.join('\n'), /请至少添加一个目标/);

  const badFields = normalizeAggregateInput({
    name: '非法字段',
    slug: 'ai-bad-fields',
    kind: 'ai',
    config: { mode: 'regular', targets: [{ ...target, priority: 0, weight: 101 }] },
  });
  assert.match(badFields.errors.join('\n'), /优先级需为 1–100 的整数/);
  assert.match(badFields.errors.join('\n'), /权重需为 1–100 的整数/);

  // 主备忽略隐藏的 priority/weight：非法值不产生阻断错误，模式本身仍严格校验。
  const primaryHidden = normalizeAggregateInput({
    name: '主备隐藏字段',
    slug: 'ai-primary-hidden',
    kind: 'ai',
    config: { targets: [{ ...target, priority: 0, weight: 101 }] },
  });
  assert.deepEqual(primaryHidden.errors, []);
  assert.equal(primaryHidden.value.config.targets[0].priority, 10);
  assert.equal(primaryHidden.value.config.targets[0].weight, 10);

  const badMode = normalizeAggregateInput({
    name: '非法模式',
    slug: 'ai-bad-mode',
    kind: 'ai',
    config: { mode: 'sequential', targets: [target] },
  });
  assert.match(badMode.errors.join('\n'), /聚合模式不合法/);

  const bogusScene = normalizeAggregateInput({
    name: '非法场景',
    slug: 'ai-bogus-scene',
    kind: 'ai',
    config: { targets: [target], scene: 'bogus' },
  });
  assert.deepEqual(bogusScene.errors, []);
  assert.equal(Object.hasOwn(bogusScene.value.config, 'scene'), false, '任意旧 scene 均忽略');
}

function assertNewAiConfigTargetErrors({ ready, target }) {
  void ready;
  const invalid = normalizeAggregateInput({
    name: '失效目标',
    slug: 'ai-invalid-target',
    kind: 'ai',
    config: {
      targets: [
        { resourceId: 999999, model: 'x', type: 'chat' },
        { resourceId: ready.id, model: 'no-such-row', type: 'chat' },
      ],
    },
  });
  assert.match(
    invalid.errors.join('\n'),
    /目标 #1 已失效，请移除或修复（资源不存在或不是 AI 模型）/,
  );
  assert.match(
    invalid.errors.join('\n'),
    /目标 #2 已失效，请移除或修复（模型行不存在或类型不匹配）/,
  );

  const duplicate = normalizeAggregateInput({
    name: '重复目标',
    slug: 'ai-duplicate-target',
    kind: 'ai',
    config: { targets: [target, { ...target, priority: 10, weight: 10 }] },
  });
  assert.match(duplicate.errors.join('\n'), /同一目标不能重复添加/);
}

function assertNewAiConfigWarnings({ disabled, noKey }) {
  const target = (resourceId) => ({
    resourceId,
    model: 'claude-sonnet-4-5',
    type: 'chat',
    priority: 10,
    weight: 10,
  });
  const warnings = normalizeAggregateInput({
    name: '不可用目标',
    slug: 'ai-unavailable',
    kind: 'ai',
    config: { targets: [target(disabled.id), target(noKey.id)] },
  });
  assert.deepEqual(warnings.errors, []);
  const text = warnings.warnings.join('\n');
  assert.match(text, /「目标乙」停用，请求时会跳过/);
  assert.match(text, /「缺密钥」还没有配置 API Key，请求时会跳过/);
  assert.match(text, /全部目标当前不可用，请求时会返回 503/);
}

test('normalizeAggregateInput 新 AI 配置：mode/targets/预算与自动密钥', () => {
  const fixtures = newAiConfigFixtures();
  assertNewAiConfigHappy(fixtures);
  assertNewAiConfigErrors(fixtures);
  assertNewAiConfigTargetErrors(fixtures);
  assertNewAiConfigWarnings(fixtures);
});

function assertLegacyPrimaryAndNormal(first, second) {
  const primary = normalizeAggregateInput({
    name: '旧 first',
    slug: 'ai-legacy-first',
    kind: 'ai',
    accessToken: 'legacy-token-123456',
    config: { modelIds: [first.id, second.id], strategy: 'first', failover: false },
  });
  assert.deepEqual(primary.errors, []);
  assert.equal(primary.value.config.mode, 'primary_backup');
  assert.equal(Object.hasOwn(primary.value.config, 'scene'), false);
  assert.deepEqual(
    primary.value.config.targets.map((target) => [
      target.resourceId,
      target.priority,
      target.weight,
    ]),
    [
      [first.id, 100, 10],
      [second.id, 99, 10],
    ],
  );
  for (const key of ['modelIds', 'strategy', 'failover', 'modelWeights']) {
    assert.equal(Object.hasOwn(primary.value.config, key), false, key);
  }

  const regular = normalizeAggregateInput({
    name: '旧 normal',
    slug: 'ai-legacy-normal',
    kind: 'ai',
    accessToken: 'legacy-token-123456',
    config: { modelIds: [first.id, second.id], strategy: 'normal' },
  });
  assert.equal(regular.value.config.mode, 'regular');
  assert.deepEqual(
    regular.value.config.targets.map((target) => target.priority),
    [100, 99],
  );
}

function assertLegacyWeightedAndZero(first, second) {
  const weighted = normalizeAggregateInput({
    name: '旧 weighted',
    slug: 'ai-legacy-weighted',
    kind: 'ai',
    accessToken: 'legacy-token-123456',
    config: {
      modelIds: [first.id, second.id],
      strategy: 'weighted',
      modelWeights: { [String(first.id)]: '5', [String(second.id)]: 101 },
    },
  });
  assert.equal(weighted.value.config.mode, 'regular');
  assert.deepEqual(
    weighted.value.config.targets.map((target) => [target.priority, target.weight]),
    [
      [10, 5],
      [10, 100],
    ],
  );
  assert.ok(!weighted.warnings.some((warning) => /权重/.test(warning)));

  for (const strategy of ['random', 'round_robin', 'unknown']) {
    const result = normalizeAggregateInput({
      name: `旧 ${strategy}`,
      slug: `ai-legacy-${strategy}`,
      kind: 'ai',
      accessToken: 'legacy-token-123456',
      config: { modelIds: [first.id], strategy },
    });
    assert.equal(result.value.config.mode, 'regular', strategy);
    assert.equal(result.value.config.targets[0].priority, 10);
  }

  const zero = normalizeAggregateInput({
    name: '零目标旧聚合',
    slug: 'ai-legacy-zero',
    kind: 'ai',
    accessToken: 'legacy-token-123456',
    config: { modelIds: [], strategy: 'first' },
  });
  assert.match(zero.errors.join('\n'), /请至少添加一个目标/);
}

test('旧 payload 一次性升级为目标并按 §4 派生', () => {
  const first = addAiResource({ name: '旧主模型' });
  const second = addAiResource({ name: '旧备模型' });
  assertLegacyPrimaryAndNormal(first, second);
  assertLegacyWeightedAndZero(first, second);
});

function insertLegacyReadAggregate(first, second) {
  return insertAggregate({
    slug: 'ai-legacy-read',
    name: '旧读取聚合',
    kind: 'ai',
    collection: '',
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    accessToken: 'legacy-token-123456',
    config: {
      modelIds: [first.id, second.id],
      strategy: 'random',
      failover: false,
      modelWeights: { [String(first.id)]: 30 },
      scene: 'chat',
    },
  });
}

function assertLegacyReadView(read, first, second) {
  assert.equal(read.config.mode, 'regular');
  assert.equal(Object.hasOwn(read.config, 'scene'), false, '旧 scene 不回显');
  assert.deepEqual(
    read.config.targets.map((target) => [target.resourceId, target.priority, target.weight]),
    [
      [first.id, 10, 30],
      [second.id, 10, 10],
    ],
  );
  assert.deepEqual(read.config.modelIds, [first.id, second.id]);
  assert.equal(read.config.strategy, 'weighted');
  assert.equal(read.config.failover, false);
  assert.deepEqual(read.config.modelWeights, {
    [String(first.id)]: 30,
    [String(second.id)]: 10,
  });
  const stats = serializeAggregate(read).stats;
  assert.deepEqual(Object.keys(stats).sort(), [
    'enabledTargets',
    'healthy',
    'mode',
    'names',
    'targets',
  ]);
}

function assertLegacyReadAndSave(inserted, read) {
  const rawBefore = JSON.parse(
    db.prepare('SELECT config FROM aggregates WHERE id = ?').get(inserted.id).config,
  );
  assert.equal(rawBefore.strategy, 'random');
  assert.equal(Object.hasOwn(rawBefore, 'targets'), false);

  const renamed = normalizeAggregateInput({ name: '旧读取聚合改名' }, read);
  assert.deepEqual(renamed.errors, []);
  assert.equal(renamed.value.config.mode, 'regular');
  assert.deepEqual(renamed.value.config.targets, read.config.targets);
  for (const key of ['modelIds', 'strategy', 'failover', 'modelWeights']) {
    assert.deepEqual(renamed.value.config[key], read.config[key], key);
  }
}

test('读取路径派生 targets 但不写库；保存时旧键原值按读取口径保留', () => {
  const first = addAiResource({ name: '旧读取甲' });
  const second = addAiResource({ name: '旧读取乙' });
  const inserted = insertLegacyReadAggregate(first, second);
  const read = findAggregateById(inserted.id);
  assertLegacyReadView(read, first, second);
  assertLegacyReadAndSave(inserted, read);
});

function assertSingleResourceStats(saved, model) {
  const serialized = serializeAggregate(saved);
  assert.equal(serialized.publicPath, '/cc/ai-single-resource');
  assert.deepEqual(serialized.config.targets, [
    {
      resourceId: model.id,
      model: 'claude-sonnet-4-5',
      type: 'chat',
      priority: 10,
      weight: 10,
    },
  ]);
  assert.deepEqual(serialized.stats, {
    targets: 1,
    names: 1,
    healthy: 1,
    enabledTargets: 1,
    mode: 'regular',
  });
}

async function assertAiTargetPreview(model) {
  const preview = await previewAggregateConfig(
    {
      name: '预览目标',
      slug: 'ai-preview-targets',
      kind: 'ai',
      accessToken: 'preview-token-123456',
      config: {
        mode: 'regular',
        targets: [
          {
            resourceId: model.id,
            model: 'claude-sonnet-4-5',
            type: 'chat',
            priority: 50,
            weight: 30,
          },
        ],
        scene: 'all',
      },
    },
    'https://deck.example',
  );
  assert.equal(preview.kind, 'ai');
  const content = JSON.parse(preview.content);
  assert.equal(content.gateway, 'https://deck.example/cc/ai-preview-targets');
  assert.equal(content.mode, 'regular');
  assert.equal(Object.hasOwn(content, 'scene'), false, '公开预览不输出旧 scene');
  assert.equal(content.targets.length, 1);
  assert.equal(content.targets[0].model, 'claude-sonnet-4-5');
  assert.deepEqual(content.targets[0].mappings, ['claude-sonnet-4-5']);
  assert.equal(content.targets[0].priority, 50);
  assert.equal(content.targets[0].weight, 30);
  assert.deepEqual(preview.stats, {
    targets: 1,
    names: 1,
    healthy: 1,
    enabledTargets: 1,
    mode: 'regular',
  });
  assert.doesNotMatch(preview.content, /aiKeyCipher|baseUrl|apiKey|v1\.test\.encrypted/);
}

test('单资源 AI 聚合生成公开路径、目标统计与预览', async () => {
  const model = addAiResource({ name: '单资源发布模型' });
  const result = normalizeAggregateInput({
    name: '单资源网关',
    slug: 'ai-single-resource',
    kind: 'ai',
    config: { modelIds: [model.id] },
  });
  assert.deepEqual(result.errors, []);
  assert.match(result.value.accessToken, /^sk-[A-Za-z0-9]{48}$/);
  assert.match(result.warnings.join('\n'), /已自动生成/);
  const saved = insertAggregate(result.value);
  assertSingleResourceStats(saved, model);
  await assertAiTargetPreview(model);
});

test('AI 目标权重不新增数据库列，config 仍是 JSON', () => {
  const columns = db
    .prepare('PRAGMA table_info(aggregates)')
    .all()
    .map((column) => column.name);
  assert.ok(columns.includes('config'));
  assert.ok(!columns.some((name) => /weight|priority/i.test(name)));

  const model = addAiResource({ name: 'schema 模型' });
  const normalized = normalizeAggregateInput({
    name: 'schema 聚合',
    slug: 'ai-schema',
    kind: 'ai',
    config: {
      mode: 'regular',
      targets: [
        {
          resourceId: model.id,
          model: 'claude-sonnet-4-5',
          type: 'chat',
          priority: 42,
          weight: 77,
        },
      ],
      scene: 'all',
    },
  });
  assert.deepEqual(normalized.errors, []);
  const inserted = insertAggregate(normalized.value);
  const raw = db.prepare('SELECT config FROM aggregates WHERE id = ?').get(inserted.id);
  assert.equal(typeof raw.config, 'string');
  assert.deepEqual(JSON.parse(raw.config).targets[0].priority, 42);
  assert.deepEqual(JSON.parse(raw.config).targets[0].weight, 77);
});

test('TVBox 聚合输出 urls 多仓索引，多仓资源展开、本机单源使用聚合自有子地址', async () => {
  await runTvboxIndexAggregateTest();
});

async function runTvboxIndexAggregateTest() {
  const { single, multi } = createTvboxIndexFixtures();
  const { aggregate, normalized, config } = await assertTvboxIndexBody(single, multi);
  await assertTvboxIndexMemoryCache(aggregate, config);
  assertTvboxIndexPreview(normalized, aggregate, config);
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
  assert.equal(config.urls.length, 3);
  assert.equal(config.urls[0].name, '本机单源');
  // 单配置资源改为 TVBox 聚合自有子地址：不透明 key，不出现资源 slug/token。
  assert.match(
    config.urls[0].url,
    /^https:\/\/deck\.example\/tvbox\/tvbox-index\/source\/[0-9a-f]{16}\.json$/,
  );
  assert.ok(!config.urls[0].url.includes('tvbox-single'));
  assert.ok(!config.urls[0].url.includes('token='));
  assert.deepEqual(config.urls.slice(1), [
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

function assertTvboxIndexPreview(normalized, aggregate, config) {
  // 预览与实际输出同源：单配置子地址也需要聚合上下文（slug/id）才能生成。
  const preview = previewTvboxAggregate(normalized.value.config, 'https://deck.example', aggregate);
  assert.deepEqual(preview.config, config);
  assert.deepEqual(
    preview.urls.map((item) => Object.keys(item).sort()),
    [
      ['multiRepo', 'name', 'resourceName', 'url'],
      ['multiRepo', 'name', 'resourceName', 'url'],
      ['multiRepo', 'name', 'resourceName', 'url'],
    ],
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
  assert.deepEqual(
    config.lives.map((live) => live.name),
    ['A 直播'],
  );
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
    ['单仓 A', '单仓 B'],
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
    ['本机单源', '版本 A'],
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
    ['本机单源', '版本 B'],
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
    ['版本 B'],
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

test('TVBox 聚合跳过停用资源并保留旧版远程地址与聚合访问密钥', async () => {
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
    accessToken: 'tvbox-agg-token',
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
  const urls = JSON.parse(result.body).urls;
  assert.equal(urls.length, 2);
  assert.equal(urls[0].name, '受保护源');
  // 子地址使用 TVBox 聚合自身 token；资源自身 token 绝不进入索引。
  assert.match(
    urls[0].url,
    /^https:\/\/deck\.example\/tvbox\/tvbox-legacy\/source\/[0-9a-f]{16}\.json\?token=tvbox-agg-token$/,
  );
  assert.ok(!urls[0].url.includes('protected-source'));
  assert.ok(!result.body.includes('secret-token-123'));
  assert.deepEqual(urls[1], { name: '旧版远程地址', url: 'https://legacy.example.com/tvbox.json' });
  assert.equal(result.stats.sourceErrors, 1);
  assert.match(result.warnings.join('\n'), /「停用源」已停用/);
  assert.match(result.warnings.join('\n'), /不是 TVBox 源/);
  assert.ok(!result.warnings.join('\n').includes('会包含该密钥'));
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
      err instanceof HttpError && err.status === 502 && /没有启用中的 TVBox 源/.test(err.message),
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
    ],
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
    shadowrocket: 'V2Ray',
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
  const shadow = formats.find((format) => format.id === 'shadowrocket');
  assert.equal(shadow.ext, 'txt', 'shadowrocket ext 为 txt');
  assert.equal(shadow.contentType, 'text/plain; charset=utf-8', 'shadowrocket content-type');
  assert.equal(shadow.description, 'Base64 URI 列表', 'shadowrocket 描述');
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
    通用订阅: 'default',
  };
  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(resolveAggregateFormat(input)?.id, expected, `别名 ${input}`);
  }
  assert.equal(resolveAggregateFormat('不存在的格式'), null);
});
