/*
 * 配置生成域特征测试的数据集与执行器（S4-10）：generateAggregateConfig /
 * previewAggregateConfig / buildRulesAggregateContent / fetchAggregateFormat 的
 * 合成输入、Sub-Store stub 与固定执行顺序。
 *
 * - 本模块不 import src/**：被测函数与 DB 写入由测试文件在设置 DATA_DIR 之后注入，
 *   保证同一文件在拆分前（cba28a6）与拆分后都能跑。
 * - 资源按固定顺序插入全新库并回写固定时间戳（RID 断言自增 id），聚合 id 同理（AID）；
 *   slug / 订阅名 / token 全部显式，输出中的时间只来自固定种子，期望值可跨次运行复现。
 * - substore stub 只绑 127.0.0.1 随机端口并记录全部请求；所有合成对象名带 s410c- 前缀。
 */
import { createServer } from 'node:http';

export const BASE_URL = 'https://s410.example.test';
export const BOOK_SOURCE_KIND = 'legado_book_source';

export const STUB_PROXIES_TEXT = [
  '- {"name":"s410c-node-a","type":"ss","server":"127.0.0.1","port":18100,"cipher":"aes-128-gcm","_substore_meta":"internal"}',
  '- {"name":"s410c-node-a","type":"ss","server":"127.0.0.1","port":18101,"cipher":"aes-128-gcm"}',
  '- {"name":"🚀 节点选择","type":"trojan","server":"127.0.0.1","port":18102}',
  '- {"name":"   ","type":"ss","server":"127.0.0.1","port":18103}',
  '- {"name":"s410c-node-b","type":"vmess","server":"127.0.0.1","port":18104}',
  '- {"name":"s410c-node-base","type":"ss","server":"{{BASE}}","port":18105}',
].join('\n');

/** 固定时间戳（秒递增，仅用于种子回写）。 */
export function fixedAt(second) {
  return `2026-11-01T00:00:${String(second).padStart(2, '0')}.000Z`;
}

/* ------------------------------------------------------------------ */
/* Sub-Store stub                                                      */
/* ------------------------------------------------------------------ */

function respondJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readStubBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      resolve(raw ? JSON.parse(raw) : null);
    });
  });
}

async function handleStubRequest(state, req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const record = {
    method: req.method,
    path: url.pathname,
    query: url.searchParams.toString(),
    body: req.method === 'POST' ? await readStubBody(req) : null,
  };
  state.requests.push(record);
  if (req.method === 'GET' && url.pathname === '/api/collections') {
    respondJson(res, 200, { status: 'success', data: [] });
  } else if (req.method === 'POST' && url.pathname === '/api/collections') {
    respondJson(res, 200, { status: 'success', data: record.body });
  } else if (req.method === 'GET' && url.pathname.startsWith('/download/collection/')) {
    const target = url.searchParams.get('target') || '';
    const text = target === 'ClashMeta' ? state.clashMetaText : (state.downloads.get(target) ?? '');
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(text);
  } else {
    respondJson(res, 404, { status: 'error', message: 'not found' });
  }
}

/** Sub-Store 引擎 stub：127.0.0.1 随机端口；记录请求，下载内容可按 target 覆盖。 */
export function createSubStoreStub() {
  const state = { clashMetaText: STUB_PROXIES_TEXT, downloads: new Map(), requests: [] };
  const server = createServer((req, res) => {
    handleStubRequest(state, req, res).catch(() => {
      res.destroy();
    });
  });
  return {
    state,
    started: new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    }),
    origin() {
      return `http://127.0.0.1:${server.address().port}`;
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

/* ------------------------------------------------------------------ */
/* 种子                                                                */
/* ------------------------------------------------------------------ */

export const RID = {
  alpha: 1,
  alpha2: 2,
  token: 3,
  weird: 4,
  yamlfmt: 5,
  off: 6,
  tv: 7,
  replace: 8,
  toc: 9,
  payload: 10,
  mismatch: 11,
  book: 12,
  bookEmpty: 13,
  aiKey: 14,
  aiNoKey: 15,
  aiNone: 16,
  aiOff: 17,
};

const RULE_BASE = {
  kind: 'rules',
  ruleType: 'proxy',
  behavior: 'classical',
  format: 'text',
  interval: 86400,
  description: '',
  accessToken: '',
  enabled: true,
};

function seedResource(dbm, out, key, second, resource) {
  const created = dbm.insertResource(resource);
  if (Number(created.id) !== RID[key]) {
    throw new Error(`资源 ${key} 的 id 应为 ${RID[key]}，实际 ${created.id}`);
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

function seedRuleResources(dbm, out) {
  seedResource(dbm, out, 'alpha', 1, {
    ...RULE_BASE,
    slug: 's410c-rules.alpha',
    name: 's410c 规则 alpha',
    content: 'DOMAIN-SUFFIX,alpha.example,PROXY\nDOMAIN,alpha-direct.example,DIRECT\n',
  });
  seedResource(dbm, out, 'alpha2', 2, {
    ...RULE_BASE,
    slug: 's410c-rules+alpha',
    name: 's410c 规则重名',
    interval: 30,
    content: 'DOMAIN-SUFFIX,alpha.example,PROXY\nDOMAIN-SUFFIX,alpha2.example,PROXY\n',
  });
  seedResource(dbm, out, 'token', 3, {
    ...RULE_BASE,
    slug: 's410c-rules-token',
    name: 's410c 带密钥规则',
    accessToken: 's410c-restok',
    interval: 3600,
    content: 'DOMAIN,token.example,PROXY\n',
  });
  seedResource(dbm, out, 'weird', 4, {
    ...RULE_BASE,
    slug: 's410c-rules-weird',
    name: 's410c 非法behavior',
    behavior: 'weird',
    interval: 7200,
    content: 'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve\n',
  });
}

function seedMoreResources(dbm, out) {
  seedResource(dbm, out, 'yamlfmt', 5, {
    ...RULE_BASE,
    slug: 's410c-rules-yaml',
    name: 's410c YAML格式',
    behavior: 'domain',
    format: 'yaml',
    content: '# 注释\nDOMAIN-SUFFIX,yamlfmt.example,PROXY\n',
  });
  seedResource(dbm, out, 'off', 6, {
    ...RULE_BASE,
    slug: 's410c-rules-off',
    name: 's410c 停用规则',
    enabled: false,
    content: 'DOMAIN,off.example,PROXY\n',
  });
  seedResource(dbm, out, 'tv', 7, {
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
  seedResource(dbm, out, 'replace', 8, {
    ...RULE_BASE,
    ruleType: 'replace',
    slug: 's410c-replace',
    name: 's410c 净化规则',
    content: JSON.stringify([
      { id: 1001, name: 's410c 去广告', pattern: '\\s*广告\\s*', replacement: '' },
    ]),
  });
}

function seedLateResources(dbm, out) {
  // toc / payload 的时间戳晚于种子聚合，锁定 lastModified 取“最新资源时间”分支。
  seedResource(dbm, out, 'toc', 31, {
    ...RULE_BASE,
    ruleType: 'toc',
    slug: 's410c-toc',
    name: 's410c 目录规则',
    content: JSON.stringify([
      { id: 2001, name: 's410c 章节', rule: '第\\S+章', example: '第一章' },
    ]),
  });
  seedResource(dbm, out, 'payload', 30, {
    ...RULE_BASE,
    slug: 's410c-rules-payload',
    name: 's410c 旧YAML',
    content: 'payload:\n  - "DOMAIN-SUFFIX,payload.example,PROXY"\n',
  });
  seedResource(dbm, out, 'mismatch', 11, {
    ...RULE_BASE,
    behavior: 'domain',
    slug: 's410c-rules-domain',
    name: 's410c 域名规则',
    content: 'DOMAIN-SUFFIX,mismatch.example,PROXY\n',
  });
  seedResource(dbm, out, 'book', 12, {
    slug: 's410c-book',
    name: 's410c 书源合集',
    kind: BOOK_SOURCE_KIND,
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
}

function seedAiResources(dbm, out) {
  seedResource(
    dbm,
    out,
    'aiKey',
    14,
    aiResource('s410c-ai-key', 's410c 有密钥', true, 'v1.s410c.cipher', 'x-api-key'),
  );
  seedResource(
    dbm,
    out,
    'aiNoKey',
    15,
    aiResource('s410c-ai-nokey', 's410c 无密钥', true, '', 'x-api-key'),
  );
  seedResource(
    dbm,
    out,
    'aiNone',
    16,
    aiResource('s410c-ai-none', 's410c 免鉴权', true, '', 'none'),
  );
  seedResource(
    dbm,
    out,
    'aiOff',
    17,
    aiResource('s410c-ai-off', 's410c 停用模型', false, 'v1.s410c.cipher', 'x-api-key'),
  );
}

function seedEmptyBookResource(dbm, out) {
  seedResource(dbm, out, 'bookEmpty', 13, {
    slug: 's410c-book-empty',
    name: 's410c 空书源合集',
    kind: BOOK_SOURCE_KIND,
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '[]',
    accessToken: '',
    enabled: true,
  });
}

/** 全部种子资源（固定顺序插入，rid 与 RID 一一对应）。 */
export function seedConfigResources(dbm) {
  const out = {};
  seedRuleResources(dbm, out);
  seedMoreResources(dbm, out);
  seedLateResources(dbm, out);
  seedEmptyBookResource(dbm, out);
  seedAiResources(dbm, out);
  return out;
}

/* ------------------------------------------------------------------ */
/* 聚合种子                                                            */
/* ------------------------------------------------------------------ */

export const AID = {
  g1: 1,
  g2: 2,
  g3a: 3,
  g3b: 4,
  g3c: 5,
  rulesText: 6,
  rulesYaml: 7,
  rulesToc: 8,
  fmt: 9,
};

function insertAggregateAt(api, dbm, key, second, value) {
  const created = api.insertAggregate(value);
  if (Number(created.id) !== AID[key]) {
    throw new Error(`聚合 ${key} 的 id 应为 ${AID[key]}，实际 ${created.id}`);
  }
  dbm.db
    .prepare('UPDATE aggregates SET created_at = ?, updated_at = ? WHERE id = ?')
    .run(fixedAt(second), fixedAt(second), created.id);
  return api.findAggregateById(created.id);
}

function substoreValue(api, name, slug, subscriptions, options, extra = {}) {
  const normalized = api.normalizeAggregateInput({
    name,
    slug,
    kind: 'substore',
    subscriptions,
    options,
  });
  if (normalized.errors.length) {
    throw new Error(`${slug} 归一化失败：${normalized.errors.join('；')}`);
  }
  return { ...normalized.value, ...extra };
}

function rulesValue(api, name, slug, config, ruleIds) {
  const normalized = api.normalizeAggregateInput({ name, slug, kind: 'rules', config, ruleIds });
  if (normalized.errors.length) {
    throw new Error(`${slug} 归一化失败：${normalized.errors.join('；')}`);
  }
  return normalized.value;
}

const G1_RULE_IDS = (rid) => [
  rid.alpha.id,
  rid.alpha2.id,
  rid.token.id,
  rid.weird.id,
  rid.yamlfmt.id,
  rid.off.id,
  rid.tv.id,
  rid.replace.id,
];
const G5_RULE_IDS = (rid) => [
  rid.alpha.id,
  rid.alpha2.id,
  rid.payload.id,
  rid.off.id,
  rid.mismatch.id,
];

const NO_SUBSCRIPTION_VALUE = {
  slug: 's410c-sub-nosub',
  name: 's410c 无订阅聚合',
  kind: 'substore',
  collection: '',
  config: {},
  ruleIds: [],
  rulePolicies: {},
  options: {},
  accessToken: '',
  enabled: true,
  hidden: false,
};

function seedGenerateAggregates(api, dbm, rid) {
  const out = {};
  out.g1 = insertAggregateAt(
    api,
    dbm,
    'g1',
    21,
    substoreValue(
      api,
      's410c 订阅聚合一',
      's410c-sub-one',
      ['s410c-sub-a', 's410c-sub-b'],
      { dns: 'system' },
      {
        ruleIds: G1_RULE_IDS(rid),
        rulePolicies: { [rid.alpha.id]: 'DIRECT' },
      },
    ),
  );
  out.g2 = insertAggregateAt(
    api,
    dbm,
    'g2',
    22,
    substoreValue(api, 's410c 订阅聚合二', 's410c-sub-two', ['s410c-sub-c'], {
      dns: 'fake-ip',
      ipv6: true,
      allowLan: true,
      mixedPort: 7891,
    }),
  );
  out.g3a = insertAggregateAt(
    api,
    dbm,
    'g3a',
    23,
    substoreValue(api, 's410c 空节点聚合', 's410c-sub-empty', ['s410c-err-a'], {}),
  );
  out.g3b = insertAggregateAt(
    api,
    dbm,
    'g3b',
    24,
    substoreValue(api, 's410c 全停用聚合', 's410c-sub-off', ['s410c-err-b'], {}),
  );
  dbm.setSubscriptionEnabled('s410c-err-b', false);
  out.g3c = insertAggregateAt(api, dbm, 'g3c', 25, NO_SUBSCRIPTION_VALUE);
  return out;
}

function seedRulesAndFormatAggregates(api, dbm, rid) {
  const out = {};
  out.rulesText = insertAggregateAt(
    api,
    dbm,
    'rulesText',
    26,
    rulesValue(
      api,
      's410c 规则聚合文本',
      's410c-rules-text',
      { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      G5_RULE_IDS(rid),
    ),
  );
  out.rulesYaml = insertAggregateAt(
    api,
    dbm,
    'rulesYaml',
    27,
    rulesValue(
      api,
      's410c 规则聚合YAML',
      's410c-rules-yaml',
      { ruleType: 'proxy', behavior: 'classical', format: 'yaml' },
      G5_RULE_IDS(rid),
    ),
  );
  out.rulesToc = insertAggregateAt(
    api,
    dbm,
    'rulesToc',
    28,
    rulesValue(api, 's410c 目录规则聚合', 's410c-rules-toc', { ruleType: 'toc' }, [rid.toc.id]),
  );
  out.fmt = insertAggregateAt(
    api,
    dbm,
    'fmt',
    29,
    substoreValue(api, 's410c 格式转换聚合', 's410c-sub-fmt', ['s410c-fmt-sub'], {}),
  );
  return out;
}

/** 全部种子聚合（固定顺序插入，id 与 AID 一一对应）。 */
export function seedConfigAggregates(api, dbm, rid) {
  return {
    ...seedGenerateAggregates(api, dbm, rid),
    ...seedRulesAndFormatAggregates(api, dbm, rid),
  };
}

/* ------------------------------------------------------------------ */
/* 用例执行                                                            */
/* ------------------------------------------------------------------ */

/** 捕获被测函数抛出的 HttpError；错误态统一记录 status / message / extra。 */
async function captureError(fn) {
  try {
    await fn();
    return { thrown: false, status: 0, message: '', extra: null };
  } catch (err) {
    return {
      thrown: true,
      status: err.status ?? 0,
      message: err.message,
      extra: err.extra ?? null,
    };
  }
}

function emptyNodesCall(stub, api, aggregate) {
  return async () => {
    stub.state.clashMetaText = '';
    try {
      return await api.generateAggregateConfig(aggregate);
    } finally {
      stub.state.clashMetaText = STUB_PROXIES_TEXT;
    }
  };
}

async function runGenerateCases({ api, out, agg, stub }) {
  stub.state.requests.length = 0;
  out['G1-generate-default'] = {
    ...(await api.generateAggregateConfig(agg.g1)),
    requests: stub.state.requests.slice(),
  };
  stub.state.requests.length = 0;
  out['G2-generate-fakeip'] = {
    ...(await api.generateAggregateConfig(agg.g2)),
    requests: stub.state.requests.slice(),
  };
  out['G3a-generate-empty-nodes'] = await captureError(emptyNodesCall(stub, api, agg.g3a));
  out['G3b-generate-all-disabled'] = await captureError(() => api.generateAggregateConfig(agg.g3b));
  out['G3c-generate-no-subscription'] = await captureError(() =>
    api.generateAggregateConfig(agg.g3c),
  );
}

async function runRulesCases({ api, out, agg, rid }) {
  out['G5-rules-text'] = api.buildRulesAggregateContent(agg.rulesText);
  out['G5-rules-yaml'] = api.buildRulesAggregateContent(agg.rulesYaml);
  out['G6a-rules-all-skipped'] = await captureError(() =>
    api.buildRulesAggregateContent({ ...agg.rulesText, ruleIds: [rid.off.id, rid.mismatch.id] }),
  );
  out['G6b-rules-empty'] = await captureError(() =>
    api.buildRulesAggregateContent({ ...agg.rulesText, ruleIds: [] }),
  );
  out['G7-rules-legado-toc'] = api.buildRulesAggregateContent(agg.rulesToc);
}

function previewInputs(rid) {
  return [...previewContentInputs(rid), ...previewMoreInputs(rid)];
}

function previewContentInputs(rid) {
  return [
    [
      'G8-preview-rules',
      {
        name: 's410c 预览规则',
        slug: 's410c-prev-rules',
        kind: 'rules',
        config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
        ruleIds: [rid.alpha.id, rid.off.id],
      },
    ],
    [
      'G8-preview-book-source',
      {
        name: 's410c 预览书源',
        slug: 's410c-prev-book',
        kind: 'book_source',
        config: { mode: 'selected', resourceIds: [rid.book.id], healthFilter: 'all' },
      },
    ],
    [
      'G8-preview-book-source-degraded',
      {
        name: 's410c 预览空书源',
        slug: 's410c-prev-book-empty',
        kind: 'book_source',
        config: { mode: 'selected', resourceIds: [rid.bookEmpty.id], healthFilter: 'reachable' },
      },
    ],
  ];
}

function previewMoreInputs(rid) {
  return [
    [
      'G8-preview-tvbox',
      {
        name: 's410c 预览TVBox',
        slug: 's410c-prev-tvbox',
        kind: 'tvbox',
        config: { sources: [], customResourceIds: [rid.tv.id] },
      },
    ],
    [
      'G8-preview-ai',
      {
        name: 's410c 预览AI',
        slug: 's410c-prev-ai',
        kind: 'ai',
        accessToken: 's410c-aitok',
        config: {
          modelIds: [rid.aiKey.id, rid.aiNoKey.id, rid.aiNone.id, rid.aiOff.id, rid.alpha.id],
          modelWeights: { [String(rid.aiKey.id)]: 25 },
        },
      },
    ],
    [
      'G8-preview-profile',
      {
        name: 's410c 预览整包',
        slug: 's410c-prev-profile',
        kind: 'profile',
        accessToken: 's410c-proftok',
        config: {
          subscriptions: [{ name: 's410c-prof-sub' }],
          rules: [{ type: 'resource', id: rid.alpha.id }],
          groups: [],
          final: 'REJECT',
        },
      },
    ],
  ];
}

/*
 * profile 预览不为订阅创建隐藏链接（createLinks:false），provider URL 里的
 * `/sub/<prefix>-<8位base36>.yaml` 是随机 slug：校验形状后替换为占位，保证期望值
 * 可复现；slug 定长，stats.bytes 不受影响。
 */
const RANDOM_SUB_LINK = /\/sub\/sub-[a-z0-9]{8}\.yaml/g;

function maskProfilePreviewSlug(result) {
  const matches = result.content.match(RANDOM_SUB_LINK) || [];
  if (!matches.length) {
    throw new Error('profile 预览内容应包含随机订阅链接 slug');
  }
  return { ...result, content: result.content.replaceAll(RANDOM_SUB_LINK, '/sub/<sub-link>.yaml') };
}

async function runPreviewCases({ api, out, rid, stub }) {
  stub.state.requests.length = 0;
  const substore = await api.previewAggregateConfig(
    {
      name: 's410c 预览订阅',
      slug: 's410c-prev-sub',
      kind: 'substore',
      subscriptions: ['s410c-prev-subname'],
    },
    BASE_URL,
  );
  out['G8-preview-substore'] = { result: substore, requests: stub.state.requests.slice() };
  for (const [id, input] of previewInputs(rid)) {
    const result = await api.previewAggregateConfig(input, BASE_URL);
    out[id] = id === 'G8-preview-profile' ? maskProfilePreviewSlug(result) : result;
  }
  out['G9-preview-error'] = await captureError(() =>
    api.previewAggregateConfig(
      { name: '', slug: 's410c-prev-bad', kind: 'substore', subscriptions: ['s410c-prev-subname'] },
      BASE_URL,
    ),
  );
}

function formatById(api, id) {
  const format = api.AGGREGATE_FORMATS.find((item) => item.id === id);
  if (!format) throw new Error(`找不到订阅格式 ${id}`);
  return format;
}

async function runFetchCases({ api, out, agg, stub }) {
  const surge = formatById(api, 'surge');
  const stash = formatById(api, 'stash');
  const loon = formatById(api, 'loon');
  stub.state.downloads.set('Surge', 's410c surge body');
  stub.state.downloads.set('Stash', 's410c stash body');
  stub.state.requests.length = 0;
  out['G10a-fetch-with-options'] = {
    result: await api.fetchAggregateFormat(agg.fmt, surge, {
      includeUnsupportedProxy: true,
      prettyYaml: true,
      noFlow: true,
    }),
    requests: stub.state.requests.slice(),
  };
  stub.state.requests.length = 0;
  out['G10b-fetch-default'] = {
    result: await api.fetchAggregateFormat(agg.fmt, stash),
    requests: stub.state.requests.slice(),
  };
  out['G10c-fetch-empty-content'] = await captureError(() =>
    api.fetchAggregateFormat(agg.fmt, loon),
  );
  out['G10d-fetch-non-substore'] = await captureError(() =>
    api.fetchAggregateFormat(agg.rulesText, surge),
  );
  out['G10e-fetch-null-format'] = await captureError(() => api.fetchAggregateFormat(agg.fmt, null));
  out['G10f-fetch-string-format'] = await captureError(() =>
    api.fetchAggregateFormat(agg.fmt, 'json'),
  );
}

/**
 * 执行全部配置生成域用例；返回 caseId -> 结果（可直接 JSON.stringify）。
 * api 为 src/aggregates.js 模块命名空间，dbm 为 src/db.js 模块命名空间。
 */
export async function computeConfigCases({ api, dbm, stub }) {
  const out = {};
  const rid = seedConfigResources(dbm);
  const agg = seedConfigAggregates(api, dbm, rid);
  await runGenerateCases({ api, out, agg, stub });
  await runRulesCases({ api, out, agg, rid });
  await runPreviewCases({ api, out, rid, stub });
  await runFetchCases({ api, out, agg, stub });
  out['G11-export-names'] = Object.keys(api).sort();
  return out;
}
