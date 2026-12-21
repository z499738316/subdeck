import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const DOC_KEYWORDS = [
  'host.v1',
  'config.get',
  'storage.kv',
  'http.request',
  'plugins-data',
  'plugin-snapshots',
  '/plugin-ui/',
  '/plugin-api/',
  'Authorization: Bearer',
  'sandbox allow-scripts allow-forms allow-modals allow-downloads',
  'secret.key',
  '7 天',
  '20 MiB',
  '256 MiB',
  '不做',
  '示例',
  '11 个 token',
  'subscriptions.content.write',
  'already_exists',
  'engine_unavailable',
  '写入代理订阅内容与来源',
  '可修改公开订阅输出，请确认插件可信',
  '12 MiB',
  '30 秒',
  'substore/',
  'triggerSync',
  'publicHttp',
  '/plugin-http/',
  'handleHttp',
  'host.http.stream',
  'plugin_host.http_request',
  'plugin_host.http_stream',
  'plugin_http_error',
  'Access-Control-Allow-Origin: *',
  '19 个',
  '方案 B',
  'OAuth',
  'proxy_buffering off',
  'proxy_read_timeout 1800s',
  'client_max_body_size 34m',
  'CONNECT',
  'http-stream-body-cancel',
  '300/305/306',
  'updating',
];
const USAGE_KEYWORDS = [
  '/plugin-http/',
  'proxy_buffering off',
  'proxy_request_buffering off',
  'proxy_read_timeout 1800s',
  'proxy_send_timeout 1800s',
  'proxy_cache off',
  'gzip off;',
  'client_max_body_size 34m',
  '方案 B',
  'OAuth',
  'plugin_host.http_request',
];

test('L2 文档：README 索引与契约/安全/架构/用法/schema 覆盖，含最小示例与边界', () => {
  const docs = read('docs/plugin-host.md');
  for (const keyword of DOC_KEYWORDS) {
    assert.ok(docs.includes(keyword), `docs/plugin-host.md 缺少 ${keyword}`);
  }
  assert.equal(docs.includes('仅允许 10 个 token'), false);
  assert.equal(docs.includes('subscriptions 映射聚合'), false);
  assert.equal(docs.includes('accepted: true'), false);
  const usageDoc = read('docs/usage.md');
  assert.ok(usageDoc.includes('subscriptions.content.write'));
  for (const keyword of USAGE_KEYWORDS) {
    assert.ok(usageDoc.includes(keyword), `docs/usage.md 缺少 ${keyword}`);
  }
  assert.ok(read('docs/architecture.md').includes('/plugin-http/<id>/*'));
  assert.ok(read('docs/en/security.md').includes('20 `plugin_host.*`'));
  assert.ok(read('SECURITY.md').includes('/plugin-http/<id>/*'));
  const schemaDoc = read('docs/schema-3.0.md');
  assert.ok(schemaDoc.includes('插件宿主订阅本地元数据'));
  assert.match(read('docs/README.md'), /plugin-host\.md/);
  const usage = read('docs/usage.md');
  assert.ok(usage.includes('/plugins') || usage.includes('插件管理'));
  const schema = read('docs/schema-3.0.md');
  for (const table of ['host_plugins', 'host_plugin_versions', 'host_plugin_configs']) {
    assert.ok(schema.includes(table), `schema 文档缺少 ${table}`);
  }
  assert.ok(schema.includes('011'));
  const security = read('SECURITY.md');
  assert.ok(/插件|plugin/i.test(security) && security.includes('plugin-host.md'));
  const enSecurity = read('docs/en/security.md');
  assert.ok(enSecurity.includes('plugin-host.md'));
});

test('L2 契约与生成类型：17 路径/20 操作、生成类型与 API 参考一致，无市场入口', () => {
  const openapi = JSON.parse(read('contracts/openapi.json')) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const pluginPaths = Object.keys(openapi.paths).filter((p) =>
    p.startsWith('/api/v1/extensions/plugins'),
  );
  assert.equal(pluginPaths.length, 17);
  const ops = pluginPaths.flatMap((p) => Object.keys(openapi.paths[p]));
  assert.equal(ops.length, 20);
  const forbidden = new Set(['market', 'marketplace', 'store', 'rating', 'rank', 'recommend']);
  assert.equal(
    Object.keys(openapi.paths).some((p) =>
      p.split('/').some((segment) => forbidden.has(segment.toLowerCase())),
    ),
    false,
  );
  const generated = read('web/src/lib/contracts/generated.ts');
  for (const name of [
    'PluginHostSummary',
    'PluginHostDetail',
    'PluginHostPreviewResponse',
    'PluginHostListResponse',
    'PluginHostConfigResponse',
    'PluginHostTokenResponse',
  ]) {
    assert.ok(generated.includes(name), `生成类型缺少 ${name}`);
  }
  const generatedText = read('web/src/lib/contracts/generated.ts');
  assert.ok(generatedText.includes("'subscriptions.content.write'"));
  assert.ok(generatedText.includes('publicHttp: boolean'));
  assert.ok(generatedText.includes('publicHttpAdded: boolean'));
  assert.ok(generatedText.includes("'already_exists'"));
  assert.ok(generatedText.includes("'engine_unavailable'"));
  const apiRef = read('docs/api-reference.md');
  assert.ok(apiRef.includes('subscriptions.content.write'));
  assert.ok(apiRef.includes('publicHttp'));
  for (const op of [
    'pluginHostList',
    'pluginHostInstall',
    'pluginHostPreview',
    'pluginHostUpgrade',
    'pluginHostRollback',
    'pluginHostDisplayNameUpdate',
    'pluginHostUiToken',
  ]) {
    assert.ok(apiRef.includes(op), `API 参考缺少 ${op}`);
  }
  const nav = read('web/src/app/navigation.ts');
  assert.equal(/marketplace|\bmarket\b|插件市场|插件商店/i.test(nav), false);
  assert.ok(nav.includes('/plugins'));
});

test('AC-14/AC-15 边界：无插件 OAuth 路由、AI 网关未接插件上游、契约含 publicHttp', () => {
  const routesText = [...fs.readdirSync(path.join(ROOT, 'src', 'http', 'fastify', 'routes'))]
    .filter((name) => name.endsWith('.ts'))
    .map((name) => read(`src/http/fastify/routes/${name}`))
    .join('\n');
  assert.equal(/['"`]\/(?:oauth|callback|device)/i.test(routesText), false);
  const gatewayPlugin = read('src/modules/b5a/gateway/plugin.ts');
  assert.equal(gatewayPlugin.includes('plugin:'), false);
  const openapi = JSON.parse(read('contracts/openapi.json')) as {
    components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
  };
  const perms = openapi.components.schemas.PluginHostPermissions as {
    properties: Record<string, unknown>;
    required: string[];
  };
  assert.ok(perms.properties.publicHttp);
  assert.ok(perms.required.includes('publicHttp'));
  assert.ok(read('web/src/pages/plugins/plugin-ui-model.ts').includes('公共路由'));
  assert.ok(
    read('web/src/pages/plugins/plugin-upgrade-dialog.tsx').includes('PUBLIC_HTTP_RISK_TEXT'),
  );
});

test('仓库不预装 L2 插件且无新增 JS 业务文件（插件示例仅文档内联/测试动态生成）', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'plugins')), false);
  const walk = (dir: string, hits: string[] = []): string[] => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', 'public'].includes(entry.name) || entry.name.startsWith('.')) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, hits);
      else if (entry.name === 'plugin.json') hits.push(full);
    }
    return hits;
  };
  assert.deepEqual(walk(ROOT), []);
  const pluginHostFiles = fs.readdirSync(path.join(ROOT, 'src', 'modules', 'plugin-host'));
  assert.equal(
    pluginHostFiles.some((name) => /\.(js|jsx|mjs|cjs)$/.test(name)),
    false,
  );
  const pageFiles = fs.readdirSync(path.join(ROOT, 'web', 'src', 'pages', 'plugins'));
  assert.equal(
    pageFiles.some((name) => /\.(js|jsx|mjs|cjs)$/.test(name)),
    false,
  );
});
