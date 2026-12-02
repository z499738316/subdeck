// AC-04 发布口径转换（合成旧形状）：token 清空/拷贝、自动单资源聚合、覆盖判定、
// AI 模型兜底、一次 marker、缓存清理、数据不删与二次幂等。
// 直接调用迁移函数（启动时同一注册入口），不启动 server、不写生产。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-publish-conv-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_MCP_SCHEDULER = '0';
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const { db } = await import('../src/db.js');
const { PUBLISH_CONVERSION_MARKER, runPublishConversionMigration } =
  await import('../src/db/migrations/publish-conversion.js');

const AI_TYPES = [
  ['chat', 'chat'],
  ['embedding', 'embedding'],
  ['rerank', 'rerank'],
  ['tts', 'speech'],
  ['asr', 'speech'],
  ['image', 'image'],
  ['video', 'video'],
  ['moderation', 'moderation'],
];

function stamp() {
  return new Date().toISOString();
}

function insertResource({
  slug,
  name,
  kind,
  ruleType = '',
  behavior = 'classical',
  format = 'text',
  content = '',
  accessToken = null,
  enabled = 1,
  aiModel = '',
  aiModels = '[]',
  aiModelType = '',
  aiKey = '',
}) {
  const at = stamp();
  const result = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, rule_type, behavior, format, interval, description, content,
         access_token, enabled, revision, created_at, updated_at,
         ai_model, ai_models, ai_model_type, ai_key)
       VALUES (?, ?, ?, ?, ?, ?, 86400, '', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      slug,
      name,
      kind,
      ruleType,
      behavior,
      format,
      content,
      accessToken,
      enabled,
      at,
      at,
      aiModel,
      aiModels,
      aiModelType,
      aiKey,
    );
  return Number(result.lastInsertRowid);
}

function insertAggregate({
  slug,
  name,
  kind,
  config = {},
  ruleIds = [],
  token = null,
  enabled = 1,
  hidden = 0,
  cachedContent = null,
}) {
  const at = stamp();
  const result = db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, collection, config, rule_ids, rule_policies, options,
         access_token, enabled, hidden, revision, cached_content, cached_at, created_at, updated_at)
       VALUES (?, ?, ?, '', ?, ?, '{}', '{}', ?, ?, ?, 1, ?, ?, ?, ?)`,
    )
    .run(
      slug,
      name,
      kind,
      JSON.stringify(config),
      JSON.stringify(ruleIds),
      token,
      enabled,
      hidden,
      cachedContent,
      cachedContent ? at : null,
      at,
      at,
    );
  return Number(result.lastInsertRowid);
}

function count(sql, ...params) {
  return db.prepare(sql).get(...params).n;
}

function keySet() {
  return db
    .prepare('SELECT key, value FROM settings ORDER BY key')
    .all()
    .map((row) => `${row.key}=${row.value}`);
}

function tokenOf(resourceId) {
  return db.prepare('SELECT access_token FROM resources WHERE id = ?').get(resourceId).access_token;
}

function autoAggregateFor(kind, memberPredicate) {
  return db
    .prepare("SELECT * FROM aggregates WHERE name LIKE '% · 单资源' AND kind = ? ORDER BY id")
    .all(kind)
    .map((row) => {
      const config = JSON.parse(row.config || '{}');
      let ids = [];
      if (kind === 'rules') ids = JSON.parse(row.rule_ids || '[]');
      else if (kind === 'file') ids = config.resourceIds || [];
      else if (kind === 'tvbox') ids = config.customResourceIds || [];
      else if (kind === 'book_source') ids = config.resourceIds || [];
      else if (kind === 'ai') {
        ids = Array.isArray(config.targets)
          ? config.targets.map((target) => Number(target?.resourceId))
          : config.modelIds || [];
      }
      return { row, config, ids };
    })
    .filter((item) => item.ids.some(memberPredicate));
}

let fixtures = null;
let before = null;

function resetMarkerAndSeedSettings() {
  db.prepare('DELETE FROM settings WHERE key = ?').run(PUBLISH_CONVERSION_MARKER);
  const set = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  set.run('public_base_url', 'https://legacy-settings.example');
  set.run('admin_username', 'legacy-admin');
  set.run('admin_password_hash', 'scrypt$legacy$hash');
  db.prepare(
    'INSERT INTO subscription_access_tokens (name, secret_encrypted, updated_at) VALUES (?, ?, ?)',
  ).run('legacy-sub', 'v1.legacy.cipher', stamp());
  db.prepare(
    `INSERT INTO audit_logs (created_at, action, target_type, target_id, target_name, detail)
     VALUES (?, 'legacy.audit', 'resource', 1, '旧审计', '{}')`,
  ).run(stamp());
  db.prepare(
    `INSERT INTO access_logs (created_at, kind, target_type, target_id, target_name, status)
     VALUES (?, 'rules', 'resource', 1, '旧访问', 200)`,
  ).run(stamp());
}

function seedRuleAndContentResources() {
  return {
    ruleProxy: insertResource({
      slug: 'legacy-rule-proxy',
      name: '旧代理规则',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'domain',
      format: 'yaml',
      content: 'DOMAIN-SUFFIX,old-rule.example,PROXY\n',
      accessToken: 'old-rule-token A+/= &中',
    }),
    ruleReplace: insertResource({
      slug: 'legacy-rule-replace',
      name: '旧净化规则',
      kind: 'rules',
      ruleType: 'replace',
      content: '[]',
      accessToken: 'old-replace-token',
    }),
    ruleToc: insertResource({
      slug: 'legacy-rule-toc',
      name: '旧目录规则',
      kind: 'rules',
      ruleType: 'toc',
      content: '[]',
    }),
    tvbox: insertResource({
      slug: 'legacy-tvbox',
      name: '旧 TVBox 源',
      kind: 'tvbox_json',
      format: 'json',
      content: JSON.stringify({ sites: [], lives: [] }),
      accessToken: 'old-tvbox-token',
    }),
  };
}

function seedFileResources() {
  return {
    book: insertResource({
      slug: 'legacy-book',
      name: '旧书源',
      kind: 'legado_book_source',
      content: '[]',
      accessToken: 'old-book-token',
    }),
    opml: insertResource({
      slug: 'legacy-opml',
      name: '旧 OPML',
      kind: 'opml',
      content: JSON.stringify({ version: 1, title: '旧', feeds: [] }),
      accessToken: 'old-opml-token',
    }),
    raw: insertResource({
      slug: 'legacy-raw',
      name: '旧 raw',
      kind: 'raw',
      content: 'legacy raw\n',
      accessToken: 'old-raw-token',
    }),
  };
}

function seedAiResources() {
  const ai = {};
  for (const [type] of AI_TYPES) {
    ai[type] = insertResource({
      slug: `legacy-ai-${type}`,
      name: `旧 AI ${type}`,
      kind: 'ai_model',
      accessToken: type === 'embedding' ? 'old-ai-embedding-token' : null,
      aiModel: `legacy-${type}-model`,
      aiModels: '[]',
      aiModelType: type,
      aiKey: type === 'chat' ? 'v1.legacy-ai-key-cipher' : '',
    });
  }
  const aiKeyCipher = 'v1.legacy-ai-key-cipher';
  db.prepare(
    'INSERT INTO ai_upstream_keys (resource_id, name, key_cipher, created_at) VALUES (?, ?, ?, ?)',
  ).run(ai.chat, '旧密钥', aiKeyCipher, stamp());
  return { ai, aiKeyCipher };
}

function seedMiscResources() {
  return {
    aiInvalid: insertResource({
      slug: 'legacy-ai-invalid',
      name: '旧 AI 无模型',
      kind: 'ai_model',
      aiModel: '',
      aiModels: '[]',
      accessToken: 'old-invalid-ai-token',
    }),
    aiValid: insertResource({
      slug: 'legacy-ai-valid',
      name: '旧 AI 已有模型',
      kind: 'ai_model',
      aiModel: 'mirror-model',
      aiModels: JSON.stringify([
        { model: 'user-model', mappings: ['user-model'], enabled: true, type: 'chat' },
      ]),
      accessToken: 'old-valid-ai-token',
    }),
    unknown: insertResource({
      slug: 'legacy-unknown-kind',
      name: '旧未知类型',
      kind: 'mystery_kind',
      accessToken: 'old-unknown-token',
    }),
    emptyName: insertResource({
      slug: 'legacy-empty-name',
      name: '',
      kind: 'raw',
      content: 'empty name\n',
      accessToken: 'old-empty-name-token',
    }),
  };
}

function seedCoveredRules() {
  return {
    coveredRule: insertResource({
      slug: 'legacy-covered-rule',
      name: '已覆盖规则',
      kind: 'rules',
      ruleType: 'proxy',
      content: 'DOMAIN,covered.example,PROXY\n',
      accessToken: 'old-covered-rule-token',
    }),
    disabledCoveredRule: insertResource({
      slug: 'legacy-disabled-covered-rule',
      name: '仅停用聚合覆盖规则',
      kind: 'rules',
      ruleType: 'proxy',
      content: 'DOMAIN,disabled-covered.example,PROXY\n',
      accessToken: 'old-disabled-covered-token',
    }),
    profileResource: insertResource({
      slug: 'legacy-profile-resource',
      name: 'profile 直接引用规则',
      kind: 'rules',
      ruleType: 'proxy',
      content: 'DOMAIN,profile-resource.example,PROXY\n',
      accessToken: 'old-profile-resource-token',
    }),
    profileAggregateMember: insertResource({
      slug: 'legacy-profile-agg-member',
      name: 'profile 聚合传递规则',
      kind: 'rules',
      ruleType: 'proxy',
      content: 'DOMAIN,profile-agg-member.example,PROXY\n',
      accessToken: 'old-profile-agg-member-token',
    }),
  };
}

function seedCoveredNonRules() {
  return {
    coveredBook: insertResource({
      slug: 'legacy-covered-book',
      name: '已覆盖书源',
      kind: 'legado_book_source',
      content: '[]',
      accessToken: 'old-covered-book-token',
    }),
    disabledTvbox: insertResource({
      slug: 'legacy-disabled-tvbox',
      name: '仅停用 TVBox 覆盖',
      kind: 'tvbox_json',
      format: 'json',
      content: JSON.stringify({ sites: [], lives: [] }),
      accessToken: 'old-disabled-tvbox-token',
    }),
    coveredAi: insertResource({
      slug: 'legacy-covered-ai',
      name: '已覆盖 AI',
      kind: 'ai_model',
      aiModel: 'covered-model',
      aiModels: '[]',
      aiModelType: 'chat',
      accessToken: 'old-covered-ai-token',
    }),
    coveredOpml: insertResource({
      slug: 'legacy-covered-opml',
      name: '已覆盖 OPML',
      kind: 'opml',
      content: JSON.stringify({ version: 1, title: '覆盖', feeds: [] }),
      accessToken: 'old-covered-opml-token',
    }),
  };
}

function seedRuleCoverageAggregates(r) {
  return {
    rulesEnabled: insertAggregate({
      slug: 'legacy-agg-rules-enabled',
      name: '旧启用规则聚合',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [r.coveredRule],
      token: 'keep-agg-token',
      cachedContent: 'legacy cached content',
    }),
    rulesDisabled: insertAggregate({
      slug: 'legacy-agg-rules-disabled',
      name: '旧停用规则聚合',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [r.disabledCoveredRule],
      enabled: 0,
    }),
    bookAll: insertAggregate({
      slug: 'legacy-agg-book-all',
      name: '旧书源全量聚合',
      kind: 'book_source',
      config: { mode: 'all', healthFilter: 'all' },
    }),
    tvboxDisabled: insertAggregate({
      slug: 'legacy-agg-tvbox-disabled',
      name: '旧停用 TVBox 聚合',
      kind: 'tvbox',
      config: { sources: [], customResourceIds: [r.disabledTvbox] },
      enabled: 0,
    }),
  };
}

function seedContentCoverageAggregates(r) {
  return {
    aiEnabled: insertAggregate({
      slug: 'legacy-agg-ai-enabled',
      name: '旧启用 AI 聚合',
      kind: 'ai',
      config: { modelIds: [r.coveredAi], scene: 'chat' },
    }),
    fileEnabled: insertAggregate({
      slug: 'legacy-agg-file-enabled',
      name: '旧启用文件聚合',
      kind: 'file',
      config: { format: 'opml', resourceIds: [r.coveredOpml] },
    }),
    hiddenSubstore: insertAggregate({
      slug: 'legacy-agg-hidden',
      name: '旧隐藏订阅',
      kind: 'substore',
      token: 'hidden-substore-token',
      hidden: 1,
    }),
  };
}

function seedProfileAggregates(r) {
  const rulesAggregateMember = insertAggregate({
    slug: 'legacy-agg-rules-member',
    name: '旧规则聚合成员',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [r.profileAggregateMember],
  });
  return {
    rulesAggregateMember,
    profileResource: insertAggregate({
      slug: 'legacy-agg-profile-resource',
      name: '旧 profile 资源源',
      kind: 'profile',
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: r.profileResource }],
        groups: [],
        final: 'DIRECT',
      },
    }),
    profileAggregateSource: insertAggregate({
      slug: 'legacy-agg-profile-aggregate',
      name: '旧 profile 聚合源',
      kind: 'profile',
      config: {
        subscriptions: [],
        rules: [{ type: 'aggregate', id: rulesAggregateMember }],
        groups: [],
        final: 'DIRECT',
      },
    }),
  };
}

function seedCachesAndVersions(r, a) {
  db.prepare(
    `INSERT INTO aggregate_tvbox_cache (aggregate_id, content, cached_at, signature)
     VALUES (?, ?, ?, 'legacy-signature')`,
  ).run(a.rulesEnabled, '{"urls":[{"name":"old","url":"/tvbox/legacy-tvbox.json"}]}', stamp());
  db.prepare(
    `INSERT INTO resource_versions
      (resource_id, version_no, created_at, actor, source, content_bytes, content_hash, summary)
     VALUES (?, 1, ?, 'legacy', 'manual', 1, 'legacy-hash', '{}')`,
  ).run(r.ruleProxy, stamp());
  db.prepare(
    `INSERT INTO aggregate_versions
      (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash, summary)
     VALUES (?, 1, ?, 'legacy', 'manual', 1, 'legacy-hash', '{}')`,
  ).run(a.rulesEnabled, stamp());
}

function captureBefore(r, a) {
  return {
    resources: count('SELECT COUNT(*) AS n FROM resources'),
    resourceIds: db
      .prepare('SELECT id FROM resources ORDER BY id')
      .all()
      .map((row) => row.id),
    aggregates: count('SELECT COUNT(*) AS n FROM aggregates'),
    settings: keySet(),
    subscriptionTokens: count('SELECT COUNT(*) AS n FROM subscription_access_tokens'),
    aiUpstreamKeys: count('SELECT COUNT(*) AS n FROM ai_upstream_keys'),
    resourceVersions: count('SELECT COUNT(*) AS n FROM resource_versions'),
    aggregateVersions: count('SELECT COUNT(*) AS n FROM aggregate_versions'),
    auditLogs: count('SELECT COUNT(*) AS n FROM audit_logs'),
    accessLogs: count('SELECT COUNT(*) AS n FROM access_logs'),
    validAiModels: db.prepare('SELECT ai_models FROM resources WHERE id = ?').get(r.aiValid)
      .ai_models,
    aiKeyCipher: db
      .prepare('SELECT key_cipher FROM ai_upstream_keys WHERE resource_id = ?')
      .get(r.ai.chat).key_cipher,
    cachedContent: db
      .prepare('SELECT cached_content FROM aggregates WHERE id = ?')
      .get(a.rulesEnabled).cached_content,
    aiKeyColumn: db.prepare('SELECT ai_key FROM resources WHERE id = ?').get(r.ai.chat).ai_key,
  };
}

test.before(() => {
  // 初始 import 已建好当前 schema 并写入其他迁移的一次性数据；删除本任务 marker，
  // 让数据库回到“2.5.14 旧格式 + 新代码首次启动前”。
  resetMarkerAndSeedSettings();
  const r = {
    ...seedRuleAndContentResources(),
    ...seedFileResources(),
    ...seedAiResources(),
    ...seedMiscResources(),
    ...seedCoveredRules(),
    ...seedCoveredNonRules(),
  };
  const a = {
    ...seedRuleCoverageAggregates(r),
    ...seedContentCoverageAggregates(r),
    ...seedProfileAggregates(r),
  };
  seedCachesAndVersions(r, a);
  fixtures = { r, a };
  before = captureBefore(r, a);
});

test.after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function assertResourceSetPreserved() {
  assert.equal(count('SELECT COUNT(*) AS n FROM resources'), before.resources, '资源总数不变');
  assert.deepEqual(
    db
      .prepare('SELECT id FROM resources ORDER BY id')
      .all()
      .map((row) => row.id),
    before.resourceIds,
    '资源 ID 集合不变',
  );
  assert.equal(
    count(
      "SELECT COUNT(*) AS n FROM resources WHERE access_token IS NOT NULL AND access_token <> ''",
    ),
    0,
    '所有资源 token 为空',
  );
}

function assertAutoSlug(kind, slug) {
  const pattern =
    kind === 'rules'
      ? /^rules(-replace|-toc)?-[a-z0-9]{8}$/
      : kind === 'tvbox'
        ? /^tvbox-agg-[a-z0-9]{8}$/
        : kind === 'book_source'
          ? /^booksrc-agg-[a-z0-9]{8}$/
          : /^file-[a-z0-9]{8}$/;
  assert.match(slug, pattern);
}

function assertBasicAutoAggregates(r) {
  const created = count("SELECT COUNT(*) AS n FROM aggregates WHERE name LIKE '% · 单资源'");
  assert.equal(created, 18, '未覆盖且可发布的资源各建 1 个聚合');
  assert.equal(
    count('SELECT COUNT(*) AS n FROM aggregates') - before.aggregates,
    created,
    '唯一新增来源是自动聚合',
  );
  // 旧 token 逐字节拷贝（不 trim/不重编码）；无 token 的保持空。
  const expectations = [
    ['rules', r.ruleProxy, 'old-rule-token A+/= &中', '旧代理规则 · 单资源'],
    ['rules', r.ruleReplace, 'old-replace-token', '旧净化规则 · 单资源'],
    ['rules', r.ruleToc, null, '旧目录规则 · 单资源'],
    ['tvbox', r.tvbox, 'old-tvbox-token', '旧 TVBox 源 · 单资源'],
    ['file', r.opml, 'old-opml-token', '旧 OPML · 单资源'],
    ['file', r.raw, 'old-raw-token', '旧 raw · 单资源'],
    ['file', r.emptyName, 'old-empty-name-token', `资源 #${r.emptyName} · 单资源`],
  ];
  for (const [kind, resourceId, token, name] of expectations) {
    const matches = autoAggregateFor(kind, (id) => id === resourceId);
    assert.equal(matches.length, 1, `${kind} 资源 #${resourceId}`);
    assert.equal(matches[0].row.name, name);
    assert.equal(matches[0].row.access_token, token, `资源 #${resourceId} token`);
    assert.equal(matches[0].row.enabled, 1);
    assert.equal(matches[0].row.hidden, 0);
    assert.equal(matches[0].row.revision, 1);
    assertAutoSlug(kind, matches[0].row.slug);
    assert.equal(tokenOf(resourceId) ?? '', '', `资源 #${resourceId} token 已清空`);
  }
}

function assertAutoAggregateConfigs(r) {
  const proxy = autoAggregateFor('rules', (id) => id === r.ruleProxy)[0];
  assert.deepEqual(proxy.config, { ruleType: 'proxy', behavior: 'domain', format: 'yaml' });
  const replace = autoAggregateFor('rules', (id) => id === r.ruleReplace)[0];
  assert.deepEqual(replace.config, { ruleType: 'replace' });
  const tvbox = autoAggregateFor('tvbox', (id) => id === r.tvbox)[0];
  assert.deepEqual(tvbox.config, {
    version: 1,
    sources: [],
    customResourceIds: [r.tvbox],
    options: {},
  });
  assert.equal(autoAggregateFor('file', (id) => id === r.opml)[0].config.format, 'opml');
  assert.equal(autoAggregateFor('file', (id) => id === r.raw)[0].config.format, 'raw');
}

function assertCoverageAndInvalid(r) {
  // 覆盖：启用聚合/profile 传递/书源 mode=all/AI/file 均不建新聚合；停用聚合不算。
  for (const [kind, id] of [
    ['rules', r.coveredRule],
    ['book_source', r.book],
    ['book_source', r.coveredBook],
    ['rules', r.profileResource],
    ['rules', r.profileAggregateMember],
    ['ai', r.coveredAi],
    ['file', r.coveredOpml],
  ]) {
    assert.equal(autoAggregateFor(kind, (memberId) => memberId === id).length, 0, `${kind} #${id}`);
    assert.equal(tokenOf(id) ?? '', '', `覆盖资源 #${id} token 清空`);
  }
  assert.equal(autoAggregateFor('rules', (id) => id === r.disabledCoveredRule).length, 1);
  assert.equal(autoAggregateFor('tvbox', (id) => id === r.disabledTvbox).length, 1);
  // 确定性无效：未知 kind / AI 无模型 → 不建聚合、清 token。
  assert.equal(
    autoAggregateFor('rules', (id) => id === r.unknown).length +
      autoAggregateFor('ai', (id) => id === r.aiInvalid).length,
    0,
  );
  assert.equal(tokenOf(r.unknown) ?? '', '');
  assert.equal(tokenOf(r.aiInvalid) ?? '', '');
}

function assertAiScenes(r) {
  for (const [type] of AI_TYPES) {
    const resourceId = r.ai[type];
    const matches = autoAggregateFor('ai', (id) => id === resourceId);
    assert.equal(matches.length, 1, type);
    const config = matches[0].config;
    // 自动创建直接写新 config：主备、全部模型行各一个目标、默认优先级/权重。
    assert.equal(config.mode, 'primary_backup', type);
    assert.equal(Object.hasOwn(config, 'scene'), false, `${type} 不写旧 scene`);
    assert.deepEqual(config.targets, [
      {
        resourceId,
        model: `legacy-${type}-model`,
        type,
        priority: 10,
        weight: 10,
      },
    ]);
    for (const key of ['modelIds', 'strategy', 'failover', 'modelWeights']) {
      assert.equal(Object.hasOwn(config, key), false, `${type} 不应写旧键 ${key}`);
    }
    assert.equal(tokenOf(resourceId) ?? '', '');
  }
  // 旧 AI 聚合 config 按 §4 展开为目标，旧键原值保留。
  const converted = db
    .prepare("SELECT config FROM aggregates WHERE slug = 'legacy-agg-ai-enabled'")
    .get();
  const config = JSON.parse(converted.config);
  assert.equal(config.mode, 'regular');
  assert.deepEqual(config.targets, [
    {
      resourceId: r.coveredAi,
      model: 'covered-model',
      type: 'chat',
      priority: 10,
      weight: 10,
    },
  ]);
  assert.deepEqual(config.modelIds, [r.coveredAi]);
  assert.equal(config.strategy, undefined);
  assert.equal(Object.hasOwn(config, 'scene'), false, '旧 scene 不进入迁移后的 config');
}

function assertAiTokensAndModels(r) {
  const generatedTokens = AI_TYPES.filter(([type]) => type !== 'embedding').map(
    ([type]) => autoAggregateFor('ai', (id) => id === r.ai[type])[0].row.access_token,
  );
  for (const token of generatedTokens) {
    assert.match(token, /^sk-[A-Za-z0-9]{48}$/, 'AI 自动 token 应为 sk-+48 位 base62');
  }
  assert.equal(new Set(generatedTokens).size, generatedTokens.length, '随机 token 不重复');
  assert.equal(
    autoAggregateFor('ai', (id) => id === r.ai.embedding)[0].row.access_token,
    'old-ai-embedding-token',
  );
  assert.equal(
    autoAggregateFor('ai', (id) => id === r.aiValid)[0].row.access_token,
    'old-valid-ai-token',
  );
  assert.equal(
    db.prepare('SELECT ai_models FROM resources WHERE id = ?').get(r.aiValid).ai_models,
    before.validAiModels,
    '已有有效 ai_models 字节不变',
  );
  assert.equal(
    db.prepare('SELECT ai_key FROM resources WHERE id = ?').get(r.ai.chat).ai_key,
    before.aiKeyColumn,
    '旧 ai_key 列不被迁移改写/清空',
  );
  assert.equal(before.aiKeyColumn, 'v1.legacy-ai-key-cipher');
}

function assertPreservedData(r, a) {
  // 缓存清理、旧聚合/设置/密钥/版本/日志不删，marker 恰 1。
  assert.equal(count('SELECT COUNT(*) AS n FROM aggregate_tvbox_cache'), 0);
  assert.equal(
    db.prepare('SELECT cached_content FROM aggregates WHERE id = ?').get(a.rulesEnabled)
      .cached_content,
    before.cachedContent,
  );
  assert.equal(
    db.prepare('SELECT access_token FROM aggregates WHERE id = ?').get(a.rulesEnabled).access_token,
    'keep-agg-token',
    '已有聚合 token 不变',
  );
  assert.equal(
    db.prepare('SELECT access_token FROM aggregates WHERE id = ?').get(a.hiddenSubstore)
      .access_token,
    'hidden-substore-token',
  );
  const afterSettings = keySet();
  assert.equal(afterSettings.length, before.settings.length + 1);
  for (const entry of before.settings) {
    assert.ok(afterSettings.includes(entry), `旧设置保持不变：${entry.split('=')[0]}`);
  }
  assert.equal(
    count('SELECT COUNT(*) AS n FROM settings WHERE key = ?', PUBLISH_CONVERSION_MARKER),
    1,
  );
  assert.equal(
    count('SELECT COUNT(*) AS n FROM subscription_access_tokens'),
    before.subscriptionTokens,
  );
  assert.equal(count('SELECT COUNT(*) AS n FROM ai_upstream_keys'), before.aiUpstreamKeys);
  assert.equal(
    db.prepare('SELECT key_cipher FROM ai_upstream_keys WHERE resource_id = ?').get(r.ai.chat)
      .key_cipher,
    before.aiKeyCipher,
  );
  assert.equal(count('SELECT COUNT(*) AS n FROM resource_versions'), before.resourceVersions);
  assert.equal(count('SELECT COUNT(*) AS n FROM aggregate_versions'), before.aggregateVersions);
  assert.equal(count('SELECT COUNT(*) AS n FROM audit_logs'), before.auditLogs);
  assert.equal(count('SELECT COUNT(*) AS n FROM access_logs'), before.accessLogs);
  assert.equal(count("SELECT COUNT(*) AS n FROM aggregates WHERE kind = 'substore'"), 1);
}

test('首次迁移：自动单资源聚合、token 拷贝/清空、覆盖判定与 AI 聚合', () => {
  const result = runPublishConversionMigration({});
  assert.equal(result.failed, 0);
  assert.equal(result.skipped, undefined);
  const { r, a } = fixtures;
  assertResourceSetPreserved();
  assertBasicAutoAggregates(r);
  assertAutoAggregateConfigs(r);
  assertCoverageAndInvalid(r);
  assertAiScenes(r);
  assertAiTokensAndModels(r);
  assertPreservedData(r, a);
});

test('第二次迁移：marker 生效，0 新建 / 0 清空 / 0 变更', () => {
  const aggregatesBefore = count('SELECT COUNT(*) AS n FROM aggregates');
  const markerBefore = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(PUBLISH_CONVERSION_MARKER).value;
  const second = runPublishConversionMigration({});
  assert.deepEqual(second, {
    skipped: true,
    aiAggregatesConverted: 0,
    aiAggregateExceptions: 0,
  });
  assert.equal(count('SELECT COUNT(*) AS n FROM aggregates'), aggregatesBefore);
  assert.equal(
    db.prepare('SELECT value FROM settings WHERE key = ?').get(PUBLISH_CONVERSION_MARKER).value,
    markerBefore,
  );
  assert.equal(
    count(
      "SELECT COUNT(*) AS n FROM resources WHERE access_token IS NOT NULL AND access_token <> ''",
    ),
    0,
  );
});

test('删除自动聚合后重跑不重建（一次性 marker）', () => {
  const created = db.prepare("SELECT id FROM aggregates WHERE name = '旧代理规则 · 单资源'").get();
  assert.ok(created);
  db.prepare('DELETE FROM aggregates WHERE id = ?').run(created.id);
  const countAfterDelete = count('SELECT COUNT(*) AS n FROM aggregates');
  runPublishConversionMigration({});
  assert.equal(count('SELECT COUNT(*) AS n FROM aggregates'), countAfterDelete);
  assert.equal(
    count('SELECT COUNT(*) AS n FROM aggregates WHERE id = ?', created.id),
    0,
    '已删除的自动聚合不会被重建',
  );
});

function seedLateAiAggregates() {
  const { r } = fixtures;
  const zeroId = insertAggregate({
    slug: 'legacy-ai-zero-late',
    name: '零目标旧 AI 聚合',
    kind: 'ai',
    token: 'zero-agg-token',
    config: { modelIds: [], strategy: 'first', failover: false },
  });
  const lateId = insertAggregate({
    slug: 'legacy-ai-convert-late',
    name: '补跑转换旧 AI 聚合',
    kind: 'ai',
    token: 'late-agg-token',
    config: {
      modelIds: [r.ai.embedding],
      scene: 'embedding',
      strategy: 'weighted',
      failover: true,
      modelWeights: { [String(r.ai.embedding)]: 42 },
    },
  });
  return { zeroId, lateId };
}

function assertLateAiConversion(zeroId, lateId) {
  const { r } = fixtures;
  const zeroConfig = JSON.parse(
    db.prepare('SELECT config FROM aggregates WHERE id = ?').get(zeroId).config,
  );
  assert.deepEqual(zeroConfig, { modelIds: [], strategy: 'first', failover: false });
  assert.equal(
    db.prepare('SELECT access_token FROM aggregates WHERE id = ?').get(zeroId).access_token,
    'zero-agg-token',
    '零目标例外不改 token/不删除',
  );

  const lateConfig = JSON.parse(
    db.prepare('SELECT config FROM aggregates WHERE id = ?').get(lateId).config,
  );
  assert.equal(lateConfig.mode, 'regular');
  assert.equal(Object.hasOwn(lateConfig, 'scene'), false, '补跑转换不写旧 scene');
  assert.deepEqual(lateConfig.targets, [
    {
      resourceId: r.ai.embedding,
      model: 'legacy-embedding-model',
      type: 'embedding',
      priority: 10,
      weight: 42,
    },
  ]);
  assert.deepEqual(lateConfig.modelIds, [r.ai.embedding]);
  assert.equal(lateConfig.strategy, 'weighted');
  return JSON.stringify(lateConfig);
}

test('marker 已存在时补跑 AI config 转换；零目标聚合列入例外且不改动', () => {
  const { zeroId, lateId } = seedLateAiAggregates();
  const aggregatesBefore = count('SELECT COUNT(*) AS n FROM aggregates');

  const result = runPublishConversionMigration({});
  assert.equal(result.skipped, true);
  assert.equal(result.aiAggregatesConverted, 1);
  assert.equal(result.aiAggregateExceptions, 1);
  assert.equal(count('SELECT COUNT(*) AS n FROM aggregates'), aggregatesBefore);

  const lateBefore = assertLateAiConversion(zeroId, lateId);

  // 第二次补跑：已转换跳过，零目标仍只报例外，配置不变。
  const second = runPublishConversionMigration({});
  assert.equal(second.aiAggregatesConverted, 0);
  assert.equal(second.aiAggregateExceptions, 1);
  assert.equal(
    db.prepare('SELECT config FROM aggregates WHERE id = ?').get(lateId).config,
    lateBefore,
  );
});
