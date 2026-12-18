/*
 * D-AC-01/04/08：默认关闭逐字节一致、5 路径映射探针、官方示例 dogfooding、
 * ETag/304/HEAD/计数头/恢复、输出相同与超限 fail-open、管理端预览不执行。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  createPluginContext,
  installOfficial,
  nextIp,
  parseJson,
  pluginsServiceOf,
  probeSource,
  validPackage,
  type PluginContext,
  type PluginHttpResult,
} from './helpers/plugin-fixtures.ts';
import { mapProxyFormatInput, mapRulesAggregateInput } from '../src/modules/plugins/mapping.js';
import { transformAggregate, transformFormat } from '../src/modules/plugins/public-hook.js';

const OFFICIAL_RULES = [
  'DOMAIN-SUFFIX,ads.example.com,REJECT',
  'DOMAIN-SUFFIX,track.example.com,REJECT',
];

function snapshot(res: PluginHttpResult) {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(res.headers)) {
    if (['date', 'x-request-id'].includes(key.toLowerCase())) continue;
    headers[key] = String(value);
  }
  return { status: res.statusCode, body: res.body, headers };
}

function assertSame(a: ReturnType<typeof snapshot>, b: ReturnType<typeof snapshot>, label: string) {
  assert.equal(b.status, a.status, `${label}: status`);
  assert.equal(b.body, a.body, `${label}: body`);
  assert.deepEqual(b.headers, a.headers, `${label}: headers`);
}

function etagOf(body: string) {
  return `"${crypto.createHash('sha1').update(body).digest('hex')}"`;
}

async function seedFivePaths(ctx: PluginContext) {
  const text = await ctx.createAggregate({ ruleType: 'proxy', format: 'text' });
  const yaml = await ctx.createAggregate({ ruleType: 'proxy', format: 'yaml' });
  const replace = await ctx.createAggregate({ ruleType: 'replace' });
  const toc = await ctx.createAggregate({ ruleType: 'toc' });
  return { text, yaml, replace, toc };
}

async function fetchRulePaths(
  ctx: PluginContext,
  slugs: {
    text: string;
    yaml: string;
    replace: string;
    toc: string;
  },
) {
  const paths = [
    `/rules/proxy/${slugs.text}`,
    `/rules/proxy/${slugs.yaml}`,
    `/rules/proxy/${slugs.text}.sing-box.json`,
    `/rules/proxy/${slugs.text}.adguard.txt`,
    `/rules/replacerule/${slugs.replace}`,
    `/rules/tocrule/${slugs.toc}`,
  ];
  const out: PluginHttpResult[] = [];
  for (const pathname of paths) out.push(await ctx.publicGet(pathname));
  return out;
}

test('默认关闭/未绑定/停用/绑定其他聚合：5 路径响应逐字节一致且不启动子进程', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await seedFivePaths(ctx);
  const other = await ctx.createAggregate({ ruleType: 'proxy' });
  const baseline = await fetchRulePaths(ctx, {
    text: agg.text.slug,
    yaml: agg.yaml.slug,
    replace: agg.replace.slug,
    toc: agg.toc.slug,
  });
  const installed = await ctx.install({
    ...validPackage('export default (i) => i.content + "!";', { id: 'zz-off' }),
    acknowledgeRisk: true,
  });
  assert.equal(installed.statusCode, 201);
  const unbound = await fetchRulePaths(ctx, {
    text: agg.text.slug,
    yaml: agg.yaml.slug,
    replace: agg.replace.slug,
    toc: agg.toc.slug,
  });
  unbound.forEach((item, index) =>
    assertSame(snapshot(baseline[index]), snapshot(item), `unbound-${index}`),
  );
  await ctx.bind('zz-off', [other.aggregateId]);
  const otherBound = await fetchRulePaths(ctx, {
    text: agg.text.slug,
    yaml: agg.yaml.slug,
    replace: agg.replace.slug,
    toc: agg.toc.slug,
  });
  otherBound.forEach((item, index) =>
    assertSame(snapshot(baseline[index]), snapshot(item), `other-${index}`),
  );
  await ctx.bind('zz-off', [agg.text.aggregateId]);
  await ctx.enable('zz-off', true);
  await ctx.publicGet(`/rules/proxy/${agg.text.slug}`);
  await ctx.disable('zz-off');
  await ctx.bind('zz-off', []);
  const afterDisable = await fetchRulePaths(ctx, {
    text: agg.text.slug,
    yaml: agg.yaml.slug,
    replace: agg.replace.slug,
    toc: agg.toc.slug,
  });
  afterDisable.forEach((item, index) =>
    assertSame(snapshot(baseline[index]), snapshot(item), `disabled-${index}`),
  );
  const missing = await ctx.publicGet('/rules/proxy/zz-missing-aggregate');
  assert.equal(missing.statusCode, 404);
  assert.equal(ctx.spawnCalls.length, 1, '仅启用期间 1 次请求启动子进程，其余请求不启动');
});

function probePaths(agg: Awaited<ReturnType<typeof seedFivePaths>>) {
  return [
    {
      path: `/rules/proxy/${agg.text.slug}`,
      contentType: 'text/plain',
      ruleType: 'proxy',
      format: 'proxy-list',
    },
    {
      path: `/rules/proxy/${agg.yaml.slug}`,
      contentType: 'text/yaml',
      ruleType: 'proxy',
      format: 'proxy-list',
    },
    {
      path: `/rules/proxy/${agg.text.slug}.sing-box.json`,
      contentType: 'application/json',
      ruleType: 'proxy',
      format: 'proxy-sing-box',
    },
    {
      path: `/rules/proxy/${agg.text.slug}.adguard.txt?strategy=domain`,
      contentType: 'text/plain',
      ruleType: 'proxy',
      format: 'proxy-adguard',
    },
    {
      path: `/rules/replacerule/${agg.replace.slug}`,
      contentType: 'application/json',
      ruleType: 'replacerule',
      format: 'replacerule-legado',
    },
    {
      path: `/rules/tocrule/${agg.toc.slug}`,
      contentType: 'application/json',
      ruleType: 'tocrule',
      format: 'tocrule-legado',
    },
  ];
}

test('映射探针：5 路径 4 键输入、枚举映射与无 canary 泄漏', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await seedFivePaths(ctx);
  const paths = probePaths(agg);
  const originals: string[] = [];
  for (const item of paths) originals.push((await ctx.publicGet(item.path)).body);
  const installed = await ctx.install({
    ...validPackage(probeSource(), { id: 'zz-probe' }),
    acknowledgeRisk: true,
  });
  assert.equal(installed.statusCode, 201, installed.payload);
  const ids = [agg.text, agg.yaml, agg.replace, agg.toc].map((item) => item.aggregateId);
  await ctx.bind('zz-probe', ids);
  await ctx.enable('zz-probe', true);
  const canaries = [
    agg.text.slug,
    agg.yaml.slug,
    agg.replace.slug,
    agg.toc.slug,
    'CANARY-HEADER',
    'CANARY-QUERY',
    'CANARY-COOKIE',
    'probe=CANARY-COOKIE',
  ];
  for (let index = 0; index < paths.length; index += 1) {
    const item = paths[index];
    const response = await ctx.publicGet(item.path, {
      headers: {
        'x-canary': 'CANARY-HEADER',
        cookie: 'probe=CANARY-COOKIE',
      },
    });
    assert.equal(response.statusCode, 200, `probe ${item.path}: ${response.body}`);
    const parsed = JSON.parse(response.body) as Record<string, unknown>;
    assert.deepEqual(parsed.keys, ['content', 'contentType', 'format', 'ruleType']);
    assert.equal(parsed.contentType, item.contentType);
    assert.equal(parsed.ruleType, item.ruleType);
    assert.equal(parsed.format, item.format);
    assert.equal(parsed.content, originals[index]);
    assert.equal(parsed.hasPrototype, true);
    for (const canary of canaries) assert.equal(response.body.includes(canary), false, canary);
  }
});

test('官方示例纯文本：追加两条规则、幂等、ETag/304/HEAD 与计数头移除', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy', format: 'text' });
  const base = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(base.statusCode, 200);
  const { id } = await installOfficial(ctx, [agg.aggregateId]);
  assert.equal(id, 'rules-append-example');
  const changed = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(changed.statusCode, 200);
  const expected = `${base.body}${OFFICIAL_RULES.join('\n')}\n`;
  assert.equal(changed.body, expected);
  assert.equal(changed.headers.etag, etagOf(expected));
  assert.notEqual(changed.headers.etag, base.headers.etag);
  assert.equal(changed.headers['x-subdeck-rules'], undefined);
  assert.equal(changed.headers['x-subdeck-skipped'], undefined);
  assert.equal(changed.headers['x-subdeck-converted'], undefined);
  assert.equal(changed.headers['x-subdeck-mode'], base.headers['x-subdeck-mode']);
  assert.equal(changed.headers['x-subdeck-rule-type'], base.headers['x-subdeck-rule-type']);
  assert.equal(changed.headers['x-subdeck-format'], undefined);
  assert.equal(changed.headers['content-length'], String(Buffer.byteLength(expected, 'utf8')));
  assert.equal(changed.headers['cache-control'], 'no-cache');
  const again = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(again.body, expected);
  const head = await ctx.publicGet(`/rules/proxy/${agg.slug}`, { method: 'HEAD' });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers.etag, changed.headers.etag);
  assert.equal(head.headers['content-length'], changed.headers['content-length']);
  const notModified = await ctx.publicGet(`/rules/proxy/${agg.slug}`, {
    headers: { 'if-none-match': changed.headers.etag },
  });
  assert.equal(notModified.statusCode, 304);
  assert.equal(notModified.headers.etag, changed.headers.etag);
  const oldEtag = await ctx.publicGet(`/rules/proxy/${agg.slug}`, {
    headers: { 'if-none-match': base.headers.etag },
  });
  assert.equal(oldEtag.statusCode, 200);
  assert.equal(oldEtag.body, expected);
});

async function updateCurrentPlugin(ctx: PluginContext) {
  const detailResponse = await ctx.request('GET', '/api/v1/plugins/rules-append-example');
  const current = parseJson(detailResponse).data as Record<string, unknown>;
  return ctx.request('PUT', '/api/v1/plugins/rules-append-example', {
    body: {
      manifest: {
        id: current.id,
        name: current.name,
        version: '2.0.0',
        apiVersion: 1,
        entry: 'index.mjs',
        description: current.description,
        hook: current.hook,
      },
      source: 'export default (i) => i.content + "?";',
      acknowledgeRisk: true,
    },
  });
}

test('官方示例其他格式透传、停用/解绑/卸载恢复原文与原 ETag、更新自动停用', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await seedFivePaths(ctx);
  const paths = [
    `/rules/proxy/${agg.yaml.slug}`,
    `/rules/proxy/${agg.text.slug}.sing-box.json`,
    `/rules/proxy/${agg.text.slug}.adguard.txt?strategy=domain`,
    `/rules/replacerule/${agg.replace.slug}`,
    `/rules/tocrule/${agg.toc.slug}`,
  ];
  const baseline: ReturnType<typeof snapshot>[] = [];
  for (const path of paths) baseline.push(snapshot(await ctx.publicGet(path)));
  const textBase = snapshot(await ctx.publicGet(`/rules/proxy/${agg.text.slug}`));
  const ids = [agg.text, agg.yaml, agg.replace, agg.toc].map((item) => item.aggregateId);
  await installOfficial(ctx, ids);
  for (let index = 0; index < paths.length; index += 1) {
    assertSame(
      baseline[index],
      snapshot(await ctx.publicGet(paths[index])),
      `passthrough-${index}`,
    );
  }
  const updated = await updateCurrentPlugin(ctx);
  assert.equal(updated.statusCode, 200, updated.payload);
  assertSame(
    textBase,
    snapshot(await ctx.publicGet(`/rules/proxy/${agg.text.slug}`)),
    'update-disables',
  );
  await ctx.enable('rules-append-example', true);
  const transformed = await ctx.publicGet(`/rules/proxy/${agg.text.slug}`);
  assert.equal(transformed.body, `${textBase.body}?`);
  await ctx.disable('rules-append-example');
  assertSame(textBase, snapshot(await ctx.publicGet(`/rules/proxy/${agg.text.slug}`)), 'disabled');
  await ctx.enable('rules-append-example', true);
  await ctx.request('DELETE', '/api/v1/plugins/rules-append-example');
  assertSame(
    textBase,
    snapshot(await ctx.publicGet(`/rules/proxy/${agg.text.slug}`)),
    'uninstalled',
  );
  assert.equal(
    (
      await ctx.publicGet(`/rules/proxy/${agg.text.slug}`, {
        headers: { 'if-none-match': textBase.headers.etag || '' },
      })
    ).statusCode,
    304,
  );
});

test('输出内容安全：HTML/CRLF/NUL 仅作正文，不注入响应头或改变 Content-Type/安全头', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy', format: 'text' });
  const base = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  const payload = '<script>alert(1)</script>\r\nX-Injected: 1\u0000</script>';
  const source = `export default () => ${JSON.stringify(payload)};`;
  const installed = await ctx.install(
    { ...validPackage(source, { id: 'zz-xss' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  await ctx.bind('zz-xss', [agg.aggregateId]);
  await ctx.enable('zz-xss', true);
  const res = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, payload);
  assert.equal(res.headers.etag, etagOf(payload));
  assert.equal(res.headers['content-length'], String(Buffer.byteLength(payload, 'utf8')));
  assert.equal(res.headers['content-type'], base.headers['content-type']);
  assert.equal(res.headers['x-content-type-options'], base.headers['x-content-type-options']);
  assert.equal(res.headers['cache-control'], base.headers['cache-control']);
  assert.equal(res.headers['content-disposition'], base.headers['content-disposition']);
  assert.equal(res.headers['x-injected'], undefined);
  for (const key of Object.keys(res.headers)) {
    assert.equal(key.toLowerCase().includes('plugin'), false, key);
  }
});

test('输出相同保留全部原头；管理端预览不执行；输入超限不 spawn 且 fail-open', async (t) => {
  const ctx = await createPluginContext(t);
  const content = `${OFFICIAL_RULES.join('\n')}\n`;
  const agg = await ctx.createAggregate({ ruleType: 'proxy', format: 'text', content });
  const base = snapshot(await ctx.publicGet(`/rules/proxy/${agg.slug}`));
  assert.ok(base.body.includes('DOMAIN-SUFFIX,ads.example.com,REJECT'));
  await installOfficial(ctx, [agg.aggregateId]);
  const same = snapshot(await ctx.publicGet(`/rules/proxy/${agg.slug}`));
  assertSame(base, same, 'same-output');
  const fs = await import('node:fs');
  const contentSource = fs.readFileSync('src/modules/b6a/public/content.ts', 'utf8');
  assert.equal(contentSource.includes('applyRulesTransform'), false);
  assert.equal(contentSource.includes('public-hook'), false);
  const spawnBefore = ctx.spawnCalls.length;
  const service = pluginsServiceOf(ctx);
  const huge = {
    content: 'x'.repeat(4 * 1024 * 1024 + 1),
    contentType: 'text/plain',
    ruleType: 'proxy',
    format: 'proxy-list',
  };
  const beforeCount = ctx.db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number };
  const result = await service.applyRulesTransform(agg.aggregateId, huge);
  assert.equal(result, null);
  assert.equal(ctx.spawnCalls.length, spawnBefore);
  const afterCount = ctx.db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number };
  assert.equal(afterCount.n, beforeCount.n);
  assert.equal((await ctx.publicGet(`/rules/proxy/${agg.slug}`)).statusCode, 200);
});

test('映射失败分支记录异常仍 fail-open 原文（B1）', async () => {
  const port = {
    applyRulesTransform: async () => 'SHOULD-NOT-BE-CALLED',
    recordMappingFailure: () => {
      throw new Error('mapping failure sink exploded');
    },
  };
  const aggregateBody = await transformAggregate(port, 42, 'unknown-rule-type', {
    body: 'ORIGINAL-RULES',
    contentType: 'text/plain',
  });
  assert.equal(aggregateBody, 'ORIGINAL-RULES');
  const formatBody = await transformFormat(port, 42, 'unknown-format', {
    body: 'ORIGINAL-FORMAT',
    contentType: 'application/json',
  });
  assert.equal(formatBody, 'ORIGINAL-FORMAT');
});

test('管理端预览/下载/版本路由不触发插件子进程（spawn=0）', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy', format: 'text' });
  const resource = ctx.db
    .prepare("SELECT id FROM resources WHERE kind = 'rules' ORDER BY id DESC LIMIT 1")
    .get() as { id: number };
  assert.ok(resource.id > 0);
  const profile = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'zz-profile-preview',
      slug: `zz-profile-preview-${Date.now()}`,
      kind: 'profile',
      accessToken: 'zz-profile-token-123456',
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: resource.id, interval: 86400 }],
        groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
        settings: {},
        final: 'PROXY',
      },
    },
  });
  assert.equal(profile.statusCode, 201, profile.payload);
  const profileId = (parseJson(profile).data as { aggregate: { id: number } }).aggregate.id;
  await installOfficial(ctx, [agg.aggregateId]);
  const spawnBefore = ctx.spawnCalls.length;
  const preview = await ctx.request('POST', '/api/v1/aggregates/preview', {
    body: {
      name: 'zz-preview-rules',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resource.id],
    },
  });
  assert.equal(preview.statusCode, 200, preview.payload);
  const previewData = parseJson(preview).data as { content: string };
  assert.ok(previewData.content.includes('DOMAIN,alpha.example,PROXY'));
  assert.equal(previewData.content.includes('ads.example.com'), false);
  const profilePreview = await ctx.request(
    'GET',
    `/api/v1/aggregates/${profileId}/profile/preview`,
  );
  assert.equal(profilePreview.statusCode, 200, profilePreview.payload);
  assert.equal((parseJson(profilePreview).data as { kind: string }).kind, 'profile');
  const profileDownload = await ctx.request(
    'GET',
    `/api/v1/aggregates/${profileId}/profile/download`,
  );
  assert.equal(profileDownload.statusCode, 200, profileDownload.payload);
  assert.equal(profileDownload.payload.includes('ads.example.com'), false);
  const detail = await ctx.request('GET', `/api/v1/aggregates/${agg.aggregateId}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  const versions = await ctx.request('GET', `/api/v1/aggregates/${agg.aggregateId}/versions`);
  assert.equal(versions.statusCode, 200, versions.payload);
  assert.equal(ctx.spawnCalls.length, spawnBefore, '管理端预览/下载/版本不得启动插件子进程');
});

test('映射函数边界：非法 contentType/枚举/组合返回 null（不执行）', () => {
  assert.equal(
    mapRulesAggregateInput({
      internalRuleType: 'proxy',
      contentType: 'text/plain; charset=utf-8',
      content: 'x',
    })?.contentType,
    'text/plain',
  );
  assert.equal(
    mapRulesAggregateInput({ internalRuleType: 'bad', contentType: 'text/plain', content: 'x' }),
    null,
  );
  assert.equal(
    mapRulesAggregateInput({ internalRuleType: 'proxy', contentType: 'text/html', content: 'x' }),
    null,
  );
  assert.equal(
    mapRulesAggregateInput({
      internalRuleType: 'replace',
      contentType: 'text/plain',
      content: 'x',
    }),
    null,
  );
  assert.equal(
    mapRulesAggregateInput({
      internalRuleType: 'toc',
      contentType: 'application/json',
      content: 'x',
    })?.ruleType,
    'tocrule',
  );
  assert.equal(
    mapProxyFormatInput({
      internalFormat: 'sing-box',
      contentType: 'application/json; charset=utf-8',
      content: 'x',
    })?.format,
    'proxy-sing-box',
  );
  assert.equal(
    mapProxyFormatInput({ internalFormat: 'adguard', contentType: 'text/plain', content: 'x' })
      ?.format,
    'proxy-adguard',
  );
  assert.equal(
    mapProxyFormatInput({
      internalFormat: 'adguard',
      contentType: 'application/json',
      content: 'x',
    }),
    null,
  );
  assert.equal(
    mapProxyFormatInput({ internalFormat: 'other', contentType: 'application/json', content: 'x' }),
    null,
  );
});
