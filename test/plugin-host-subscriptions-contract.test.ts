import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ERROR_CATEGORIES as TYPE_ERROR_CATEGORIES,
  HOST_API_TOKENS as TYPE_TOKENS,
} from '../src/modules/plugin-host/types.js';
import {
  ERROR_CATEGORIES as CONTRACT_ERROR_CATEGORIES,
  HOST_API_TOKENS as CONTRACT_TOKENS,
  PLUGIN_HOST_PERMISSIONS,
} from '../src/http/fastify/contracts/plugin-host-schema-core.js';
import {
  HOST_API_PERMISSION_COUNT,
  MIGRATION_FILES,
  routeSubset,
} from './helpers/structure-baseline.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listTs(rel));
    else if (entry.name.endsWith('.ts')) out.push(rel);
  }
  return out.sort();
}

test('AC-16 契约同步：11 token、maxItems=11、错误类别、OpenAPI/生成类型/API 参考一致', () => {
  const typeTokens = [...TYPE_TOKENS];
  const contractTokens = [...CONTRACT_TOKENS];
  assert.equal(typeTokens.length, HOST_API_PERMISSION_COUNT);
  assert.deepEqual(typeTokens.sort(), contractTokens.sort());
  assert.ok(typeTokens.includes('subscriptions.content.write'));
  assert.deepEqual([...TYPE_ERROR_CATEGORIES].sort(), [...CONTRACT_ERROR_CATEGORIES].sort());
  assert.ok(TYPE_ERROR_CATEGORIES.includes('already_exists'));
  assert.ok(TYPE_ERROR_CATEGORIES.includes('engine_unavailable'));
  const permissions = PLUGIN_HOST_PERMISSIONS as unknown as {
    properties: { hostApi: { maxItems: number; items: { enum: string[] } } };
  };
  assert.equal(permissions.properties.hostApi.maxItems, HOST_API_PERMISSION_COUNT);
  assert.deepEqual([...permissions.properties.hostApi.items.enum].sort(), [...TYPE_TOKENS].sort());
  const openapi = JSON.parse(read('contracts/openapi.json')) as {
    paths: Record<string, Record<string, unknown>>;
    components: { schemas: Record<string, Record<string, unknown>> };
  };
  const pluginPaths = Object.keys(openapi.paths).filter((item) =>
    item.startsWith('/api/v1/extensions/plugins'),
  );
  assert.equal(pluginPaths.length, routeSubset('pluginHost').paths);
  assert.equal(
    pluginPaths.flatMap((item) => Object.keys(openapi.paths[item])).length,
    routeSubset('pluginHost').operations,
  );
  const schemas = openapi.components.schemas;
  const permissionSchema = schemas.PluginHostPermissions as {
    properties: { hostApi: { maxItems: number; items: { enum: string[] } } };
  };
  assert.equal(permissionSchema.properties.hostApi.maxItems, HOST_API_PERMISSION_COUNT);
  assert.ok(permissionSchema.properties.hostApi.items.enum.includes('subscriptions.content.write'));
  const lastError = schemas.PluginHostLastError as {
    properties: { category: { enum: string[] } };
  };
  assert.ok(lastError.properties.category.enum.includes('already_exists'));
  assert.ok(lastError.properties.category.enum.includes('engine_unavailable'));
  const generated = read('web/src/lib/contracts/generated.ts');
  assert.ok(generated.includes("'subscriptions.content.write'"));
  assert.ok(generated.includes("'already_exists'"));
  assert.ok(generated.includes("'engine_unavailable'"));
  const apiRef = read('docs/api-reference.md');
  assert.ok(apiRef.includes('subscriptions.content.write'));
  assert.ok(apiRef.includes('already_exists'));
  assert.ok(apiRef.includes('engine_unavailable'));
});

test('AC-16 前端权限映射与后端文案一致，文档无旧语义', () => {
  const model = read('web/src/pages/plugins/plugin-ui-model.ts');
  for (const needle of [
    "'subscriptions.read': '读取代理订阅'",
    "'subscriptions.write': '写入代理订阅元数据'",
    "'subscriptions.content.write': '写入代理订阅内容与来源'",
    "label: '代理订阅读写（元数据）'",
    "shortLabel: '订阅元数据'",
    "shortLabel: '订阅内容'",
    "detail: '可修改公开订阅输出，请确认插件可信'",
    'warn: true',
    "already_exists: '订阅名称已存在'",
    "engine_unavailable: '订阅引擎不可用'",
  ]) {
    assert.ok(model.includes(needle), `plugin-ui-model.ts 缺少：${needle}`);
  }
  const backendPerms = read('src/modules/plugin-host/permissions.ts');
  for (const needle of [
    "'subscriptions.read': '读取代理订阅'",
    "'subscriptions.write': '写入代理订阅元数据'",
    "'subscriptions.content.write': '写入代理订阅内容与来源'",
    "'代理订阅读写（元数据）'",
    "detail: '可修改公开订阅输出，请确认插件可信'",
    '可修改公开订阅输出，请确认插件可信',
  ]) {
    assert.ok(backendPerms.includes(needle), `permissions.ts 缺少：${needle}`);
  }
  const docs = read('docs/plugin-host.md');
  for (const needle of [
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
  ]) {
    assert.ok(docs.includes(needle), `docs/plugin-host.md 缺少：${needle}`);
  }
  assert.equal(docs.includes('仅允许 10 个 token'), false);
  assert.equal(docs.includes('subscriptions 映射聚合'), false);
  assert.equal(docs.includes('accepted: true'), false);
  const usage = read('docs/usage.md');
  assert.ok(usage.includes('subscriptions.content.write'));
  assert.ok(read('docs/schema-3.0.md').includes('插件宿主订阅本地元数据'));
  const dialog = read('web/src/pages/plugins/plugin-upgrade-dialog.tsx');
  assert.ok(dialog.includes('HOST_API_LABELS'));
  assert.ok(dialog.includes('可修改公开订阅输出，请确认插件可信'));
  const previewFields = read('web/src/pages/plugins/plugin-add-preview-fields.tsx');
  assert.ok(previewFields.includes('HOST_API_LABELS'));
});

test('AC-17 分层/接线/迁移：plugin-host 不直接 import b3b，composition 注入真实订阅端口，无新增迁移', () => {
  const files = listTs('src/modules/plugin-host');
  assert.ok(files.includes('src/modules/plugin-host/host-subscriptions.ts'));
  for (const rel of files) {
    const text = read(rel);
    assert.doesNotMatch(text, /from\s+['"][^'"]*b3b[^'"]*['"]/, `${rel} 不得直接 import b3b`);
    assert.doesNotMatch(text, /from\s+['"]\.\.\/b3b/, `${rel} 不得直接 import ../b3b`);
  }
  const allowlist = JSON.parse(read('.quality/layer-allowlist.json')) as { entries: unknown[] };
  assert.equal(allowlist.entries.length, 0);
  const runtime = read('src/composition/runtime-services.ts');
  assert.ok(runtime.includes('subscriptions: b3b.subscriptions.host'));
  assert.equal(runtime.includes('pluginHostTriggerSync'), false);
  const hostApiMethods = read('src/modules/plugin-host/host-api-methods.ts');
  assert.equal(hostApiMethods.includes('subscriptions.'), false);
  const hostData = read('src/modules/plugin-host/host-data.ts');
  assert.equal(hostData.includes("kind = 'substore'"), false);
  assert.equal(hostData.includes('listSubscriptions'), false);
  const migrations = fs
    .readdirSync(path.join(ROOT, 'src/platform/migrations/sql'))
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .sort();
  // 末位迁移文件取结构基线（新增迁移时不再逐个改写死文件名）。
  assert.deepEqual(migrations, [...MIGRATION_FILES]);
  assert.equal(migrations.includes('011_plugin_host.sql'), true);
  for (const rel of [
    'src/modules/b3b/subscriptions/host-input.ts',
    'src/modules/b3b/subscriptions/host-model.ts',
    'src/modules/b3b/subscriptions/host-port.ts',
    'src/modules/plugin-host/host-subscriptions.ts',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `缺少 ${rel}`);
    assert.equal(rel.endsWith('.ts'), true);
  }
  const b3bDir = fs.readdirSync(path.join(ROOT, 'src/modules/b3b/subscriptions'));
  assert.equal(
    b3bDir.some((name) => /\.(js|jsx|mjs|cjs)$/.test(name)),
    false,
  );
  const hostDir = fs.readdirSync(path.join(ROOT, 'src/modules/plugin-host'));
  assert.equal(
    hostDir.some((name) => /\.(js|jsx|mjs|cjs)$/.test(name)),
    false,
  );
});
