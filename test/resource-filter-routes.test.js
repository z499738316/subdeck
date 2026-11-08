import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FILTER_HASH,
  aggregateRouteHash,
  editorBackPlan,
  filterToHash,
  hashToFilter,
  legacyRouteRedirect,
  parseRoute,
  resolveEditorBack,
  returnFilterForResource,
} from '../public/js/app.js';

const EXPECTED = [
  ['all', '#/'],
  ['rules', '#/rules'],
  ['rules:proxy', '#/rules/proxy'],
  ['rules:replace', '#/rules/replace'],
  ['rules:toc', '#/rules/toc'],
  ['tvbox_json', '#/tvbox'],
  ['legado_book_source', '#/booksources'],
  ['opml', '#/opml'],
  ['ai_model', '#/ai-models'],
  ['subscriptions', '#/subscriptions'],
  ['raw', '#/generic'],
  ['mcp', '#/mcp'],
];

test('筛选映射：12 个状态 hash 两两不同且可双向解析', () => {
  assert.equal(EXPECTED.length, 12);
  assert.deepEqual(Object.keys(FILTER_HASH).sort(), EXPECTED.map(([filter]) => filter).sort());
  const hashes = new Set();
  for (const [filter, hash] of EXPECTED) {
    assert.equal(filterToHash(filter), hash, `${filter} 的规范 hash`);
    assert.equal(hashToFilter(hash), filter, `${hash} 反解为 ${filter}`);
    hashes.add(hash);
  }
  assert.equal(hashes.size, 12, '12 个筛选 URL 必须两两不同');
});

test('parseRoute：12 个规范筛选 URL 解析为列表筛选', () => {
  for (const [filter, hash] of EXPECTED) {
    assert.deepEqual(parseRoute(hash), { name: 'list', filter }, `${hash} → ${filter}`);
  }
});

test('parseRoute：空 hash / # / #/ 等价于全部', () => {
  for (const hash of ['', '#', '#/']) {
    assert.deepEqual(parseRoute(hash), { name: 'list', filter: 'all' });
  }
  assert.equal(filterToHash('missing-filter'), '#/', '未知筛选降级到全部');
  assert.equal(hashToFilter('#/unknown'), null);
});

test('parseRoute：既有规范路由保持不变', () => {
  assert.deepEqual(parseRoute('#/subscriptions'), { name: 'list', filter: 'subscriptions' });
  assert.deepEqual(parseRoute('#/booksources'), {
    name: 'list',
    filter: 'legado_book_source',
  });
  assert.deepEqual(parseRoute('#/r/123'), { name: 'editor', id: 123 });
  assert.deepEqual(parseRoute('#/settings'), { name: 'settings' });
  assert.deepEqual(parseRoute('#/aggregates'), { name: 'aggregates', kind: '' });
  assert.deepEqual(parseRoute('#/ai'), { name: 'ai' });
  assert.deepEqual(parseRoute('#/logs'), { name: 'logs' });
  assert.deepEqual(parseRoute('#/stats'), { name: 'logs' });
});

test('parseRoute：聚合类型筛选与 MCP 深链', () => {
  assert.deepEqual(parseRoute('#/aggregates?kind=mcp'), { name: 'aggregates', kind: 'mcp' });
  assert.deepEqual(parseRoute('#/aggregates?kind=rules'), { name: 'aggregates', kind: 'rules' });
  assert.deepEqual(parseRoute('#/aggregates?kind=bogus'), { name: 'aggregates', kind: '' });
  assert.deepEqual(parseRoute('#/aggregates?kind=all'), { name: 'aggregates', kind: '' });
  assert.deepEqual(parseRoute('#/aggregates/mcp'), { name: 'aggregates', kind: 'mcp' });
  assert.deepEqual(parseRoute('#/aggregates/mcp/12'), {
    name: 'aggregates',
    kind: 'mcp',
    mcpId: 12,
  });
  assert.deepEqual(parseRoute('#/aggregates/mcp/0'), { name: 'aggregates', kind: 'mcp' });
  assert.deepEqual(parseRoute('#/aggregates/mcp/not-a-number'), {
    name: 'aggregates',
    kind: 'mcp',
  });
});

test('aggregateRouteHash：详情 > 类型筛选 > 全部', () => {
  assert.equal(aggregateRouteHash({ name: 'aggregates', kind: '' }), '#/aggregates');
  assert.equal(aggregateRouteHash({ name: 'aggregates', kind: 'all' }), '#/aggregates');
  assert.equal(
    aggregateRouteHash({ name: 'aggregates', kind: 'mcp' }),
    '#/aggregates?kind=mcp'
  );
  assert.equal(
    aggregateRouteHash({ name: 'aggregates', kind: 'mcp', mcpId: 9 }),
    '#/aggregates/mcp/9'
  );
});

test('legacyRouteRedirect：旧 MCP 服务/聚合地址映射到新 IA', () => {
  assert.deepEqual(legacyRouteRedirect('#/services/mcp'), { hash: '#/mcp' });
  assert.deepEqual(legacyRouteRedirect('#/services/mcp-aggregations'), {
    hash: '#/aggregates?kind=mcp',
  });
  assert.deepEqual(legacyRouteRedirect('#/services/mcp-aggregations/7'), {
    hash: '#/aggregates/mcp/7',
  });
  assert.deepEqual(legacyRouteRedirect('#/services/mcp-aggregations/not-a-number'), {
    hash: '#/aggregates?kind=mcp',
    notice: 'MCP 聚合不存在或已删除',
  });
  assert.deepEqual(legacyRouteRedirect('#/services/mcp-aggregations/0'), {
    hash: '#/aggregates?kind=mcp',
    notice: 'MCP 聚合不存在或已删除',
  });
  for (const hash of ['#/mcp', '#/services/family', '#/services/clients', '#/aggregates']) {
    assert.equal(legacyRouteRedirect(hash), null, `${hash} 不应再触发旧路由跳转`);
  }
});

test('parseRoute：四个旧 hash 地址不再兼容，按未知路由兜底', () => {
  for (const hash of [
    '#/subscriptions/checks',
    '#/substore',
    '#/collections',
    '#/booksources/checks',
  ]) {
    const route = parseRoute(hash);
    assert.deepEqual(route, { name: 'list', filter: 'all', unknown: true }, `${hash} 按未知路由`);
    assert.equal(filterToHash(route.filter), '#/', `${hash} 最终规范化为全部资源`);
  }
});

test('parseRoute：#/ai 与 #/ai-models 精确区分，未知值降级到全部', () => {
  assert.deepEqual(parseRoute('#/ai'), { name: 'ai' });
  assert.deepEqual(parseRoute('#/ai-models'), { name: 'list', filter: 'ai_model' });
  for (const hash of [
    '#/rules/unknown',
    '#/rules/',
    '#/ai_model',
    '#/tvbox_json',
    '#/foo',
    '#/r/not-a-number',
    '#/Rules',
  ]) {
    assert.deepEqual(parseRoute(hash), { name: 'list', filter: 'all', unknown: true }, hash);
  }
});

test('returnFilterForResource：规则按子类型兜底，其余按类型', () => {
  assert.equal(returnFilterForResource({ kind: 'rules', ruleType: 'proxy' }), 'rules:proxy');
  assert.equal(returnFilterForResource({ kind: 'rules', ruleType: 'replace' }), 'rules:replace');
  assert.equal(returnFilterForResource({ kind: 'rules', ruleType: 'toc' }), 'rules:toc');
  assert.equal(returnFilterForResource({ kind: 'rules' }), 'rules:proxy', '缺失 ruleType 默认 proxy');
  assert.equal(returnFilterForResource({ kind: 'rules', ruleType: 'bogus' }), 'rules:proxy');
  assert.equal(returnFilterForResource({ kind: 'tvbox_json' }), 'tvbox_json');
  assert.equal(returnFilterForResource({ kind: 'legado_book_source' }), 'legado_book_source');
  assert.equal(returnFilterForResource({ kind: 'opml' }), 'opml');
  assert.equal(returnFilterForResource({ kind: 'ai_model' }), 'ai_model');
  assert.equal(returnFilterForResource({ kind: 'raw' }), 'raw');
  assert.equal(returnFilterForResource({ kind: 'unknown' }), 'all');
  assert.equal(returnFilterForResource(null), 'all');
});

test('resolveEditorBack：有来源后退、无来源按类型 push 兜底', () => {
  // 该函数依赖模块内的 editorOrigin；无来源时按资源类型兜底。
  assert.deepEqual(resolveEditorBack({ id: 7, kind: 'rules', ruleType: 'toc' }), {
    mode: 'push',
    hash: '#/rules/toc',
  });
  assert.deepEqual(resolveEditorBack({ id: 8, kind: 'ai_model' }), {
    mode: 'push',
    hash: '#/ai-models',
  });
  assert.deepEqual(resolveEditorBack({ id: 9, kind: 'raw' }), {
    mode: 'push',
    hash: '#/generic',
  });
  assert.deepEqual(resolveEditorBack(null), { mode: 'push', hash: '#/' });
});

test('editorBackPlan：来源匹配时 pop 返回，来源失效/换资源时按类型兜底', () => {
  const resource = { id: 7, kind: 'rules', ruleType: 'replace' };
  assert.deepEqual(editorBackPlan(resource, { editorId: 7, filter: 'all' }), {
    mode: 'back',
  }, '来源 id 匹配即回退，返回原筛选由历史承载');
  assert.deepEqual(editorBackPlan(resource, { editorId: 8, filter: 'all' }), {
    mode: 'push',
    hash: '#/rules/replace',
  }, '来源属于其他资源时不得沿用');
  assert.deepEqual(editorBackPlan(resource, null), {
    mode: 'push',
    hash: '#/rules/replace',
  });
  assert.deepEqual(editorBackPlan({ id: 9, kind: 'tvbox_json' }, { editorId: 9 }), {
    mode: 'back',
  });
  assert.deepEqual(editorBackPlan({ id: 10, kind: 'legado_book_source' }, { editorId: 10 }), {
    mode: 'back',
  });
});
