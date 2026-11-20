/*
 * 统计与行映射 / CRUD 特征测试的数据集与执行器（S4-10）：rowToAggregate（合成行 +
 * DB 往返）、aggregateStats（经 serializeAggregate().stats 观察六种 kind）、
 * insertAggregate / updateAggregate / deleteAggregate 的 SQL 效果。
 *
 * - 本模块不 import src/**：被测函数与 DB 写入由测试文件在设置 DATA_DIR 之后注入。
 * - 种子按固定顺序插入全新库并回写固定时间戳（RID2/AID2 断言自增 id）；
 *   insert/update 写入的“当前时间”列在快照中统一替换为 <now>（形状先断言），
 *   其余输出全部确定性，期望值可跨次运行复现。
 * - 所有合成对象名带 s410c- 前缀；不联网、无 Sub-Store 依赖。
 */

/** 固定时间戳（秒递增，仅用于种子回写）。 */
export function fixedAt(second) {
  return `2026-11-01T00:00:${String(second).padStart(2, '0')}.000Z`;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** 把结构里的 ISO 时间串统一替换为 <now>（用于 insert/update 生成的当前时间列）；
 * keep 中的固定种子时间保留原值，锁定“更新不改 created_at”等语义。 */
export function maskFreshTimestamps(value, keep = new Set()) {
  if (typeof value === 'string') return ISO_RE.test(value) && !keep.has(value) ? '<now>' : value;
  if (Array.isArray(value)) return value.map((item) => maskFreshTimestamps(item, keep));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, maskFreshTimestamps(item, keep)]),
    );
  }
  return value;
}

function assertIso(value, label) {
  if (!ISO_RE.test(String(value ?? ''))) {
    throw new Error(`${label} 应为 ISO 时间戳，实际 ${String(value)}`);
  }
}

/* ------------------------------------------------------------------ */
/* 种子                                                                */
/* ------------------------------------------------------------------ */

export const RID2 = {
  alpha: 1,
  off: 2,
  toc: 3,
  tv: 4,
  book: 5,
  bookOff: 6,
  aiKey: 7,
  aiNoKey: 8,
  aiNone: 9,
  aiOff: 10,
};

const RULE_BASE = {
  kind: 'rules',
  ruleType: 'proxy',
  behavior: 'classical',
  format: 'text',
  interval: 86400,
  description: '',
  content: 'DOMAIN-SUFFIX,alpha.example,PROXY\n',
  accessToken: '',
  enabled: true,
};

function seedResource(dbm, out, key, second, resource) {
  const created = dbm.insertResource(resource);
  if (Number(created.id) !== RID2[key]) {
    throw new Error(`资源 ${key} 的 id 应为 ${RID2[key]}，实际 ${created.id}`);
  }
  dbm.db
    .prepare('UPDATE resources SET created_at = ?, updated_at = ? WHERE id = ?')
    .run(fixedAt(second), fixedAt(second), created.id);
  out[key] = dbm.findResourceById(created.id);
}

function aiResource(slug, name, enabled, aiKeyCipher, auth) {
  return {
    slug,
    name,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled,
    aiKeyCipher,
    ai: {
      protocol: 'anthropic',
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      baseUrl: 'https://api.s410.example.test',
      model: 's410c-upstream-model',
      auth,
      allowPrivate: false,
      modelType: 'chat',
    },
  };
}

/** 全部种子资源（固定顺序插入，rid 与 RID2 一一对应）。 */
export function seedStatsResources(dbm) {
  const out = {};
  seedResource(dbm, out, 'alpha', 1, { ...RULE_BASE, slug: 's410c-alpha', name: 's410c 规则' });
  seedResource(dbm, out, 'off', 2, {
    ...RULE_BASE,
    slug: 's410c-off',
    name: 's410c 停用规则',
    enabled: false,
  });
  seedResource(dbm, out, 'toc', 3, {
    ...RULE_BASE,
    ruleType: 'toc',
    slug: 's410c-toc',
    name: 's410c 目录规则',
    content: JSON.stringify([{ id: 2001, name: 's410c 章节', rule: '第\\S+章' }]),
  });
  seedResource(dbm, out, 'tv', 4, {
    slug: 's410c-tv',
    name: 's410c TVBox 源',
    kind: 'tvbox_json',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: JSON.stringify({
      sites: [{ key: 's410c', name: 's410c 线路', type: 0, api: 'https://s410.example.test/api' }],
    }),
    accessToken: '',
    enabled: true,
  });
  seedLateResources(dbm, out);
  seedAiResources(dbm, out);
  return out;
}

function seedLateResources(dbm, out) {
  seedResource(dbm, out, 'book', 5, {
    slug: 's410c-book',
    name: 's410c 书源合集',
    kind: 'legado_book_source',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: JSON.stringify([
      {
        bookSourceUrl: 'https://s410.example.test',
        bookSourceName: 's410c 书源',
        bookSourceType: 0,
        enabled: true,
      },
    ]),
    accessToken: '',
    enabled: true,
  });
  seedResource(dbm, out, 'bookOff', 6, {
    slug: 's410c-book-off',
    name: 's410c 停用书源',
    kind: 'legado_book_source',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '[]',
    accessToken: '',
    enabled: false,
  });
}

function seedAiResources(dbm, out) {
  seedResource(
    dbm,
    out,
    'aiKey',
    7,
    aiResource('s410c-ai-key', 's410c 有密钥', true, 'v1.s410c.cipher', 'x-api-key'),
  );
  seedResource(
    dbm,
    out,
    'aiNoKey',
    8,
    aiResource('s410c-ai-nokey', 's410c 无密钥', true, '', 'x-api-key'),
  );
  seedResource(
    dbm,
    out,
    'aiNone',
    9,
    aiResource('s410c-ai-none', 's410c 免鉴权', true, '', 'none'),
  );
  seedResource(
    dbm,
    out,
    'aiOff',
    10,
    aiResource('s410c-ai-off', 's410c 停用模型', false, 'v1.s410c.cipher', 'x-api-key'),
  );
}

export const AID2 = {
  statRulesOk: 1,
  statRulesLegado: 2,
  statRulesDisabled: 3,
  statProfile: 4,
  statProfilePlain: 5,
  statTvbox: 6,
  statBook: 7,
  statAi: 8,
  statSubstore: 9,
  s2Round: 10,
  s4Insert: 11,
  s5Tvbox: 12,
  s6Tvbox: 13,
};

function insertAggregateAt(api, dbm, key, second, value) {
  const created = api.insertAggregate(value);
  if (Number(created.id) !== AID2[key]) {
    throw new Error(`聚合 ${key} 的 id 应为 ${AID2[key]}，实际 ${created.id}`);
  }
  dbm.db
    .prepare('UPDATE aggregates SET created_at = ?, updated_at = ? WHERE id = ?')
    .run(fixedAt(second), fixedAt(second), created.id);
  return api.findAggregateById(created.id);
}

/** S3 各 kind 的种子聚合（hand-built value，不经 normalize，锁定读取侧口径）。 */
function seedStatsAggregates(api, dbm, rid) {
  const out = {};
  out.statRulesOk = insertAggregateAt(api, dbm, 'statRulesOk', 21, {
    slug: 's410c-stat-rules-ok',
    name: 's410c 代理规则统计',
    kind: 'rules',
    collection: '',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [rid.alpha.id, rid.off.id],
    rulePolicies: {},
    options: {},
    accessToken: '',
    enabled: true,
    hidden: false,
  });
  out.statRulesLegado = insertAggregateAt(api, dbm, 'statRulesLegado', 22, {
    slug: 's410c-stat-rules-toc',
    name: 's410c 目录规则统计',
    kind: 'rules',
    collection: '',
    config: { ruleType: 'toc' },
    ruleIds: [rid.toc.id],
    rulePolicies: {},
    options: {},
    accessToken: '',
    enabled: true,
    hidden: false,
  });
  out.statRulesDisabled = insertAggregateAt(api, dbm, 'statRulesDisabled', 23, {
    slug: 's410c-stat-rules-off',
    name: 's410c 停用规则统计',
    kind: 'rules',
    collection: '',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [rid.alpha.id],
    rulePolicies: {},
    options: {},
    accessToken: '',
    enabled: false,
    hidden: false,
  });
  return out;
}

function seedProfileStatsAggregates(api, dbm, rid, rules) {
  const out = {};
  out.statProfile = insertAggregateAt(api, dbm, 'statProfile', 24, {
    slug: 's410c-stat-profile',
    name: 's410c 整包统计',
    kind: 'profile',
    collection: '',
    config: {
      subscriptions: [
        { name: 's410c-stat-sub-a' },
        { name: 's410c-stat-sub-b' },
        { name: 's410c-stat-sub-a' },
      ],
      rules: [
        { type: 'aggregate', id: rules.statRulesOk.id },
        { type: 'aggregate', id: rules.statRulesLegado.id },
        { type: 'aggregate', id: rules.statRulesDisabled.id },
        { type: 'resource', id: rid.alpha.id },
        { type: 'resource', id: rid.tv.id },
      ],
      groups: [{ name: 's410c 策略组', type: 'select', members: ['DIRECT'] }],
      final: 'REJECT',
    },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    accessToken: 's410c-stat-tok',
    enabled: true,
    hidden: false,
  });
  out.statProfilePlain = insertAggregateAt(api, dbm, 'statProfilePlain', 25, {
    slug: 's410c-stat-profile-plain',
    name: 's410c 空整包统计',
    kind: 'profile',
    collection: '',
    config: { subscriptions: [], rules: [], groups: [], final: 'DIRECT' },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    accessToken: '',
    enabled: true,
    hidden: false,
  });
  return out;
}

function seedTvboxBookStatsAggregates(api, dbm, rid) {
  const out = {};
  out.statTvbox = insertAggregateAt(api, dbm, 'statTvbox', 26, {
    slug: 's410c-stat-tvbox',
    name: 's410c TVBox统计',
    kind: 'tvbox',
    collection: '',
    config: {
      sources: [
        { name: 's410c 源一', url: 'https://s410.example.test/a.json' },
        { name: 's410c 停用源', url: 'https://s410.example.test/b.json', enabled: false },
        'not-an-object',
      ],
      customResourceIds: [rid.tv.id, rid.alpha.id, 999999],
    },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    accessToken: '',
    enabled: true,
    hidden: false,
  });
  out.statBook = insertAggregateAt(api, dbm, 'statBook', 27, {
    slug: 's410c-stat-book',
    name: 's410c 书源统计',
    kind: 'book_source',
    collection: '',
    config: { mode: 'selected', resourceIds: [rid.book.id, rid.bookOff.id], healthFilter: 'all' },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    accessToken: '',
    enabled: true,
    hidden: false,
  });
  return out;
}

function seedAiSubstoreStatsAggregates(api, dbm, rid) {
  const out = {};
  out.statAi = insertAggregateAt(api, dbm, 'statAi', 28, {
    slug: 's410c-stat-ai',
    name: 's410c AI统计',
    kind: 'ai',
    collection: '',
    config: {
      scene: 'chat',
      modelIds: [rid.aiKey.id, rid.aiNoKey.id, rid.aiNone.id, rid.aiOff.id, rid.alpha.id],
      strategy: 'weighted',
      failover: true,
      modelWeights: {},
    },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    accessToken: 's410c-stat-aitok',
    enabled: true,
    hidden: false,
  });
  out.statSubstore = insertAggregateAt(api, dbm, 'statSubstore', 29, {
    slug: 's410c-stat-substore',
    name: 's410c 订阅统计',
    kind: 'substore',
    collection: '',
    config: {
      subscriptions: ['s410c-stat-sub-x', 's410c-stat-sub-y', 's410c-stat-sub-x'],
    },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    accessToken: '',
    enabled: true,
    hidden: false,
  });
  return out;
}

function seedKindStatsAggregates(api, dbm, rid) {
  return {
    ...seedTvboxBookStatsAggregates(api, dbm, rid),
    ...seedAiSubstoreStatsAggregates(api, dbm, rid),
  };
}

/** 全部种子聚合（固定顺序插入，id 与 AID2 一一对应）。 */
export function seedAllStatsAggregates(api, dbm, rid) {
  const rules = seedStatsAggregates(api, dbm, rid);
  const out = {
    ...rules,
    ...seedProfileStatsAggregates(api, dbm, rid, rules),
    ...seedKindStatsAggregates(api, dbm, rid),
  };
  dbm.setSubscriptionEnabled('s410c-stat-sub-b', false);
  return out;
}

/* ------------------------------------------------------------------ */
/* S1 合成行                                                           */
/* ------------------------------------------------------------------ */

const ROW_BASE = {
  id: 901,
  slug: 's410c-row',
  name: 's410c 合成行',
  kind: 'substore',
  collection: 's410c-col',
  rule_ids: '[]',
  rule_policies: '{}',
  options: '{}',
  config: '{}',
  access_token: '',
  enabled: 1,
  hidden: 0,
  revision: 7,
  cached_content: '',
  cached_at: '',
  created_at: '2026-11-02T00:00:01.000Z',
  updated_at: '2026-11-02T00:00:02.000Z',
};

function row(overrides) {
  return { ...ROW_BASE, ...overrides };
}

/** S1 用例：直接以手工 row 调 rowToAggregate，覆盖各 kind 归一化分支。 */
export function syntheticRowCases() {
  return [
    ['S1a-null-row', null],
    ['S1b-unknown-kind', row({ kind: 'bogus' })],
    [
      'S1c-profile-loose',
      row({
        kind: 'profile',
        config:
          '{"subscriptions":"not-array","rules":[{"type":"aggregate","id":1}],"groups":{"a":1},"final":"REJECT","extra":"x"}',
      }),
    ],
    ['S1d-rules-legado', row({ kind: 'rules', config: '{"ruleType":"toc"}' })],
    ['S1d2-rules-proxy-defaults', row({ kind: 'rules', config: '{"ruleType":"proxy"}' })],
    [
      'S1e-ai-legacy',
      row({
        kind: 'ai',
        config:
          '{"scene":"chat","modelIds":[5,5,"6",0],"strategy":"random","failover":false,"modelWeights":{"5":200},"budget":null}',
      }),
    ],
    [
      'S1e2-ai-budget',
      row({
        kind: 'ai',
        config:
          '{"scene":"chat","modelIds":[5],"strategy":"first","failover":true,"budget":{"enabled":true,"dailyTokens":1000}}',
      }),
    ],
    [
      'S1f-book-source',
      row({
        kind: 'book_source',
        config: '{"mode":"all","resourceIds":[2,2,"x",7],"healthFilter":"reachable"}',
      }),
    ],
    [
      'S1g-bad-json-columns',
      row({
        rule_ids: 'not json',
        rule_policies: 'not json',
        options: 'not json',
        config: 'not json',
      }),
    ],
    ['S1h-options-merge', row({ options: '{"allowLan":true}' })],
    ['S1i-rule-ids-non-array', row({ rule_ids: '"str"' })],
  ];
}

/* ------------------------------------------------------------------ */
/* 用例执行                                                            */
/* ------------------------------------------------------------------ */

function runRowCases(api, out) {
  for (const [id, input] of syntheticRowCases()) {
    out[id] = api.rowToAggregate(input);
  }
}

function runStatsCases(api, out, agg) {
  for (const [id, key] of [
    ['S3-stats-rules-proxy', 'statRulesOk'],
    ['S3-stats-rules-legado', 'statRulesLegado'],
    ['S3-stats-profile', 'statProfile'],
    ['S3-stats-profile-plain', 'statProfilePlain'],
    ['S3-stats-tvbox', 'statTvbox'],
    ['S3-stats-book-source', 'statBook'],
    ['S3-stats-ai', 'statAi'],
    ['S3-stats-substore', 'statSubstore'],
  ]) {
    out[id] = api.serializeAggregate(agg[key]);
  }
}

function runRoundtripCase(api, dbm, out) {
  const inserted = api.insertAggregate({
    slug: 's410c-s2-round',
    name: 's410c 往返聚合',
    kind: 'substore',
    collection: '',
    config: { subscriptions: ['s410c-s2-sub'] },
    ruleIds: [11, 12],
    rulePolicies: { 11: 'DIRECT' },
    options: { mixedPort: 7891, allowLan: true, ipv6: false, dns: 'system' },
    accessToken: 's410c-s2-tok',
    enabled: true,
    hidden: false,
  });
  if (Number(inserted.id) !== AID2.s2Round) {
    throw new Error(`S2 聚合 id 应为 ${AID2.s2Round}，实际 ${inserted.id}`);
  }
  dbm.db
    .prepare('UPDATE aggregates SET created_at = ?, updated_at = ? WHERE id = ?')
    .run(fixedAt(31), fixedAt(31), inserted.id);
  const found = api.findAggregateById(inserted.id);
  const again = api.findAggregateById(inserted.id);
  if (JSON.stringify(found) !== JSON.stringify(again)) {
    throw new Error('S2 两次读取结果不一致');
  }
  out['S2-roundtrip'] = found;
}

function runInsertEffectCase(api, dbm, out) {
  const inserted = api.insertAggregate({
    slug: 's410c-s4-insert',
    name: 's410c 写入效果聚合',
    kind: 'substore',
    collection: 's410c-s4-col',
    config: { subscriptions: ['s410c-s4-sub'] },
    ruleIds: [21],
    rulePolicies: { 21: 'REJECT' },
    options: {},
    accessToken: 's410c-s4-tok',
    enabled: false,
    hidden: true,
  });
  if (Number(inserted.id) !== AID2.s4Insert) {
    throw new Error(`S4 聚合 id 应为 ${AID2.s4Insert}，实际 ${inserted.id}`);
  }
  const raw = dbm.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(inserted.id);
  assertIso(raw.created_at, 'S4 created_at');
  assertIso(raw.updated_at, 'S4 updated_at');
  if (raw.created_at !== raw.updated_at) {
    throw new Error('S4 created_at 与 updated_at 应相同');
  }
  out['S4-insert-raw-row'] = maskFreshTimestamps(raw);
}

function writeTvboxCache(dbm, aggregateId, second) {
  dbm.db
    .prepare(
      `INSERT INTO aggregate_tvbox_cache
        (aggregate_id, content, cached_at, signature, last_error)
       VALUES (?, ?, ?, ?, NULL)`,
    )
    .run(aggregateId, '{"sites":[]}', fixedAt(second), 's410c-signature');
  dbm.db
    .prepare('UPDATE aggregates SET cached_content = ?, cached_at = ? WHERE id = ?')
    .run('s410c cached', fixedAt(second + 1), aggregateId);
}

function runUpdateEffectCase(api, dbm, out) {
  const target = api.insertAggregate({
    slug: 's410c-s5-tvbox',
    name: 's410c 更新前TVBox',
    kind: 'tvbox',
    collection: '',
    config: { sources: [], customResourceIds: [] },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    accessToken: '',
    enabled: true,
    hidden: false,
  });
  if (Number(target.id) !== AID2.s5Tvbox) {
    throw new Error(`S5 聚合 id 应为 ${AID2.s5Tvbox}，实际 ${target.id}`);
  }
  dbm.db
    .prepare('UPDATE aggregates SET created_at = ?, updated_at = ? WHERE id = ?')
    .run(fixedAt(33), fixedAt(33), target.id);
  writeTvboxCache(dbm, target.id, 34);
  const updated = api.updateAggregate(target.id, {
    slug: 's410c-s5-tvbox',
    name: 's410c 更新后TVBox',
    kind: 'tvbox',
    collection: '',
    config: { sources: [{ name: 's410c 源一', url: 'https://s410.example.test/a.json' }] },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    accessToken: 's410c-s5-tok',
    enabled: false,
    hidden: false,
  });
  const raw = dbm.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(target.id);
  if (raw.created_at !== fixedAt(33)) {
    throw new Error('S5 更新不应改动 created_at');
  }
  assertIso(raw.updated_at, 'S5 updated_at');
  const cacheRow = dbm.db
    .prepare('SELECT * FROM aggregate_tvbox_cache WHERE aggregate_id = ?')
    .get(target.id);
  const keepCreatedAt = new Set([fixedAt(33)]);
  out['S5-update-raw-row'] = maskFreshTimestamps(raw, keepCreatedAt);
  out['S5-update-returned'] = maskFreshTimestamps(updated, keepCreatedAt);
  out['S5-tvbox-cache-row'] = cacheRow === undefined ? null : cacheRow;
  out['S5-serialize-cache'] = api.serializeAggregate(updated).cache;
}

function runDeleteCase(api, dbm, out) {
  const target = api.insertAggregate({
    slug: 's410c-s6-tvbox',
    name: 's410c 删除TVBox',
    kind: 'tvbox',
    collection: '',
    config: { sources: [], customResourceIds: [] },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    accessToken: '',
    enabled: true,
    hidden: false,
  });
  if (Number(target.id) !== AID2.s6Tvbox) {
    throw new Error(`S6 聚合 id 应为 ${AID2.s6Tvbox}，实际 ${target.id}`);
  }
  writeTvboxCache(dbm, target.id, 36);
  out['S6-delete-existing'] = api.deleteAggregate(target.id);
  out['S6-delete-missing'] = api.deleteAggregate(999999);
  out['S6-rows-left'] = dbm.db
    .prepare('SELECT COUNT(*) AS n FROM aggregates WHERE id = ?')
    .get(target.id).n;
  out['S6-cache-left'] = dbm.db
    .prepare('SELECT COUNT(*) AS n FROM aggregate_tvbox_cache WHERE aggregate_id = ?')
    .get(target.id).n;
}

/**
 * 执行全部统计/行映射/CRUD 用例；返回 caseId -> 结果（可直接 JSON.stringify）。
 * api 为 src/aggregates.js 模块命名空间，dbm 为 src/db.js 模块命名空间。
 */
export function computeStatsCrudCases({ api, dbm }) {
  const out = {};
  const rid = seedStatsResources(dbm);
  const agg = seedAllStatsAggregates(api, dbm, rid);
  runRowCases(api, out);
  runStatsCases(api, out, agg);
  runRoundtripCase(api, dbm, out);
  runInsertEffectCase(api, dbm, out);
  runUpdateEffectCase(api, dbm, out);
  runDeleteCase(api, dbm, out);
  return out;
}
