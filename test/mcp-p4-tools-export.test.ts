import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { generateSecretKey } from '../src/platform/crypto.js';

type Instance = Awaited<ReturnType<typeof startSyntheticInstance>>;
type HttpResult = Awaited<ReturnType<Instance['request']>>;
type RequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
};
type InstanceWithRequest = Omit<Instance, 'request'> & {
  request: (pathname: string, options?: RequestOptions) => Promise<HttpResult>;
};
type ToolInfo = {
  name: string;
  category: string;
  enabled: boolean;
  mcpExposed: boolean;
  riskKind: string;
  dependencyAvailable: boolean;
  permission?: string;
};
type CategoryInfo = {
  id: string;
  exposedCount: number;
  triState: string;
  available: boolean;
  toolCount: number;
};
type ToolConfig = {
  version: number;
  toolsVersion: number;
  totalToolCount: number;
  exposedToolCount: number;
  readonlyToolCount: number;
  availableToolCount: number;
  effectiveCount: number;
  server: { id: number; builtin: boolean };
  tools: ToolInfo[];
  categories: CategoryInfo[];
};
type ProfileInfo = {
  key: string;
  name: string;
  description: string;
  available: boolean;
  readonly: boolean;
  scopes: string[];
  toolCount: number;
};
type ToolsMutation = {
  changed: number;
  categories: string[];
  tools: string[];
  version: number;
  affectedTokens: number;
  effectiveCount: number;
  listChangedSent: boolean;
  config: ToolConfig;
};
type ResetResult = { version: number; config: ToolConfig };
type BuiltinUpdate = { server: { enabled: boolean; status: string } };
type BuiltinToken = { plaintext: string; item: { id: number } };
type ResourceInfo = { id: number; name?: string; transport?: string; url?: string };
type AuditDetail = {
  version?: number;
  tools?: string[];
  changed?: number;
  affectedTokens?: number;
  enabled?: boolean;
  target?: string;
  id?: number | string;
  plaintext?: boolean;
  format?: string;
  servers?: number;
  baseUrlSource?: string;
};
type AuditItem = {
  action: string;
  targetType?: string;
  targetId?: number | null;
  targetName?: string;
  detail?: AuditDetail;
};

/*
 * P4 MCP 工具/Profile/导出/内置锁定运行契约测试（合成实例）。
 *
 * 只验证 HTTP 编排层：工具注册表口径、两级工具开关、内置 id=0 锁定、
 * 导出格式/确认/占位与审计脱敏。全部数据在临时 DATA_DIR，子进程注入
 * fetch 桩，不触网、不调用真实上游。
 */

const TOOL_TOTAL = 25;
const TOOL_EXPOSED = 21;
const TOOL_READONLY = 12;
const TOOL_AVAILABLE = 21;
const CATEGORY_ORDER = ['resource', 'content', 'check', 'subscription', 'ai', 'system', 'admin'];
const PROFILE_KEYS = ['readonly', 'builder', 'full', 'admin'];
const PROFILE_TOOL_COUNTS: Record<string, number> = {
  readonly: 12,
  builder: 21,
  full: 21,
  admin: 21,
};

const instanceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-tools-export-'));
// 3.0 空库不生成 secret.key；MCP 端点配置加密需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(instanceDir, 'secret.key'));
let instance: InstanceWithRequest = (await startSyntheticInstance({
  dataDir: instanceDir,
  cleanup: false,
})) as InstanceWithRequest;
await instance.login();

/** 导出路由限流 10 次/分钟/IP；每个用例换新进程以隔离限流桶，数据目录保持不变。 */
async function renewInstance() {
  if (instance) await instance.dispose();
  instance = (await startSyntheticInstance({
    dataDir: instanceDir,
    cleanup: false,
  })) as InstanceWithRequest;
  await instance.login();
}

test.after(async () => {
  await instance.dispose();
  fs.rmSync(instanceDir, { recursive: true, force: true });
});

/* ------------------------------ 公共辅助 ------------------------------ */

function api(pathname: string, options: RequestOptions = {}) {
  return instance.request(pathname, options);
}

async function expectJson(
  pathname: string,
  status: number,
  label?: string,
  options: RequestOptions = {},
) {
  const result = await api(pathname, options);
  const detail = result.body?.error?.message ? `：${result.body.error.message}` : '';
  assert.equal(result.status, status, `${label} HTTP ${result.status}${detail}`);
  assert.ok(result.body, `${label}：响应不是 JSON`);
  return result;
}

async function createResource(body: { name: string; [key: string]: unknown }) {
  const result = await expectJson('/api/v1/mcp/servers', 201, `创建资源 ${body.name}`, {
    method: 'POST',
    body,
  });
  return result.body.data.server as ResourceInfo;
}

async function createBuiltinToken(body: { name: string; profile: string }) {
  const result = await expectJson('/api/v1/mcp/servers/0/tokens', 201, `创建 Token ${body.name}`, {
    method: 'POST',
    body,
  });
  return result.body.data as BuiltinToken;
}

function rpcPing(token: string) {
  return api('/mcp', {
    method: 'POST',
    auth: false,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    rawBody: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
}

async function getTools(label = '读取工具'): Promise<ToolConfig> {
  return (await expectJson('/api/v1/mcp/tools', 200, label)).body.data as ToolConfig;
}

async function putTools(body: unknown, label: string): Promise<ToolsMutation> {
  return (await expectJson('/api/v1/mcp/tools', 200, label, { method: 'PUT', body })).body
    .data as ToolsMutation;
}

async function putBuiltin(body: { enabled: boolean }, label: string): Promise<BuiltinUpdate> {
  return (await expectJson('/api/v1/mcp/servers/0', 200, label, { method: 'PUT', body })).body
    .data as BuiltinUpdate;
}

async function resetTools(label = '恢复默认'): Promise<ResetResult> {
  return (await expectJson('/api/v1/mcp/tools/actions/reset', 200, label, { method: 'POST' })).body
    .data as ResetResult;
}

function auditRows(): Array<{ action: string; detail: string }> {
  return instance.query.all(
    'SELECT id, action, target_id, target_name, detail FROM audit_logs ORDER BY id ASC',
  ) as Array<{ action: string; detail: string }>;
}

async function auditTotal(label: string) {
  return (await expectJson('/api/v1/logs/audit?q=mcp.&pageSize=100', 200, label)).body.pagination
    .total;
}

/* ---------------------- 工具注册表与 Profile 口径 ---------------------- */

test('工具注册表口径：25/21/12/21 与 7 分类', async () => {
  await renewInstance();
  const config = await getTools();
  assert.equal(config.totalToolCount, TOOL_TOTAL);
  assert.equal(config.exposedToolCount, TOOL_EXPOSED);
  assert.equal(config.readonlyToolCount, TOOL_READONLY);
  assert.equal(config.availableToolCount, TOOL_AVAILABLE);
  assert.equal(config.effectiveCount, TOOL_AVAILABLE);
  assert.equal(config.version, config.toolsVersion);
  assert.equal(typeof config.version, 'number');
  assert.equal(config.server.id, 0);
  assert.equal(config.server.builtin, true);

  assert.equal(config.tools.length, TOOL_TOTAL);
  assert.equal(config.tools.filter((tool) => tool.mcpExposed).length, TOOL_EXPOSED);
  assert.equal(
    config.tools.filter((tool) => tool.mcpExposed && tool.riskKind === 'read').length,
    TOOL_READONLY,
  );
  assert.ok(config.tools.every((tool) => tool.mcpExposed === (tool.riskKind !== 'write')));
  assert.ok(config.tools.every((tool) => !tool.enabled || tool.mcpExposed));

  assert.deepEqual(
    config.categories.map((item) => item.id),
    CATEGORY_ORDER,
  );
  assert.deepEqual(Object.fromEntries(config.categories.map((i) => [i.id, i.exposedCount])), {
    resource: 6,
    content: 5,
    check: 4,
    subscription: 1,
    ai: 3,
    system: 2,
    admin: 0,
  });
  assert.equal(
    config.tools.some((tool) => tool.name === 'web_search'),
    false,
    'web_search 已下线',
  );
  const admin = config.categories.find((item) => item.id === 'admin');
  assert.ok(admin, '必须包含 admin 分类');
  assert.equal(admin.triState, 'off');
  assert.equal(admin.available, false);
  assert.equal(admin.toolCount, 4);
});

test('Profile 口径：4 个 Profile 与 preview 工具集一致', async () => {
  await renewInstance();
  const config = await getTools();
  const profiles = await expectJson('/api/v1/mcp/profiles', 200, '读取 Profile');
  assert.deepEqual(
    profiles.body.data.map((item: ProfileInfo) => item.key),
    PROFILE_KEYS,
  );
  for (const profile of profiles.body.data as ProfileInfo[]) {
    assert.equal(profile.available, true, profile.key);
    assert.equal(profile.readonly, true, profile.key);
    assert.deepEqual(profile.scopes, ['read'], profile.key);
    assert.equal(profile.toolCount, PROFILE_TOOL_COUNTS[profile.key], profile.key);
  }
  const builder = (profiles.body.data as ProfileInfo[]).find((item) => item.key === 'builder');
  assert.equal(builder?.description, '读取数据，并允许抓取网页、探测与实测。');

  const enabled = config.tools.filter((tool) => tool.enabled && tool.dependencyAvailable);
  for (const key of PROFILE_KEYS) {
    const preview = await expectJson(`/api/v1/mcp/preview?profile=${key}`, 200, `preview ${key}`);
    assert.equal(preview.body.data.profile, key);
    assert.equal(preview.body.data.scope, 'read');
    assert.equal(preview.body.data.count, preview.body.data.toolCount);
    assert.equal(preview.body.data.tools.length, preview.body.data.count);
    const expected = enabled
      .filter((tool) => key !== 'readonly' || tool.riskKind === 'read')
      .map((tool) => tool.name);
    assert.deepEqual(
      preview.body.data.tools.map((tool: ToolInfo) => tool.name),
      expected,
      `preview ${key} 工具集`,
    );
    assert.ok(preview.body.data.tools.every((tool: ToolInfo) => tool.permission === 'read'));
    assert.equal(
      preview.body.data.tools.some((tool: ToolInfo) => tool.name === 'web_search'),
      false,
      `preview ${key} 不含 web_search`,
    );
    assert.match(preview.body.data.notice, /实际可见工具/);
  }
  assert.equal((await expectJson('/api/v1/mcp/preview?profile=readonly', 200)).body.data.count, 12);
  assert.equal((await expectJson('/api/v1/mcp/preview?profile=full', 200)).body.data.count, 21);

  const defaulted = await expectJson('/api/v1/mcp/preview', 200, 'preview 默认');
  assert.equal(defaulted.body.data.profile, 'readonly');
  assert.equal(defaulted.body.data.count, 12);
  const unknown = await expectJson('/api/v1/mcp/preview?profile=unknown', 400, 'preview 未知');
  assert.equal(unknown.body.error.message, '未知 Profile');
});

/* --------------------------- 两级工具开关 --------------------------- */

test('分类开关：关闭立即生效、版本递增、分类压制单工具重开', async () => {
  await renewInstance();
  const config = await getTools();
  const baseVersion = config.version;
  assert.equal(config.effectiveCount, TOOL_AVAILABLE);
  await createBuiltinToken({ name: '开关-完整', profile: 'full' });

  const off = await putTools({ categories: { resource: false } }, '关闭 resource 分类');
  assert.equal(off.changed, 1);
  assert.deepEqual(off.categories, ['resource']);
  assert.deepEqual(off.tools, []);
  assert.equal(off.version, baseVersion + 1);
  assert.equal(off.affectedTokens, 1);
  assert.equal(off.effectiveCount, 15);
  assert.equal(off.listChangedSent, false);

  const after = await getTools('关闭后读取');
  assert.equal(after.version, baseVersion + 1);
  assert.equal(after.effectiveCount, 15);
  assert.equal(after.categories.find((item) => item.id === 'resource')?.triState, 'off');
  assert.ok(after.tools.filter((tool) => tool.category === 'resource').every((t) => !t.enabled));

  const single = await expectJson('/api/v1/mcp/servers/0/tools', 200, '单工具重开', {
    method: 'PUT',
    body: { tools: { list_resources: true } },
  });
  assert.equal(single.body.data.version, baseVersion + 2);
  assert.equal(single.body.data.affectedTokens, 1);
  assert.equal(single.body.data.config.effectiveCount, 15);
  assert.equal(
    single.body.data.config.tools.find((tool: ToolInfo) => tool.name === 'list_resources').enabled,
    false,
  );

  const preview = await expectJson('/api/v1/mcp/preview?profile=full', 200, '分类关闭预览');
  assert.equal(preview.body.data.count, 15);
  assert.equal(
    preview.body.data.tools.some((tool: ToolInfo) => tool.category === 'resource'),
    false,
  );
});

test('单工具开关与 affectedTokens：按 Token Profile 计算，非法参数拒绝', async () => {
  await renewInstance();
  const reset = await resetTools('重置基线');
  assert.equal(reset.config.effectiveCount, TOOL_AVAILABLE);
  const baseVersion = reset.version;
  assert.equal(baseVersion, (await getTools()).version);

  await createBuiltinToken({ name: '开关-只读', profile: 'readonly' });
  const networkOff = await putTools({ tools: { fetch_url: false } }, '关闭 fetch_url');
  assert.equal(networkOff.changed, 1);
  assert.deepEqual(networkOff.tools, ['fetch_url']);
  assert.equal(networkOff.version, baseVersion + 1);
  assert.equal(networkOff.affectedTokens, 1);
  assert.equal(networkOff.effectiveCount, 20);
  const afterNetwork = await getTools('单工具关闭后读取');
  assert.equal(afterNetwork.tools.find((tool) => tool.name === 'fetch_url')?.enabled, false);
  assert.equal(afterNetwork.version, baseVersion + 1);

  const readonlyOff = await putTools({ tools: { list_resources: false } }, '关闭 list_resources');
  assert.equal(readonlyOff.version, baseVersion + 2);
  assert.equal(readonlyOff.affectedTokens, 2);
  assert.equal(readonlyOff.effectiveCount, 19);

  for (const [body, code, label] of [
    [{ tools: { not_a_tool: false } }, 'unknown_tool', '未知工具'],
    [{ categories: { nope: true } }, 'unknown_category', '未知分类'],
    [{}, 'invalid_params', '缺少参数'],
    [{ prefs: { propose_create_resource: false } }, 'unknown_tool', '写工具'],
  ] as const) {
    const rejected = await expectJson('/api/v1/mcp/tools', 400, label, { method: 'PUT', body });
    assert.equal(rejected.body.error.code, code, label);
  }

  const finalReset = await resetTools('再次恢复默认');
  assert.equal(finalReset.version, baseVersion + 3);
  assert.equal(finalReset.config.version, baseVersion + 3);
  assert.equal(finalReset.config.effectiveCount, TOOL_AVAILABLE);
  assert.equal(
    finalReset.config.tools.find((tool) => tool.name === 'list_resources')?.enabled,
    true,
  );
});

/* ------------------------- 内置 id=0 锁定 ------------------------- */

test('内置锁定：删除/改字段一律 400 builtin_locked', async () => {
  await renewInstance();
  const got = await expectJson('/api/v1/mcp/servers/0', 200, '读取内置服务');
  assert.equal(got.body.data.server.id, 0);
  assert.equal(got.body.data.server.builtin, true);
  assert.equal(got.body.data.server.locked, true);
  assert.equal(got.body.data.server.slug, 'subdeck');

  const deleted = await expectJson('/api/v1/mcp/servers/0', 400, '删除内置服务', {
    method: 'DELETE',
  });
  assert.equal(deleted.body.error.code, 'builtin_locked');

  for (const [body, label] of [
    [{}, '空 body'],
    [{ name: '改名' }, 'name'],
    [{ enabled: true, name: '改名' }, '多余字段'],
    [{ url: 'https://evil.example/mcp' }, 'url'],
  ] as const) {
    const rejected = await expectJson('/api/v1/mcp/servers/0', 400, `PUT ${label}`, {
      method: 'PUT',
      body,
    });
    assert.equal(rejected.body.error.code, 'builtin_locked', label);
  }
});

test('内置启停：/mcp 返回 403 server_disabled，再启用恢复；工具开关可写', async () => {
  await renewInstance();
  const token = await createBuiltinToken({ name: '内置启停', profile: 'readonly' });
  const active = await rpcPing(token.plaintext);
  assert.equal(active.status, 200, active.text);
  assert.deepEqual(active.body.result, {});

  const disabled = await putBuiltin({ enabled: false }, '停用内置服务');
  assert.equal(disabled.server.enabled, false);
  assert.equal(disabled.server.status, 'disabled');
  const listed = await expectJson('/api/v1/mcp/servers', 200, '停用后列表');
  assert.equal(listed.body.meta.builtinCount, 1);
  assert.equal(listed.body.meta.builtin.id, 0);
  assert.equal(listed.body.meta.builtin.enabled, false);
  assert.equal(listed.body.meta.builtin.status, 'disabled');

  const blocked = await rpcPing(token.plaintext);
  assert.equal(blocked.status, 403, blocked.text);
  assert.equal(blocked.body.error.data.error_code, 'server_disabled');

  const enabled = await putBuiltin({ enabled: true }, '启用内置服务');
  assert.equal(enabled.server.enabled, true);
  assert.equal(enabled.server.status, 'enabled');
  const resumed = await rpcPing(token.plaintext);
  assert.equal(resumed.status, 200, resumed.text);
  assert.deepEqual(resumed.body.result, {});

  const toolsPut = await expectJson('/api/v1/mcp/servers/0/tools', 200, '内置工具开关', {
    method: 'PUT',
    body: { tools: { list_resources: false } },
  });
  assert.equal(toolsPut.body.data.changed, 1);
  assert.equal(
    toolsPut.body.data.config.tools.find((tool: ToolInfo) => tool.name === 'list_resources')
      .enabled,
    false,
  );
  await resetTools('内置开关复位');
});

/* ----------------------------- 导出 ----------------------------- */

test('导出格式与 target：claude/ccswitch、builtinOnly 等价、400/404', async () => {
  await renewInstance();
  const def = await expectJson('/api/v1/mcp/export', 200, '默认导出');
  assert.equal(def.body.data.target, 'all');
  assert.equal(def.body.data.id, null);
  assert.equal(def.body.data.format, 'claude');
  assert.equal(def.body.data.plaintext, false);
  assert.equal(def.headers['cache-control'], 'no-store');
  assert.equal(def.body.data.urlSource, 'request');
  assert.deepEqual(Object.keys(def.body.data.config.mcpServers), ['subdeck']);
  const gateway = def.body.data.config.mcpServers.subdeck;
  assert.equal(gateway.type, 'http');
  assert.equal(gateway.url, `${instance.baseUrl}/mcp/s/subdeck`);
  assert.equal(gateway.headers.Authorization, 'Bearer ${SUBDECK_MCP_TOKEN}');
  assert.deepEqual(
    def.body.data.variables.map((item: { name: string }) => item.name),
    ['SUBDECK_MCP_TOKEN'],
  );
  assert.equal(def.body.data.serverCount, 1);
  assert.match(def.body.data.notice, /Token 永不导出明文/);

  const ccswitch = await expectJson('/api/v1/mcp/export?format=ccswitch', 200, 'ccswitch 导出');
  assert.equal(ccswitch.body.data.format, 'ccswitch');
  assert.deepEqual(ccswitch.body.data.config, def.body.data.config);
  const upper = await expectJson('/api/v1/mcp/export?format=CCSWITCH', 200, '大写格式');
  assert.equal(upper.body.data.format, 'ccswitch');

  const badFormat = await expectJson('/api/v1/mcp/export?format=bogus', 400, '非法格式');
  assert.equal(badFormat.body.error.code, 'invalid_format');
  assert.equal(badFormat.body.error.fieldErrors[0].path, 'query.format');
  const badTarget = await expectJson('/api/v1/mcp/export?target=bogus', 400, '非法 target');
  assert.equal(badTarget.body.error.code, 'invalid_target');
  assert.equal(badTarget.body.error.fieldErrors[0].path, 'query.target');
  const missingResource = await expectJson(
    '/api/v1/mcp/export?target=resource&id=9999',
    404,
    '资源不存在',
  );
  assert.equal(missingResource.body.error.code, 'not_found');
  const missingAggregation = await expectJson(
    '/api/v1/mcp/export?target=aggregation&id=9999',
    404,
    '聚合不存在',
  );
  assert.equal(missingAggregation.body.error.code, 'not_found');

  const explicit = await expectJson('/api/v1/mcp/export?target=resource&id=0', 200, '显式内置');
  assert.equal(explicit.body.data.target, 'resource');
  assert.equal(explicit.body.data.id, 0);
  const removedParam = await expectJson(
    '/api/v1/mcp/export?builtinOnly=true',
    422,
    'builtinOnly 已删除',
  );
  assert.equal(removedParam.body.error.code, 'unknown_query_parameter');
});

const EXPORT_ENV_SECRET = 'env-secret-value-7f3a9c';
const EXPORT_HEADER_SECRET = 'Bearer header-secret-value-7f3a9c';

test('导出资源与同名覆盖：占位符不泄露 env/header 值', async () => {
  await renewInstance();
  const first = await createResource({
    name: 'Export Secrets',
    transport: 'http',
    url: 'https://example.com/mcp',
    env: [{ key: 'API_KEY', value: EXPORT_ENV_SECRET }],
    headers: [{ key: 'Authorization', value: EXPORT_HEADER_SECRET }],
  });
  const second = await createResource({
    name: 'Export Secrets',
    transport: 'http',
    url: 'https://example.org/mcp',
  });
  assert.ok(second.id > first.id);

  const all = await expectJson('/api/v1/mcp/export', 200, '含资源默认导出');
  assert.equal(all.body.data.serverCount, 2);
  assert.deepEqual(Object.keys(all.body.data.config.mcpServers).sort(), [
    'Export Secrets',
    'subdeck',
  ]);
  assert.equal(all.body.data.config.mcpServers['Export Secrets'].url, 'https://example.org/mcp');

  const single = await expectJson(
    `/api/v1/mcp/export?target=resource&id=${first.id}`,
    200,
    '单资源导出',
  );
  assert.equal(single.body.data.target, 'resource');
  assert.equal(single.body.data.id, first.id);
  assert.equal(single.body.data.serverCount, 1);
  const entry = single.body.data.config.mcpServers['Export Secrets'];
  assert.equal(entry.url, 'https://example.com/mcp');
  assert.equal(entry.env.API_KEY, '${SUB_DECK_MCP_EXPORT_SECRETS_API_KEY}');
  assert.equal(entry.headers.Authorization, '${SUB_DECK_MCP_EXPORT_SECRETS_AUTHORIZATION}');
  assert.deepEqual(single.body.data.variables.map((item: { name: string }) => item.name).sort(), [
    'SUB_DECK_MCP_EXPORT_SECRETS_API_KEY',
    'SUB_DECK_MCP_EXPORT_SECRETS_AUTHORIZATION',
  ]);
  assert.equal(single.text.includes(EXPORT_ENV_SECRET), false);
  assert.equal(single.text.includes(EXPORT_HEADER_SECRET), false);
});

test('明文导出：confirm 门禁、no-cache 头、Token 永不导出', async () => {
  await renewInstance();
  const envSecret = 'plain-env-secret-2d6c';
  const headerSecret = 'Bearer plain-header-secret-2d6c';
  const resource = await createResource({
    name: 'Plain Secrets',
    transport: 'http',
    url: 'https://mcp.example.com/mcp',
    env: [{ key: 'API_KEY', value: envSecret }],
    headers: [{ key: 'X-Api-Key', value: headerSecret }],
  });

  const noConfirm = await expectJson(
    `/api/v1/mcp/export?target=resource&id=${resource.id}&plaintext=true`,
    400,
    '明文未确认',
  );
  assert.equal(noConfirm.body.error.code, 'confirmation_required');
  assert.equal(noConfirm.body.error.fieldErrors[0].path, 'query.confirm');

  const plain = await expectJson(
    `/api/v1/mcp/export?target=resource&id=${resource.id}&plaintext=true&confirm=true`,
    200,
    '明文导出',
  );
  assert.equal(plain.body.data.plaintext, true);
  assert.equal(plain.headers.pragma, 'no-cache');
  assert.equal(plain.headers.expires, '0');
  assert.equal(plain.headers['cache-control'], 'no-store');
  const entry = plain.body.data.config.mcpServers['Plain Secrets'];
  assert.equal(entry.env.API_KEY, envSecret);
  assert.equal(entry.headers['X-Api-Key'], headerSecret);

  const token = await createBuiltinToken({ name: '导出 Token 不外泄', profile: 'full' });
  const builtinPlain = await expectJson(
    '/api/v1/mcp/export?target=resource&id=0&plaintext=true&confirm=true',
    200,
    '内置明文导出',
  );
  assert.equal(builtinPlain.headers.pragma, 'no-cache');
  assert.equal(builtinPlain.headers.expires, '0');
  assert.equal(builtinPlain.text.includes(token.plaintext), false);
  assert.equal(builtinPlain.text.includes('sk-'), false);
  assert.match(builtinPlain.body.data.notice, /Token 永不导出明文/);
  assert.equal(
    builtinPlain.body.data.config.mcpServers.subdeck.headers.Authorization,
    'Bearer ${SUBDECK_MCP_TOKEN}',
  );

  const allPlain = await expectJson(
    '/api/v1/mcp/export?plaintext=true&confirm=true',
    200,
    '全量明文导出',
  );
  assert.equal(allPlain.text.includes(token.plaintext), false);
});

/* ----------------------------- 审计 ----------------------------- */

test('审计：只读 GET 不新增记录', async () => {
  await renewInstance();
  const before = await auditTotal('审计基线');
  await expectJson('/api/v1/mcp/tools', 200, '只读 tools');
  await expectJson('/api/v1/mcp/profiles', 200, '只读 profiles');
  await expectJson('/api/v1/mcp/preview?profile=full', 200, '只读 preview');
  await expectJson('/api/v1/mcp/servers', 200, '只读 servers');
  await expectJson('/api/v1/mcp/servers/0', 200, '只读内置服务');
  await expectJson('/api/v1/mcp/servers/0/tools', 200, '只读内置工具');
  const after = await auditTotal('审计复查');
  assert.equal(after, before, '只读 GET 不应新增审计');
});

test('审计：工具/内置/导出写操作均入账', async () => {
  await renewInstance();
  const toggle = await putTools({ tools: { get_app_help: false } }, '审计工具开关');
  const reset = await resetTools('审计工具复位');
  await putBuiltin({ enabled: false }, '审计停用内置');
  await putBuiltin({ enabled: true }, '审计启用内置');
  await expectJson('/api/v1/mcp/export?target=resource&id=0', 200, '审计内置导出');

  const logs = await expectJson('/api/v1/logs/audit?q=mcp.&pageSize=100', 200, '审计列表');
  const items = logs.body.data as AuditItem[];
  const toolsUpdate = items.find(
    (item) => item.action === 'mcp.tools_update' && item.detail?.version === toggle.version,
  );
  assert.ok(toolsUpdate, '缺少 mcp.tools_update 审计');
  assert.ok(toolsUpdate.detail, 'mcp.tools_update 审计必须带 detail');
  assert.equal(toolsUpdate.targetType, 'mcp');
  // B3a 审计归一化：targetId 0 统一存 null，用 targetName 标识内置端点。
  assert.equal(toolsUpdate.targetId, null);
  assert.equal(toolsUpdate.targetName, 'subdeck');
  assert.deepEqual(toolsUpdate.detail.tools, ['get_app_help']);
  assert.equal(toolsUpdate.detail.changed, 1);
  assert.equal(typeof toolsUpdate.detail.affectedTokens, 'number');

  const resetLog = items.find(
    (item) => item.action === 'mcp.tools_update' && item.detail?.version === reset.version,
  );
  assert.ok(resetLog, '缺少 reset 审计');

  const toggles = items.filter((item) => item.action === 'mcp.builtin_toggle');
  assert.ok(toggles.some((item) => item.detail?.enabled === false));
  assert.ok(toggles.some((item) => item.detail?.enabled === true));
  assert.ok(toggles.every((item) => item.targetId === null && item.targetName === 'subdeck'));

  const exportLog = items.find(
    (item) =>
      item.action === 'mcp.export' &&
      item.detail?.target === 'resource' &&
      String(item.detail?.id) === '0' &&
      item.detail?.plaintext === false,
  );
  assert.ok(exportLog, '缺少内置导出审计');
  assert.ok(exportLog.detail, '导出审计必须带 detail');
  assert.equal(exportLog.targetName, 'resource');
  assert.equal(exportLog.detail.format, 'claude');
  assert.equal(exportLog.detail.servers, 1);
  assert.equal(exportLog.detail.baseUrlSource, 'request');
});

test('审计脱敏：detail 不含 Token 明文/哈希与 env/header 值', async () => {
  await renewInstance();
  const envSecret = 'audit-env-secret-4b8e1d';
  const headerSecret = 'Bearer audit-header-secret-4b8e1d';
  const resource = await createResource({
    name: '审计秘钥资源',
    transport: 'http',
    url: 'https://example.net/mcp',
    env: [{ key: 'SECRET_TOKEN', value: envSecret }],
    headers: [{ key: 'X-Api-Key', value: headerSecret }],
  });
  const plain = await expectJson(
    `/api/v1/mcp/export?target=resource&id=${resource.id}&plaintext=true&confirm=true`,
    200,
    '审计明文导出',
  );
  assert.equal(plain.text.includes(envSecret), true);
  assert.equal(plain.text.includes(headerSecret), true);

  const token = await createBuiltinToken({ name: '审计 Token', profile: 'readonly' });
  const tokenHash = instance.query.get('SELECT token_hash FROM mcp_tokens WHERE id = ?', [
    token.item.id,
  ]).token_hash as string;
  const logs = await expectJson('/api/v1/logs/audit?q=mcp.&pageSize=100', 200, '审计列表');
  const plainLog = logs.body.data.find(
    (item: AuditItem) =>
      item.action === 'mcp.export' &&
      String(item.detail?.id) === String(resource.id) &&
      item.detail?.plaintext === true,
  );
  assert.ok(plainLog, '缺少明文导出审计');
  assert.equal(plainLog.detail.format, 'claude');
  assert.equal(plainLog.detail.servers, 1);

  const secrets = [token.plaintext, tokenHash, envSecret, headerSecret];
  for (const row of auditRows()) {
    const text = `${row.action} ${row.detail}`;
    for (const secret of secrets) {
      assert.equal(text.includes(secret), false, `审计 ${row.action} 泄露敏感值`);
    }
  }
  for (const secret of secrets) {
    assert.equal(logs.text.includes(secret), false, '审计 API 泄露敏感值');
  }
});
