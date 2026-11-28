import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-profile-test-'));
process.env.DATA_DIR = dataDir;

const { db, setSubscriptionAccessToken, setSubscriptionEnabled } = await import('../src/db.js');
const profile = await import('../src/profile.js');
const aggregates = await import('../src/aggregates.js');
const versions = await import('../src/aggregate-versions.js');
const { aggregateProviderKey } = await import('../src/shared/aggregate-provider-key.js');

function insertRule({ slug, name, behavior = 'classical', format = 'text', enabled = 1 }) {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, behavior, format, content, enabled, created_at, updated_at)
       VALUES (?, ?, 'rules', ?, ?, 'DOMAIN,example.com,REJECT', ?, ?, ?)`,
    )
    .run(slug, name, behavior, format, enabled ? 1 : 0, now, now);
  return Number(result.lastInsertRowid);
}

function createProfile(config, overrides = {}) {
  const input = {
    name: '家庭整包',
    slug: 'home-profile',
    kind: 'profile',
    config,
    ...overrides,
  };
  const { errors, value } = aggregates.normalizeAggregateInput(input);
  if (errors.length) {
    const error = new Error(errors[0]);
    error.errors = errors;
    error.fieldErrors = arguments[1]?.fieldErrors;
    throw error;
  }
  const created = aggregates.insertAggregate(value);
  profile.ensureProfileSubscriptionLinks(created.config);
  versions.recordAggregateVersion(created, { source: 'manual', actor: 'test' });
  return created;
}

function baseConfig(ruleIds = []) {
  return {
    subscriptions: [{ name: '主订阅', interval: 3600 }],
    rules: ruleIds.map((id) => ({ type: 'resource', id })),
    groups: [
      {
        name: 'PROXY',
        type: 'select',
        members: [
          { type: 'group', name: 'AUTO' },
          { type: 'builtin', name: 'DIRECT' },
        ],
      },
      {
        name: 'AUTO',
        type: 'url-test',
        members: [{ type: 'subscription', name: '主订阅' }],
      },
      { name: 'DIRECT', type: 'select' },
      { name: 'REJECT', type: 'select' },
    ],
    settings: { 'mixed-port': 7890 },
    final: 'PROXY',
  };
}

test.before(() => {
  setSubscriptionAccessToken('主订阅', 'sub-secret-token');
});

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('D1 默认模板与白名单设置', () => {
  const { config } = profile.normalizeProfileConfig({});
  assert.deepEqual(
    config.groups.map((group) => group.name),
    ['PROXY', 'AUTO', 'DIRECT', 'REJECT'],
  );
  assert.equal(config.groups[0].type, 'select');
  assert.equal(config.groups[1].type, 'url-test');
  assert.equal(config.final, 'PROXY');
  assert.deepEqual(config.settings, {
    'mixed-port': 7890,
    'allow-lan': false,
    mode: 'rule',
    'log-level': 'info',
    ipv6: false,
    'unified-delay': true,
    'tcp-concurrent': true,
  });
  assert.equal(config.settings['external-controller'], undefined);
  assert.equal(config.settings.dns, undefined);
});

function assertProfileDuplicateAndPortErrors() {
  const duplicate = { errors: [], warnings: [], fieldErrors: [] };
  profile.normalizeProfileConfig(
    {
      ...baseConfig(),
      groups: [
        { name: 'A', type: 'select', members: [] },
        { name: 'A', type: 'select', members: [] },
      ],
    },
    duplicate,
  );
  assert.match(duplicate.errors.join('\n'), /重复/);
  assert.ok(duplicate.fieldErrors.some((item) => item.field === 'groups.1.name'));

  const port = { errors: [], warnings: [], fieldErrors: [] };
  profile.normalizeProfileConfig({ ...baseConfig(), settings: { 'mixed-port': 70000 } }, port);
  assert.ok(port.fieldErrors.some((item) => item.field === 'settings.mixed-port'));

  const final = { errors: [], warnings: [], fieldErrors: [] };
  profile.normalizeProfileConfig({ ...baseConfig(), final: 'NOPE' }, final);
  assert.ok(final.fieldErrors.some((item) => item.field === 'final'));
}

function assertProfileReferenceAndCycleErrors() {
  const missingRef = { errors: [], warnings: [], fieldErrors: [] };
  profile.normalizeProfileConfig(
    {
      ...baseConfig(),
      groups: [
        {
          name: 'PROXY',
          type: 'select',
          members: [{ type: 'group', name: 'GHOST' }],
        },
      ],
    },
    missingRef,
  );
  assert.match(missingRef.errors.join('\n'), /GHOST/);

  const missingRule = { errors: [], warnings: [], fieldErrors: [] };
  profile.normalizeProfileConfig({ ...baseConfig([999999]) }, missingRule);
  assert.ok(missingRule.fieldErrors.some((item) => item.field === 'rules.0.id'));

  const cycle = { errors: [], warnings: [], fieldErrors: [] };
  profile.normalizeProfileConfig(
    {
      ...baseConfig(),
      groups: [
        { name: 'A', type: 'select', members: [{ type: 'group', name: 'B' }] },
        { name: 'B', type: 'select', members: [{ type: 'group', name: 'A' }] },
        { name: 'DIRECT', type: 'select' },
        { name: 'REJECT', type: 'select' },
      ],
      final: 'A',
    },
    cycle,
  );
  assert.match(cycle.errors.join('\n'), /循环引用：A → B → A/);
}

test('D1 字段级校验：重复组名、非法端口、最终规则、缺失成员、环', () => {
  assertProfileDuplicateAndPortErrors();
  assertProfileReferenceAndCycleErrors();
});

test('AC-D1-01 生成四段 YAML、组引用/最终规则/规则顺序正确且字节确定', async () => {
  const r1 = insertRule({ slug: 'profile-r1', name: '规则一' });
  const r2 = insertRule({ slug: 'profile-r2', name: '规则二', behavior: 'domain' });
  const config = baseConfig([r2, r1]);
  // 3 个自定义组：PROXY / AUTO / RELAY，另含 DIRECT/REJECT 内置。
  config.groups.push({
    name: 'RELAY',
    type: 'select',
    members: [
      { type: 'group', name: 'AUTO' },
      { type: 'builtin', name: 'REJECT' },
    ],
  });
  config.final = 'RELAY';
  const created = createProfile(config);
  const first = profile.buildProfileContent(created, {
    baseUrl: 'https://deck.example',
    maskTokens: true,
  });
  const second = profile.buildProfileContent(created, {
    baseUrl: 'https://deck.example',
    maskTokens: true,
  });
  assert.equal(first.content, second.content);
  const content = first.content;
  assert.match(content, /^proxy-providers:/m);
  assert.match(content, /^proxy-groups:/m);
  assert.match(content, /^rule-providers:/m);
  assert.match(content, /^rules:/m);
  assert.match(content, /- name: "PROXY"/);
  assert.match(content, /- name: "AUTO"/);
  assert.match(content, /- name: "RELAY"/);
  assert.match(content, /- "MATCH,RELAY"/);
  const rulesBlock = content.slice(content.indexOf('\nrules:'));
  // provider 名称使用不透明 key（不含资源 slug/id），RULE-SET 顺序仍与用户选择一致。
  const key2 = aggregateProviderKey(created.id, 'resource', r2);
  const key1 = aggregateProviderKey(created.id, 'resource', r1);
  assert.match(key2, /^[0-9a-f]{16}$/);
  const name2 = `rules_${key2}`;
  const name1 = `rules_${key1}`;
  const i2 = rulesBlock.indexOf(`RULE-SET,${name2}`);
  const i1 = rulesBlock.indexOf(`RULE-SET,${name1}`);
  assert.ok(i2 > 0 && i1 > i2, 'RULE-SET 应与用户顺序一致：r2 先、r1 后');
  assert.match(
    content,
    /url: "https:\/\/deck\.example\/profile\/home-profile\/rule\/[0-9a-f]{16}\.list(\?token=\*\*\*\*)?"/,
  );
  assert.ok(!content.includes('/rules/proxy/'), '不得再出现资源直链');
  assert.ok(
    !content.includes('profile-r1') && !content.includes('profile-r2'),
    '不得出现资源 slug',
  );
  assert.match(content, /token=\*\*\*\*/);
  assert.ok(!content.includes('sub-secret-token'));
  assert.equal(first.stats.subscriptions, 1);
  assert.equal(first.stats.rules, 2);
  assert.equal(first.stats.enabledRules, 2);
  assert.equal(first.stats.groups, 5);
});

test('AC-D1-03 下载内容包含真实 token，预览掩码', () => {
  const r1 = insertRule({ slug: 'profile-token-rule', name: '规则' });
  const created = createProfile(baseConfig([r1]), {
    slug: 'token-profile',
    name: 'Token 整包',
  });
  const masked = profile.buildProfileContent(created, {
    baseUrl: 'https://deck.example',
    maskTokens: true,
  });
  const real = profile.buildProfileContent(created, {
    baseUrl: 'https://deck.example',
    maskTokens: false,
  });
  assert.ok(!masked.content.includes('sub-secret-token'));
  assert.match(masked.content, /token=\*\*\*\*/);
  assert.ok(real.content.includes('sub-secret-token'));
  assert.ok(!real.content.includes('token=****'));
});

test('AC-D1-05 成员停用跳过 / 全部停用 409', () => {
  const r1 = insertRule({ slug: 'profile-disabled-rule', name: '停用规则', enabled: 0 });
  const created = createProfile(baseConfig([r1]), {
    slug: 'disabled-profile',
    name: '停用整包',
  });
  const partial = profile.buildProfileContent(created, {
    baseUrl: 'https://deck.example',
    maskTokens: true,
  });
  assert.ok(partial.warnings.some((message) => message.includes('停用规则')));
  assert.equal(partial.stats.enabledRules, 0);
  setSubscriptionEnabled('主订阅', false);
  try {
    assert.throws(
      () => profile.buildProfileContent(created, { maskTokens: true }),
      (err) => err.status === 409,
    );
  } finally {
    setSubscriptionEnabled('主订阅', true);
  }

  // 只停用规则集仍可用订阅生成配置。
  const partialCreated = createProfile(baseConfig([r1]), {
    slug: 'disabled-rule-profile',
    name: '规则停用整包',
  });
  const generated = profile.buildProfileContent(partialCreated, {
    baseUrl: 'https://deck.example',
    maskTokens: true,
  });
  assert.equal(generated.stats.enabledRules, 0);
  assert.ok(generated.warnings.some((message) => message.includes('停用规则')));
});

function createVersionedProfile() {
  const r1 = insertRule({ slug: 'profile-version-rule', name: '版本规则' });
  let created = createProfile(baseConfig([r1]), {
    slug: 'version-profile',
    name: '版本整包',
  });
  const originalSlug = created.slug;
  const originalToken = created.accessToken;
  assert.ok(originalToken);

  const update = (configPatch) => {
    const current = aggregates.findAggregateById(created.id);
    const normalized = aggregates.normalizeAggregateInput(
      { config: { ...current.config, ...configPatch } },
      current,
    );
    assert.deepEqual(normalized.errors, []);
    created = aggregates.updateAggregate(current.id, normalized.value);
    versions.recordAggregateVersion(created, {
      source: 'manual',
      actor: 'test',
      previousConfig: current.config,
    });
  };

  update({ settings: { ...created.config.settings, 'mixed-port': 7891 } });
  update({
    groups: created.config.groups.map((group) =>
      group.name === 'PROXY'
        ? { ...group, members: [...group.members, { type: 'builtin', name: 'REJECT' }] }
        : group,
    ),
  });
  return { r1, created, originalSlug, originalToken };
}

function assertProfileVersionHistory({ r1, created, originalSlug, originalToken }) {
  let list = versions.listAggregateVersions(created.id, { page: 1, pageSize: 20 });
  assert.equal(list.total, 3);
  const ids = list.items.map((item) => item.id);
  const diff = versions.diffAggregateVersions(created.id, ids[2], ids[0]);
  assert.equal(diff.identical, false);
  assert.match(diff.toText, /7891/);
  assert.match(diff.toText, /REJECT/);
  assert.ok(diff.summary.changed.includes('settings'));
  assert.ok(diff.summary.changed.includes('groups'));
  assert.ok(!diff.toText.includes(originalToken));
  assert.ok(!diff.toText.includes('sub-secret-token'));

  const restored = versions.restoreAggregateVersion(created.id, ids[2], {
    actor: 'test',
  });
  assert.equal(restored.aggregate.slug, originalSlug);
  assert.equal(restored.aggregate.accessToken, originalToken);
  assert.equal(restored.version.source, 'restore');
  assert.equal(restored.version.versionNo, 4);
  assert.equal(restored.restoredFromVersionNo, 1);
  assert.equal(restored.aggregate.config.settings['mixed-port'], 7890);
  list = versions.listAggregateVersions(created.id, { page: 1, pageSize: 20 });
  assert.equal(list.total, 4);

  // 删除成员后旧版本仍可列出/diff，并能恢复。
  db.prepare('DELETE FROM resources WHERE id = ?').run(r1);
  const afterDelete = versions.listAggregateVersions(created.id, { page: 1, pageSize: 20 });
  assert.equal(afterDelete.total, 4);
  const diffAfterDelete = versions.diffAggregateVersions(created.id, ids[2], ids[0]);
  assert.equal(diffAfterDelete.identical, false);
  const restoredAgain = versions.restoreAggregateVersion(created.id, ids[2], {
    actor: 'test',
  });
  assert.equal(restoredAgain.version.restoredFromVersionNo, 1);

  // 保留策略：始终保留最新 1 个，count=2 时只留下最新 2 个。
  versions.cleanupAggregateVersions(created.id, { count: 2, days: 365 });
  list = versions.listAggregateVersions(created.id, { page: 1, pageSize: 20 });
  assert.equal(list.total, 2);
}

test('AC-D1-06 三次保存三个版本、diff、恢复不改 slug/token、保留策略', () => {
  const { r1, created, originalSlug, originalToken } = createVersionedProfile();
  assertProfileVersionHistory({ r1, created, originalSlug, originalToken });
});

test('隐藏订阅链接按名称稳定复用，且不写入 token 到配置', () => {
  const first = profile.ensureProfileSubscriptionLink('链接订阅');
  const second = profile.ensureProfileSubscriptionLink('链接订阅');
  assert.equal(first.slug, second.slug);
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.match(first.publicPath, /^\/sub\/[A-Za-z0-9._-]+\.yaml$/);
});

test('S3-6a 聚合版本写入/清理失败走注入 logger：warn 级、只带聚合 id 与错误类型名', async () => {
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const created = createProfile(baseConfig(), { slug: 's36a-profile', name: 'S36A 整包' });
  const raise = 'blocked https://evil.example/p/tok-path-s36a?token=tok-query-s36a';
  db.exec(`CREATE TEMP TRIGGER s36a_block_version BEFORE INSERT ON aggregate_versions
    BEGIN SELECT RAISE(ABORT, '${raise}'); END;`);
  let result;
  try {
    const current = aggregates.findAggregateById(created.id);
    const changed = {
      ...current,
      config: { ...current.config, settings: { ...current.config.settings, 'mixed-port': 7999 } },
    };
    result = versions.recordAggregateVersionSafe(changed, {
      source: 'manual',
      actor: 'test',
      logger,
    });
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s36a_block_version;');
  }
  assert.deepEqual(result, { created: false, skipped: 'failed', warning: '本次保存未生成版本' });

  const throwingRetention = {
    get count() {
      throw new Error(raise);
    },
  };
  const cleaned = versions.cleanupAllAggregateVersions(throwingRetention, { logger });
  assert.equal(cleaned.removed, 0);
  assert.ok(cleaned.failed >= 1);

  const records = lines.map((line) => JSON.parse(line));
  const write = records.find((record) => record.message === '聚合版本写入失败');
  assert.equal(write.level, 'warn');
  assert.equal(write.module, 'aggregate-versions');
  assert.deepEqual(write.context, { aggregateId: created.id, error: 'Error' });
  const cleanup = records.filter((record) => record.message === '聚合版本清理失败');
  assert.equal(cleanup.length, cleaned.failed);
  assert.ok(
    cleanup.every((record) => record.level === 'warn' && record.module === 'aggregate-versions'),
  );
  assert.ok(cleanup.some((record) => record.context.aggregateId === created.id));
  const joined = lines.join('\n');
  for (const leaked of ['tok-path-s36a', 'tok-query-s36a', 'evil.example', 's36a-profile']) {
    assert.ok(!joined.includes(leaked), `日志不应包含 ${leaked}`);
  }
});
