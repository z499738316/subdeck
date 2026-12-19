import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

const LIVE_ENTRY = `
import fs from 'node:fs';
import path from 'node:path';
function write(name, data) {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, name), JSON.stringify(data));
}
export async function activate(host) { write('activated.json', await host.config.get()); }
export async function configChanged(host) { write('changed.json', await host.config.get()); }
export async function deactivate() {}
`;

const RESTART_ENTRY = `
import fs from 'node:fs';
import path from 'node:path';

function count() {
  const file = path.join(process.env.PLUGIN_DATA_DIR, 'count.txt');
  let n = 0;
  try { n = Number(fs.readFileSync(file, 'utf8')) || 0; } catch {}
  fs.writeFileSync(file, String(n + 1));
  return n + 1;
}
export async function activate(host) {
  const n = count();
  fs.writeFileSync(
    path.join(process.env.PLUGIN_DATA_DIR, 'state.json'),
    JSON.stringify({ n, config: await host.config.get() }),
  );
}
export async function deactivate() {}
`;

const SCHEMA = [
  {
    key: 'name',
    label: '名称',
    type: 'string',
    required: true,
    pattern: '^[a-z-]+$',
    help: '小写字母',
  },
  { key: 'endpoint', label: '地址', type: 'url', required: true },
  { key: 'secret', label: '密钥', type: 'password', required: true },
  { key: 'extraSecret', label: '可选密钥', type: 'password' },
  { key: 'retries', label: '重试', type: 'number', min: 0, max: 5, default: 2 },
  { key: 'enabled', label: '启用', type: 'boolean', default: true },
  {
    key: 'mode',
    label: '模式',
    type: 'select',
    default: 'a',
    options: [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B' },
    ],
  },
  { key: 'tags', label: '标签', type: 'list', default: [] },
];

function configManifest(id: string, reload: 'live' | 'restart' = 'live') {
  return baseManifest({
    id,
    configReload: reload,
    configSchema: SCHEMA,
    permissions: { network: [], hostApi: ['config.read', 'log.write'] },
  });
}

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

async function installConfigPlugin(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  id: string,
  reload: 'live' | 'restart',
  entry = LIVE_ENTRY,
) {
  const zip = filesToZip(pluginFiles({ manifest: configManifest(id, reload), entry }));
  const res = await installUpload(ctx, zip);
  assert.equal(res.statusCode, 201, res.payload);
  return dataOf(res);
}

test('配置默认视图：schema/默认值/密码仅 isSet，安装后需配置', async (t) => {
  const ctx = await createPluginHostContext(t);
  const detail = await installConfigPlugin(ctx, 'zz-conf', 'live');
  assert.equal(detail.status, 'stopped');
  assert.equal(detail.needsConfig, true);
  assert.deepEqual((detail.missingConfig as string[]).sort(), ['endpoint', 'name', 'secret']);
  const res = await ctx.request('GET', '/api/v1/extensions/plugins/zz-conf/config');
  assert.equal(res.statusCode, 200, res.payload);
  const data = dataOf(res);
  assert.equal(data.schema.length, SCHEMA.length);
  assert.equal(data.configReload, 'live');
  assert.deepEqual(data.values, {
    retries: 2,
    enabled: true,
    mode: 'a',
    tags: [],
  });
  assert.deepEqual(data.secrets, { secret: { isSet: false }, extraSecret: { isSet: false } });
  assert.equal(JSON.stringify(data).includes('extraSecret":'), true);
});

test('配置校验：未知键/格式/范围/选项/列表/必填错误以 fieldErrors 返回 422', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installConfigPlugin(ctx, 'zz-conf-bad', 'live');
  const res = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-conf-bad/config', {
    body: {
      values: {
        unknown: 1,
        name: 'BAD NAME',
        endpoint: 'ftp://x',
        retries: 9,
        enabled: 'yes',
        mode: 'z',
        tags: [1],
      },
    },
  });
  assert.equal(res.statusCode, 422, res.payload);
  const err = JSON.parse(res.payload).error as {
    code: string;
    fieldErrors: Array<{ path: string }>;
  };
  assert.equal(err.code, 'config_invalid');
  const paths = err.fieldErrors.map((item) => item.path);
  for (const expected of [
    'body.values.unknown',
    'body.values.name',
    'body.values.endpoint',
    'body.values.retries',
    'body.values.enabled',
    'body.values.mode',
    'body.values.tags',
  ]) {
    assert.ok(paths.includes(expected), `missing field error ${expected} in ${paths.join(',')}`);
  }
  const badBody = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-conf-bad/config', {
    body: { values: [], restart: 'yes' },
  });
  assert.equal(badBody.statusCode, 422, badBody.payload);
  assert.ok(
    ['config_invalid', 'validation_failed'].includes(JSON.parse(badBody.payload).error.code),
  );
});

test('配置加密保存：密码不回显/不入审计/不明文落库，省略保留，null 清除', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installConfigPlugin(ctx, 'zz-conf-enc', 'live');
  const secretA = 'PLAINTEXT-SECRET-AAA-123';
  const secretB = 'PLAINTEXT-EXTRA-BBB-456';
  const saved = await putConfig(ctx, 'zz-conf-enc', {
    name: 'connector',
    endpoint: 'https://example.com/api',
    secret: secretA,
    extraSecret: secretB,
    retries: 4,
    enabled: false,
    mode: 'b',
    tags: ['x', 'y'],
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  const view = dataOf(saved);
  assert.equal(view.values.name, 'connector');
  assert.equal(view.values.retries, 4);
  assert.deepEqual(view.secrets, { secret: { isSet: true }, extraSecret: { isSet: true } });
  assert.equal(saved.payload.includes(secretA), false);
  assert.equal(saved.payload.includes(secretB), false);
  const dbRow = ctx.db
    .prepare('SELECT config_cipher FROM host_plugin_configs WHERE plugin_id = ?')
    .get('zz-conf-enc') as { config_cipher: string };
  assert.equal(dbRow.config_cipher.includes(secretA), false);
  const rawDb = fs.readFileSync(path.join(ctx.dataDir, 'subdeck.db'));
  assert.equal(rawDb.includes(Buffer.from(secretA)), false);
  assert.equal(rawDb.includes(Buffer.from(secretB)), false);
  const audit = ctx.audit('plugin_host.config_update');
  assert.equal(audit.length, 1);
  const detail = audit[0].detail as JsonRecord;
  assert.deepEqual([...detail.changedFields].sort(), [
    'enabled',
    'endpoint',
    'extraSecret',
    'mode',
    'name',
    'retries',
    'secret',
    'tags',
  ]);
  assert.equal(JSON.stringify(detail).includes(secretA), false);
  const kept = await putConfig(ctx, 'zz-conf-enc', { endpoint: 'https://example.com/v2' });
  assert.equal(kept.statusCode, 200, kept.payload);
  assert.equal(dataOf(kept).secrets.secret.isSet, true);
  assert.equal(dataOf(kept).secrets.extraSecret.isSet, true);
  const cleared = await putConfig(ctx, 'zz-conf-enc', { extraSecret: null });
  assert.equal(cleared.statusCode, 200, cleared.payload);
  assert.equal(dataOf(cleared).secrets.secret.isSet, true);
  assert.equal(dataOf(cleared).secrets.extraSecret.isSet, false);
});

async function putConfig(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  id: string,
  values: Record<string, unknown>,
  restart?: boolean,
) {
  return ctx.request('PUT', `/api/v1/extensions/plugins/${id}/config`, {
    body: { values, ...(restart !== undefined ? { restart } : {}) },
  });
}

test('live 配置：config.get 解密可得，保存后通知 configChanged 且省略密钥保留', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installConfigPlugin(ctx, 'zz-conf-live', 'live');
  const saved = await putConfig(ctx, 'zz-conf-live', {
    name: 'live',
    endpoint: 'https://example.com/one',
    secret: 'LIVE-SECRET-1',
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  assert.equal(saved.payload.includes('LIVE-SECRET-1'), false);
  const enable = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-conf-live/actions/enable',
  );
  assert.equal(enable.statusCode, 200, enable.payload);
  const start = await ctx.request('POST', '/api/v1/extensions/plugins/zz-conf-live/actions/start');
  assert.equal(start.statusCode, 200, start.payload);
  const activated = await readJsonFile(ctx, 'zz-conf-live', 'activated.json');
  assert.equal(activated.secret, 'LIVE-SECRET-1');
  assert.equal(activated.endpoint, 'https://example.com/one');
  assert.equal(activated.retries, 2);
  fs.rmSync(path.join(ctx.dataDir, 'plugins-data', 'zz-conf-live', 'changed.json'), {
    force: true,
  });
  const updated = await putConfig(ctx, 'zz-conf-live', { endpoint: 'https://example.com/two' });
  assert.equal(updated.statusCode, 200, updated.payload);
  const changed = await ctx.waitFor(() => {
    const file = path.join(ctx.dataDir, 'plugins-data', 'zz-conf-live', 'changed.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  });
  assert.equal(changed.endpoint, 'https://example.com/two');
  assert.equal(changed.secret, 'LIVE-SECRET-1');
  const cleared = await putConfig(ctx, 'zz-conf-live', { secret: null });
  assert.equal(cleared.statusCode, 200, cleared.payload);
  const detail = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-conf-live'));
  assert.equal(detail.needsConfig, true);
  assert.equal(detail.status, 'running');
  const stop = await ctx.request('POST', '/api/v1/extensions/plugins/zz-conf-live/actions/stop');
  assert.equal(stop.statusCode, 200, stop.payload);
});

async function readJsonFile(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  id: string,
  name: string,
) {
  const file = path.join(ctx.dataDir, 'plugins-data', id, name);
  await ctx.waitFor(() => fs.existsSync(file));
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
}

test('configReload=restart：普通保存不重启，保存并重启才重新 activate 并拿到新配置', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({
    id: 'zz-conf-restart',
    configReload: 'restart',
    configSchema: [
      { key: 'endpoint', label: '地址', type: 'url', required: true },
      { key: 'secret', label: '密钥', type: 'password', required: true },
    ],
    permissions: { network: [], hostApi: ['config.read', 'log.write'] },
  });
  const zip = filesToZip(pluginFiles({ manifest, entry: RESTART_ENTRY }));
  assert.equal((await installUpload(ctx, zip)).statusCode, 201);
  const first = await putConfig(ctx, 'zz-conf-restart', {
    endpoint: 'https://example.com/a',
    secret: 'R-SECRET-1',
  });
  assert.equal(first.statusCode, 200, first.payload);
  const enable = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-conf-restart/actions/enable',
  );
  assert.equal(enable.statusCode, 200, enable.payload);
  const start = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-conf-restart/actions/start',
  );
  assert.equal(start.statusCode, 200, start.payload);
  const initial = await readJsonFile(ctx, 'zz-conf-restart', 'state.json');
  assert.equal((initial.config as Record<string, unknown>).endpoint, 'https://example.com/a');
  const plain = await putConfig(ctx, 'zz-conf-restart', { endpoint: 'https://example.com/b' });
  assert.equal(plain.statusCode, 200, plain.payload);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const still = await readJsonFile(ctx, 'zz-conf-restart', 'state.json');
  assert.equal(still.n, 1);
  const restarted = await putConfig(
    ctx,
    'zz-conf-restart',
    { endpoint: 'https://example.com/c' },
    true,
  );
  assert.equal(restarted.statusCode, 200, restarted.payload);
  const after = await readJsonFile(ctx, 'zz-conf-restart', 'state.json');
  assert.equal(after.n, 2);
  assert.equal((after.config as Record<string, unknown>).endpoint, 'https://example.com/c');
  assert.equal((after.config as Record<string, unknown>).secret, 'R-SECRET-1');
});
