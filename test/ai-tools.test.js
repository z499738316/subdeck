import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-tools-test-'));
process.env.DATA_DIR = dataDir;

const {
  AI_TOOL_SPECS,
  createAiToolContext,
  executeAiTool,
} = await import('../src/modules/ai-tools/service.js');
const { runAiChat } = await import('../src/modules/ai-assistant/service.js');
const { db, findResourceById, findResourceBySlug, insertResource } = await import('../src/db.js');
const { normalizeResourceInput } = await import('../src/resources.js');
const { ensureUnique } = await import('../src/shared/slug.js');
const { updateSettings } = await import('../src/settings.js');
const {
  findAggregateBySlug,
  insertAggregate,
  normalizeAggregateInput,
} = await import('../src/aggregates.js');

// 测试前生成未被资源/聚合共享命名空间占用的 slug。
function uniqueSlug(base) {
  return ensureUnique(base, (candidate) =>
    Boolean(findResourceBySlug(candidate) || findAggregateBySlug(candidate))
  );
}
const { recordAccessLog } = await import('../src/logs.js');
const { encryptSecret } = await import('../src/infra/crypto.js');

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

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function htmlResponse(value) {
  return new Response(value, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function seedTvbox() {
  const input = normalizeResourceInput({
    name: '我的 TVBox 源',
    slug: uniqueSlug('my-tvbox'),
    kind: 'tvbox_json',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: `${JSON.stringify(
      {
        sites: [
          {
            key: 'old_site',
            name: '旧站',
            type: 1,
            api: 'https://old.example.com/api.php/provide/vod/',
          },
        ],
        lives: [],
      },
      null,
      2
    )}\n`,
    accessToken: '',
    enabled: true,
  });
  assert.deepEqual(input.errors, []);
  return insertResource(input.value);
}

function seedAiModel({ withKey = false } = {}) {
  const input = normalizeResourceInput({
    name: 'AI 测试模型',
    slug: uniqueSlug('ai-test-model'),
    kind: 'ai_model',
    ai: {
      baseUrl: 'http://93.184.216.34',
      model: 'mock-model',
      auth: withKey ? 'auto' : 'none',
      apiKey: withKey ? 'ai-secret-key' : '',
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    },
  });
  assert.deepEqual(input.errors, []);
  if (withKey) input.value.aiKeyCipher = encryptSecret('ai-secret-key');
  return insertResource(input.value);
}

test('工具声明包含完整能力且名称唯一', () => {
  const names = AI_TOOL_SPECS.map((tool) => tool.function.name);
  assert.deepEqual(
    names.sort(),
    [
      'analyze_mihomo_rules',
      'fetch_raw',
      'fetch_url',
      'get_aggregate',
      'get_app_help',
      'get_recent_issues',
      'get_tvbox_resource',
      'inspect_page_structure',
      'inspect_site',
      'inspect_tvbox_resource',
      'list_aggregates',
      'list_resources',
      'list_subscriptions',
      'list_tvbox_resources',
      'probe_tvbox_api',
      'propose_create_resource',
      'propose_merge_tvbox_sites',
      'propose_remove_tvbox_sites',
      'propose_update_resource',
      'read_resource_content',
      'test_ai_model',
      'test_legado_book_source',
      'test_tvbox_site',
      'validate_resource',
      'validate_tvbox_config',
      'web_search',
    ].sort()
  );
  for (const tool of AI_TOOL_SPECS) {
    assert.equal(tool.type, 'function');
    assert.ok(tool.function.description.length > 20);
    assert.equal(tool.function.parameters.type, 'object');
  }
});

test('合并提案会去重、跳过非法站点且不写库', async () => {
  const resource = seedTvbox();
  const ctx = createAiToolContext({ resource });
  const listed = await executeAiTool('list_tvbox_resources', {}, ctx);
  assert.equal(listed.ok, true);
  assert.equal(listed.currentResourceId, resource.id);
  assert.ok(listed.resources.some((item) => item.id === resource.id));

  const result = await executeAiTool(
    'propose_merge_tvbox_sites',
    {
      sites: [
        {
          key: 'old_site',
          name: '重复旧站',
          type: 1,
          api: 'https://old.example.com/api.php/provide/vod/',
        },
        {
          key: 'new_site',
          name: '新站',
          type: 1,
          api: 'https://new.example.com/api.php/provide/vod/',
        },
        { name: '非法站', api: 'not-a-url' },
      ],
    },
    ctx
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.added.sites, 1);
  assert.equal(result.skipped.sites, 1);
  assert.equal(result.errors.length, 1);
  assert.equal(ctx.actions.length, 1);

  const action = ctx.actions[0];
  assert.equal(action.type, 'update');
  assert.equal(action.resourceId, resource.id);
  assert.equal(action.revision, resource.revision);
  assert.equal(action.merge.addedSites[0].name, '新站');
  assert.equal(action.merge.skippedSites[0].name, '重复旧站');

  const parsed = JSON.parse(action.content);
  assert.equal(parsed.sites.length, 2);
  assert.equal(parsed.sites[1].api, 'https://new.example.com/api.php/provide/vod/');

  // 提案只存在于上下文中，数据库里的资源没有被改写。
  const stored = findResourceById(resource.id);
  assert.equal(stored.revision, resource.revision);
  assert.equal(JSON.parse(stored.content).sites.length, 1);
});

test('当前资源读取和合并会优先使用编辑器里未保存的内容', async () => {
  const resource = seedTvbox();
  const editorContent = `${JSON.stringify(
    {
      sites: [
        {
          key: 'editor_site',
          name: '编辑器站点',
          type: 1,
          api: 'https://editor.example.com/api.php/provide/vod/',
        },
      ],
      lives: [],
    },
    null,
    2
  )}\n`;
  const ctx = createAiToolContext({ resource, content: editorContent });

  const read = await executeAiTool('get_tvbox_resource', { resource_id: resource.id }, ctx);
  assert.equal(read.ok, true);
  assert.ok(read.content.includes('editor_site'));

  const merged = await executeAiTool(
    'propose_merge_tvbox_sites',
    {
      sites: [
        {
          key: 'merged_site',
          name: '合并站点',
          type: 1,
          api: 'https://merged.example.com/api.php/provide/vod/',
        },
      ],
    },
    ctx
  );
  assert.equal(merged.ok, true);
  assert.equal(merged.added.sites, 1);
  const parsed = JSON.parse(ctx.actions[0].content);
  assert.deepEqual(
    parsed.sites.map((site) => site.key),
    ['editor_site', 'merged_site']
  );
});

test('修改提案遇到非法配置时返回错误且不生成 action', async () => {
  const resource = seedTvbox();
  const ctx = createAiToolContext({ resource });
  const result = await executeAiTool(
    'propose_update_resource',
    { content: '{"sites":"oops"}' },
    ctx
  );
  assert.equal(result.ok, false);
  assert.ok(result.error.includes('sites'));
  assert.equal(ctx.actions.length, 0);
});

test('创建提案自动生成随机唯一 slug，并拒绝 AI 模型类型', async () => {
  const ctx = createAiToolContext();
  const first = await executeAiTool(
    'propose_create_resource',
    { name: '演示规则', kind: 'rules', rule_type: 'proxy', content: 'DOMAIN,a.com,PROXY' },
    ctx
  );
  const second = await executeAiTool(
    'propose_create_resource',
    { name: '演示规则 2', kind: 'rules', rule_type: 'proxy', content: 'DOMAIN,b.com,PROXY' },
    ctx
  );
  const rejected = await executeAiTool(
    'propose_create_resource',
    { name: 'AI 模型', kind: 'ai_model', content: '{}' },
    ctx
  );

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(ctx.actions.length, 2);
  assert.match(ctx.actions[0].slug, /^rules-[a-z0-9]{8}$/);
  assert.match(ctx.actions[1].slug, /^rules-[a-z0-9]{8}$/);
  assert.notEqual(ctx.actions[0].slug, ctx.actions[1].slug);
  assert.equal(rejected.ok, false);
  assert.ok(rejected.error.includes('AI 模型'));
});

test('抓取工具拒绝内网地址', async () => {
  const ctx = createAiToolContext();
  const result = await executeAiTool('fetch_url', { url: 'http://127.0.0.1/admin' }, ctx);
  assert.equal(result.ok, false);
  assert.match(result.error, /内网|本地/);
});

test('探测 JSON CMS 接口并生成 type=1 站点', async () => {
  globalThis.fetch = async (url) => {
    assert.match(String(url), /ac=list/);
    return jsonResponse({
      class: [
        { type_id: 1, type_name: '电影' },
        { type_id: 2, type_name: '剧集' },
      ],
      list: [{ vod_id: 1, vod_name: '测试影片', vod_play_from: 'm3u8' }],
      total: 123,
      page: 1,
      pagecount: 1,
      limit: '20',
    });
  };
  try {
    const result = await executeAiTool(
      'probe_tvbox_api',
      { url: 'http://93.184.216.34/api.php/provide/vod/' },
      createAiToolContext()
    );
    assert.equal(result.ok, true);
    assert.equal(result.isCms, true);
    assert.equal(result.format, 'json');
    assert.equal(result.total, 123);
    assert.deepEqual(result.classes, ['电影', '剧集']);
    assert.equal(result.suggestedSite.type, 1);
    assert.equal(result.suggestedSite.api, 'http://93.184.216.34/api.php/provide/vod/');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('探测 XML CMS 接口并生成 type=0 站点', async () => {
  globalThis.fetch = async () =>
    new Response(
      '<?xml version="1.0" encoding="utf-8"?><rss version="5.1"><list total="2"><video><id>1</id><name>影片A</name></video><class><ty id="1">电影</ty></class></list></rss>',
      { status: 200, headers: { 'content-type': 'application/xml; charset=utf-8' } }
    );
  try {
    const result = await executeAiTool(
      'probe_tvbox_api',
      { url: 'http://93.184.216.34/api.php/provide/vod/at/xml/' },
      createAiToolContext()
    );
    assert.equal(result.ok, true);
    assert.equal(result.isCms, true);
    assert.equal(result.format, 'xml');
    assert.deepEqual(result.classes, ['电影']);
    assert.equal(result.suggestedSite.type, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('网站分析会提取页面中的采集接口候选和猜测路径', async () => {
  globalThis.fetch = async () =>
    htmlResponse(`<!doctype html><html><head><title>测试影视站</title></head><body>
      <a href="/api.php/provide/vod/?ac=list">采集接口</a>
      <script>var api = "https://v.example.com/api.php/provide/vod/at/json/";</script>
    </body></html>`);
  try {
    const result = await executeAiTool(
      'inspect_site',
      { url: 'http://93.184.216.34/' },
      createAiToolContext()
    );
    assert.equal(result.ok, true);
    assert.equal(result.title, '测试影视站');
    assert.ok(result.cms.includes('苹果CMS V10 采集接口'));
    const urls = result.candidates.map((item) => item.url);
    assert.ok(urls.includes('http://93.184.216.34/api.php/provide/vod/?ac=list'));
    assert.ok(urls.includes('https://v.example.com/api.php/provide/vod/at/json/'));
    assert.ok(result.guesses.length >= 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('资源总览只返回摘要并按类型过滤', async () => {
  const input = normalizeResourceInput({
    name: '秘密规则',
    slug: uniqueSlug('secret-rules'),
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: 'DOMAIN,secret.example,PROXY',
    accessToken: 'secret-access-token',
    enabled: true,
  });
  assert.deepEqual(input.errors, []);
  const resource = insertResource(input.value);
  const ctx = createAiToolContext();

  const all = await executeAiTool('list_resources', {}, ctx);
  assert.equal(all.ok, true);
  const serialized = JSON.stringify(all);
  assert.ok(!serialized.includes('secret-access-token'));
  assert.ok(!serialized.includes('DOMAIN,secret.example'));

  const filtered = await executeAiTool('list_resources', { kind: 'rules' }, ctx);
  assert.equal(filtered.ok, true);
  assert.ok(filtered.resources.every((item) => item.kind === 'rules'));
  assert.ok(filtered.resources.some((item) => item.id === resource.id));
});

test('聚合总览与详情不泄露访问密钥', async () => {
  const { rulesAggregate, ai, aiAggregate, ctx } = seedAggregateOverview();
  await assertAggregateOverviewNoSecrets({ rulesAggregate, ai, aiAggregate, ctx });
});

function seedAggregateOverview() {
  const rules = insertResource(
    normalizeResourceInput({
      name: '聚合规则源',
      slug: uniqueSlug('agg-rules'),
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      interval: 86400,
      description: '',
      content: 'DOMAIN,agg.example,PROXY',
      accessToken: '',
      enabled: true,
    }).value
  );
  const rulesInput = normalizeAggregateInput({
    name: '规则聚合测试',
    slug: 'rules-agg-test',
    kind: 'rules',
    ruleIds: [rules.id],
    config: { behavior: 'classical', format: 'text' },
    enabled: true,
  });
  assert.deepEqual(rulesInput.errors, []);
  const rulesAggregate = insertAggregate(rulesInput.value);

  const ai = seedAiModel();
  const aiInput = normalizeAggregateInput({
    name: 'AI 聚合测试',
    slug: 'ai-agg-test',
    kind: 'ai',
    config: {
      modelIds: [ai.id],
      strategy: 'random',
      failover: true,
      modelWeights: { [ai.id]: 35 },
    },
    enabled: true,
  });
  assert.deepEqual(aiInput.errors, []);
  const aiAggregate = insertAggregate(aiInput.value);
  assert.ok(aiAggregate.accessToken.length >= 6);

  const ctx = createAiToolContext();
  return { rulesAggregate, ai, aiAggregate, ctx };
}

async function assertAggregateOverviewNoSecrets({ rulesAggregate, ai, aiAggregate, ctx }) {
  const list = await executeAiTool('list_aggregates', {}, ctx);
  assert.equal(list.ok, true);
  assert.ok(list.aggregates.some((item) => item.id === rulesAggregate.id));
  const aiSummary = list.aggregates.find((item) => item.id === aiAggregate.id);
  assert.ok(aiSummary);
  // 旧 random 写入时归一化为 weighted，摘要默认也应是 weighted。
  assert.equal(aiSummary.strategy, 'weighted');
  assert.ok(!JSON.stringify(list).includes(aiAggregate.accessToken));

  const detail = await executeAiTool(
    'get_aggregate',
    { aggregate_id: aiAggregate.id },
    ctx
  );
  assert.equal(detail.ok, true);
  assert.equal(detail.strategy, 'weighted');
  assert.equal(detail.models.find((item) => item.id === ai.id).weight, 35);
  assert.ok(!JSON.stringify(detail).includes(aiAggregate.accessToken));
}

test('规则审计识别重复、策略冲突和格式错误', async () => {
  const result = await executeAiTool(
    'analyze_mihomo_rules',
    {
      content: [
        'DOMAIN,a.example,PROXY',
        'DOMAIN,a.example,PROXY',
        'DOMAIN,b.example,PROXY',
        'DOMAIN,b.example,DIRECT',
        'BROKEN',
        'MATCH,PROXY',
      ].join('\n'),
    },
    createAiToolContext()
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.stats.entries, 5);
  assert.equal(result.stats.duplicateLines, 1);
  assert.equal(result.stats.conflictCount, 1);
  assert.equal(result.malformedCount, 1);
  assert.equal(result.conflicts[0].payload, 'b.example');
});

test('TVBox 源体检会并发探测可用站点并跳过 Spider', async () => {
  const resource = insertResource(
    normalizeResourceInput({
      name: '体检源',
      slug: uniqueSlug('health-tvbox'),
      kind: 'tvbox_json',
      behavior: 'classical',
      format: 'text',
      interval: 86400,
      description: '',
      content: `${JSON.stringify(
        {
          sites: [
            {
              key: 'ok_site',
              name: '可用站',
              type: 1,
              api: 'http://93.184.216.34/api.php/provide/vod/',
            },
            {
              key: 'bad_site',
              name: '失效站',
              type: 1,
              api: 'http://93.184.216.35/api.php/provide/vod/',
            },
            { key: 'spider_site', name: 'Spider', type: 3, api: 'csp_Spider' },
          ],
          lives: [],
        },
        null,
        2
      )}\n`,
      accessToken: '',
      enabled: true,
    }).value
  );

  globalThis.fetch = async (url) => {
    if (String(url).includes('93.184.216.34')) {
      return jsonResponse({
        class: [{ type_id: 1, type_name: '电影' }],
        list: [{ vod_id: 1, vod_name: '测试影片', vod_play_from: 'm3u8' }],
        total: 1,
        page: 1,
        pagecount: 1,
        limit: '20',
      });
    }
    return new Response('boom', { status: 502 });
  };
  try {
    await assertTvBoxHealthResult(resource);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

async function assertTvBoxHealthResult(resource) {
  const result = await executeAiTool(
      'inspect_tvbox_resource',
      { resource_id: resource.id, limit: 12 },
      createAiToolContext()
    );
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.summary.checked, 2);
    assert.equal(result.summary.available, 1);
    assert.equal(result.summary.failed, 1);
    assert.equal(result.summary.spiderSites, 1);
    const okSite = result.sites.find((site) => site.key === 'ok_site');
    assert.equal(okSite.ok, true);
    assert.equal(okSite.format, 'json');
    assert.deepEqual(okSite.classes, ['电影']);

    const stored = findResourceById(resource.id);
    assert.equal(stored.revision, resource.revision);
}

test('清理提案按 key 删除站点且不写库', async () => {
  const resource = createCleanupTvBoxResource();
  await assertRemoveTvBoxSitesProposal(resource);
});

function createCleanupTvBoxResource() {
  const resource = insertResource(
    normalizeResourceInput({
      name: '待清理源',
      slug: uniqueSlug('cleanup-tvbox'),
      kind: 'tvbox_json',
      behavior: 'classical',
      format: 'text',
      interval: 86400,
      description: '',
      content: `${JSON.stringify(
        {
          sites: [
            {
              key: 'keep_site',
              name: '保留站',
              type: 1,
              api: 'https://keep.example.com/api.php/provide/vod/',
            },
            {
              key: 'drop_site',
              name: '删除站',
              type: 1,
              api: 'https://drop.example.com/api.php/provide/vod/',
            },
          ],
          lives: [],
        },
        null,
        2
      )}\n`,
      accessToken: '',
      enabled: true,
    }).value
  );
  return resource;
}

async function assertRemoveTvBoxSitesProposal(resource) {
  const ctx = createAiToolContext({ resource });

  const result = await executeAiTool(
    'propose_remove_tvbox_sites',
    { site_keys: ['drop_site'], summary: '清理失效站点' },
    ctx
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.removedCount, 1);
  assert.equal(result.remainingSites, 1);
  assert.equal(ctx.actions.length, 1);
  assert.equal(ctx.actions[0].type, 'update');
  assert.equal(ctx.actions[0].resourceId, resource.id);
  const parsed = JSON.parse(ctx.actions[0].content);
  assert.deepEqual(parsed.sites.map((site) => site.key), ['keep_site']);

  const stored = findResourceById(resource.id);
  assert.equal(stored.revision, resource.revision);
  assert.equal(JSON.parse(stored.content).sites.length, 2);

  const rejected = await executeAiTool(
    'propose_remove_tvbox_sites',
    { site_keys: ['keep_site', 'drop_site'] },
    ctx
  );
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /全部站点/);
  assert.equal(ctx.actions.length, 1);
}

test('AI 模型测试复用已保存密钥且结果不含密钥', async () => {
  const resource = seedAiModel({ withKey: true });
  globalThis.fetch = async (url, options) => {
    assert.match(String(url), /\/v1\/messages$/);
    const headers = new Headers(options?.headers || {});
    const authorization = headers.get('authorization') || '';
    const apiKey = headers.get('x-api-key') || '';
    assert.ok(
      authorization.includes('ai-secret-key') || apiKey.includes('ai-secret-key'),
      '上游请求应携带已保存的密钥'
    );
    return jsonResponse({ type: 'message', content: [{ type: 'text', text: 'ok' }] });
  };
  try {
    const result = await executeAiTool(
      'test_ai_model',
      { resource_id: resource.id },
      createAiToolContext()
    );
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.ok(Number(result.latencyMs) >= 0);
    assert.equal(result.results[0].ok, true);
    assert.ok(!JSON.stringify(result).includes('ai-secret-key'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('访问日志摘要只包含聚合计数，不含 IP 与 UA', async () => {
  recordAccessLog({
    kind: 'rules',
    targetType: 'resource',
    targetId: 1,
    targetName: '演示规则',
    path: '/rules/demo.list',
    status: 200,
    durationMs: 20,
    ip: '203.0.113.9',
    userAgent: 'UA-SECRET-TEST',
  });
  recordAccessLog({
    kind: 'rules',
    targetType: 'resource',
    targetId: 1,
    targetName: '演示规则',
    path: '/rules/missing.list',
    status: 404,
    durationMs: 8,
    ip: '203.0.113.9',
    userAgent: 'UA-SECRET-TEST',
  });

  const result = await executeAiTool(
    'get_recent_issues',
    { range: '24h' },
    createAiToolContext()
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(result.total >= 2);
  assert.ok(result.errors >= 1);
  assert.ok(result.topErrors.some((item) => item.path === '/rules/missing.list'));
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes('203.0.113.9'));
  assert.ok(!serialized.includes('UA-SECRET-TEST'));
});

test('订阅摘要和功能说明在未配置时也能安全返回', async () => {
  const subscriptions = await executeAiTool(
    'list_subscriptions',
    {},
    createAiToolContext()
  );
  assert.equal(subscriptions.ok, true, JSON.stringify(subscriptions));
  assert.equal(typeof subscriptions.configured, 'boolean');
  assert.ok(Array.isArray(subscriptions.subscriptions));
  assert.ok(
    subscriptions.subscriptions.every((item) => !('link' in item) && !('url' in item))
  );

  const help = await executeAiTool('get_app_help', { topic: 'tvbox' }, createAiToolContext());
  assert.equal(help.ok, true);
  assert.ok(help.sections.some((section) => section.topic === 'TVBox'));
});

test('agent loop 会执行工具、回填结果并返回创建提案', async () => {
  await runAgentLoopScenario();
});

async function runAgentLoopScenario() {
  updateSettings({
    aiBaseUrl: 'http://93.184.216.34/v1',
    aiModel: 'mock-model',
    aiApiKey: 'test-key',
  });

  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return jsonResponse({
        model: 'mock-model',
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: {
                    name: 'propose_create_resource',
                    arguments: JSON.stringify({
                      name: '测试规则',
                      slug: 'agent-rules',
                      kind: 'rules',
                      rule_type: 'proxy',
                      content: 'DOMAIN,example.com,PROXY',
                    }),
                  },
                },
              ],
            },
          },
        ],
      });
    }
    return jsonResponse({
      model: 'mock-model',
      choices: [
        { finish_reason: 'stop', message: { role: 'assistant', content: '已生成规则提案，请确认。' } },
      ],
    });
  };

  try {
    const result = await runAiChat({
      messages: [{ role: 'user', content: '生成一份规则' }],
      resource: null,
      desiredKind: 'rules',
    });
    assert.equal(calls, 2);
    assertAgentLoopResult(result);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function assertAgentLoopResult(result) {
  assert.equal(result.reply, '已生成规则提案，请确认。');
  assert.equal(result.actions.length, 1);
  assert.equal(result.actions[0].type, 'create');
  assert.equal(result.newResource.slug, 'agent-rules');
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].name, 'propose_create_resource');
  assert.equal(result.steps[0].ok, true);
}

test('上游不支持 tools 时回退旧版 JSON 协议', async () => {
  updateSettings({
    aiBaseUrl: 'http://93.184.216.34/v1',
    aiModel: 'mock-model',
    aiApiKey: 'test-key',
  });

  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return jsonResponse({ error: { message: 'tools is not supported by this model' } }, 400);
    }
    return jsonResponse({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              reply: '旧协议结果',
              proposal: null,
              new_resource: {
                name: '旧规则',
                kind: 'rules',
                ruleType: 'proxy',
                behavior: 'classical',
                format: 'text',
                content: 'DOMAIN,legacy.example,PROXY',
              },
            }),
          },
        },
      ],
    });
  };

  try {
    const result = await runAiChat({
      messages: [{ role: 'user', content: '生成一份规则' }],
      resource: null,
    });
    assert.equal(calls, 2);
    assert.equal(result.reply, '旧协议结果');
    assert.equal(result.actions.length, 0);
    assert.ok(result.newResource);
    assert.equal(result.newResource.content, 'DOMAIN,legacy.example,PROXY');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
