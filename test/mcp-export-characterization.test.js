import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import {
  assertCapturesComplete,
  capture,
  captureThrow,
  closeWorld,
  dataDir,
  db,
  ioAttempts,
  mcp,
  redactSecrets,
  relation,
  secret,
} from './helpers/s418-mcp.js';

/* S4-18 C1 / AC-02：公共 exportMcpConfig + 公共 CRUD，不 import 私有实现或 HTTP handler。 */
const envSecret = secret('export-env');
const secondEnvSecret = secret('export-second-env');
const headerSecret = secret('export-header');
const secondHeaderSecret = secret('export-second-header');
const publicInfo = {
  baseUrl: 'https://public.example.test/base',
  urlSource: 'request',
  publicUrlAvailable: true,
  warning: { code: 's418-public-warning', message: 's418-public-warning' },
};

function create(input) {
  return mcp.createMcpServer({ name: 's418-export', command: 'node', ...input });
}

const stdio = create({
  name: 'stdio / mixed',
  command: 'node',
  args: ['--flag'],
  cwd: dataDir,
  env: [
    { key: 'env_key', value: envSecret },
    { key: 'SECOND', value: secondEnvSecret },
  ],
  headers: [{ key: 'X-Ignored', value: headerSecret }],
  directEnabled: true,
});
const stdioEmpty = create({ name: '---', command: 'node', args: [], cwd: '', env: [] });
const http = create({
  name: 'same name',
  transport: 'http',
  url: 'https://one.example.test:8443/mcp',
  env: [{ key: 'API_KEY', value: envSecret }],
  headers: [
    { key: 'X-Key', value: headerSecret },
    { key: 'X-Second', value: secondHeaderSecret },
  ],
  directEnabled: true,
});
const sse = create({ name: 'sse-empty', transport: 'sse', url: 'https://sse.example.test/mcp' });
const ws = create({
  name: 'same name',
  transport: 'ws',
  url: 'wss://two.example.test/mcp',
  env: [{ key: 'SECOND', value: secondEnvSecret }],
  directEnabled: true,
});
const disabled = create({
  name: 'subdeck',
  transport: 'http',
  url: 'https://disabled.example.test/mcp',
  enabled: false,
  directEnabled: false,
});
const emptyNameId = 9001;
db.prepare(
  `INSERT INTO mcp_servers
    (id, name, slug, transport, config_cipher, host, enabled, direct_enabled,
     builtin, locked, last_check_status, last_check_at, last_error, created_at, updated_at)
   SELECT ?, '', 's418-empty-name', transport, config_cipher, host, 1, 1,
          0, 0, 'unknown', NULL, '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
   FROM mcp_servers WHERE id = ?`,
).run(emptyNameId, http.id);
const aggregation = mcp.createMcpAggregation({ name: 's418-export-aggregation', enabled: false });
const enabledAggregation = mcp.createMcpAggregation({ name: 's418-enabled-aggregation' });
mcp.createAggregationServer(enabledAggregation.id, { name: 's418-export-member', command: 'node' });

function plaintextProjection(result) {
  return {
    topLevelKeys: Object.keys(result),
    target: result.target,
    id: result.id,
    format: result.format,
    plaintext: result.plaintext,
    serverCount: result.serverCount,
    variables: result.variables,
    warnings: result.warnings,
    notice: result.notice,
    entries: Object.fromEntries(
      Object.entries(result.config.mcpServers).map(([name, entry]) => [name, redactSecrets(entry)]),
    ),
  };
}

function exported(id, options = {}) {
  const result = mcp.exportMcpConfig(options);
  capture(`export/${id}`, result.plaintext ? plaintextProjection(result) : result);
  assert.deepEqual(
    Object.keys(result),
    [
      'target',
      'id',
      'format',
      'plaintext',
      'baseUrl',
      'urlSource',
      'publicUrlAvailable',
      'warning',
      'serverCount',
      'variables',
      'warnings',
      'config',
      'content',
      'notice',
    ],
    `${id}: top-level keys`,
  );
  assert.deepEqual(Object.keys(result.config), ['mcpServers'], `${id}: config keys`);
  assert.deepEqual(Object.keys(result.content), ['mcpServers'], `${id}: content keys`);
  relation(`${id}: separate-top-level-objects`, result.config !== result.content);
  relation(
    `${id}: shared-servers-reference`,
    result.config.mcpServers === result.content.mcpServers,
  );
  return result;
}

const execFileAsync = promisify(execFile);

function publicTarget(id, options = {}) {
  return exported(id, { publicInfo, ...options });
}

test.after(() => closeWorld());

test('C1 缺省/大小写/空格式与非法格式；gateway 两格式形状相同', () => {
  const claude = exported('format/default', { target: 'resource', id: 0 });
  const explicit = exported('format/claude', { target: 'resource', id: 0, format: 'claude' });
  const cc = exported('format/ccswitch', { target: 'resource', id: 0, format: 'ccswitch' });
  exported('format/uppercase', { target: 'resource', id: 0, format: 'CCSWITCH' });
  exported('format/empty', { target: 'resource', id: 0, format: '' });
  assert.deepEqual(claude.config, cc.config, 'C1 gateway format parity');
  assert.deepEqual(explicit.config, claude.config, 'C1 explicit claude parity');
  captureThrow('export/format/invalid', () => mcp.exportMcpConfig({ format: 'json' }));
});

test('C2 stdio claude/ccswitch 与 args/cwd/env 空值省略；headers 永不导出', () => {
  for (const format of ['claude', 'ccswitch']) {
    exported(`stdio/${format}`, { target: 'resource', id: stdio.id, format });
    exported(`stdio-empty/${format}`, { target: 'resource', id: stdioEmpty.id, format });
  }
  const result = mcp.exportMcpConfig({ target: 'resource', id: stdio.id });
  const entry = result.config.mcpServers['stdio / mixed'];
  assert.deepEqual(Object.keys(entry), ['command', 'args', 'cwd', 'env']);
  relation(
    'C2 stdio-no-url-headers',
    !Object.hasOwn(entry, 'url') && !Object.hasOwn(entry, 'headers'),
  );
});

test('C3 http/sse/ws type,url,env,headers 键序与 stdio 字段隔离', () => {
  for (const [id, resource] of [
    ['http', http],
    ['sse', sse],
    ['ws', ws],
  ]) {
    exported(`network/${id}`, { target: 'resource', id: resource.id });
  }
  const entry = mcp.exportMcpConfig({ target: 'resource', id: http.id }).config.mcpServers[
    'same name'
  ];
  assert.deepEqual(Object.keys(entry), ['type', 'url', 'env', 'headers']);
  relation(
    'C3 network-no-command',
    !Object.hasOwn(entry, 'command') && !Object.hasOwn(entry, 'args'),
  );
});

test('C4/C5 占位折叠、SERVER_<id> 回退和 variables 元数据/键序', () => {
  const full = exported('placeholder/full', { target: 'resource', id: http.id });
  const fallback = exported('placeholder/fallback', { target: 'resource', id: stdioEmpty.id });
  const emptyName = exported('placeholder/empty-server-name', {
    target: 'resource',
    id: emptyNameId,
  });
  assert.deepEqual(
    emptyName.variables.map(({ name }) => name),
    [
      'SUB_DECK_MCP_SERVER_9001_API_KEY',
      'SUB_DECK_MCP_SERVER_9001_X_KEY',
      'SUB_DECK_MCP_SERVER_9001_X_SECOND',
    ],
  );
  relation(
    'C4 fallback-placeholder',
    Object.values(fallback.config.mcpServers['---']).every(
      (value) => typeof value !== 'string' || !value.includes('${'),
    ),
  );
  assert.deepEqual(
    full.variables.map(({ name, kind }) => ({ name, kind })),
    [
      { name: 'SUB_DECK_MCP_SAME_NAME_API_KEY', kind: 'env' },
      { name: 'SUB_DECK_MCP_SAME_NAME_X_KEY', kind: 'header' },
      { name: 'SUB_DECK_MCP_SAME_NAME_X_SECOND', kind: 'header' },
    ],
  );
  for (const variable of full.variables) {
    assert.deepEqual(Object.keys(variable), ['name', 'serverId', 'serverName', 'key', 'kind']);
  }
  const stdioResult = mcp.exportMcpConfig({ target: 'resource', id: stdio.id });
  assert.deepEqual(
    stdioResult.variables.map(({ name }) => name),
    ['SUB_DECK_MCP_STDIO_MIXED_ENV_KEY', 'SUB_DECK_MCP_STDIO_MIXED_SECOND'],
  );
});

test('C6 plaintext 真值、confirm 严格真值与 format 优先于 confirm', () => {
  for (const plaintext of [true, '1', 1, 'true', 'yes', {}, []]) {
    const value = Array.isArray(plaintext) ? 'array' : String(plaintext);
    const id = `${typeof plaintext}-${value}`;
    const confirmed = plaintext === true || plaintext === '1' || plaintext === 1;
    const result = exported(`plaintext/${id}`, {
      target: 'resource',
      id: http.id,
      plaintext,
      confirm: confirmed ? true : false,
    });
    relation(`C6 plaintext-${id}`, result.plaintext === confirmed);
  }
  for (const confirm of ['1', 1]) {
    exported(`plaintext/confirm-${typeof confirm}`, {
      target: 'resource',
      id: http.id,
      plaintext: true,
      confirm,
    });
  }
  for (const [id, confirm] of [
    ['false', false],
    ['missing', undefined],
    ['true-string', 'true'],
    ['number-zero', 0],
    ['object', {}],
  ]) {
    captureThrow(`export/confirm/${id}`, () =>
      mcp.exportMcpConfig({
        target: 'resource',
        id: http.id,
        plaintext: true,
        confirm,
      }),
    );
  }
  captureThrow('export/confirm/format-first', () =>
    mcp.exportMcpConfig({ format: 'bad', plaintext: true }),
  );
});

test('C6 明文仅授权外部 env/header 返回，variables 为空；默认仍占位', () => {
  const plain = exported('plaintext/content', {
    target: 'resource',
    id: http.id,
    plaintext: true,
    confirm: true,
  });
  const entry = plain.config.mcpServers['same name'];
  relation('C6 env-plaintext', entry.env.API_KEY === envSecret);
  relation('C6 header-plaintext', entry.headers['X-Key'] === headerSecret);
  relation('C6 second-header-plaintext', entry.headers['X-Second'] === secondHeaderSecret);
  assert.deepEqual(plain.variables, []);
  const masked = mcp.exportMcpConfig({ target: 'resource', id: http.id });
  for (const marker of [envSecret, secondEnvSecret, headerSecret, secondHeaderSecret]) {
    relation('C4 no-secret-in-masked', JSON.stringify(masked).includes(marker) === false);
  }
  relation('C6 plaintext-variables-empty', plain.variables.length === 0);
});

test('D1 target all/resource id 缺省与 0/aggregation；非法 target/id 完整错误', () => {
  const all = exported('target/all');
  assert.deepEqual(Object.keys(all.config.mcpServers), [
    'subdeck',
    'stdio / mixed',
    '---',
    'same name',
    'sse-empty',
    '',
  ]);
  exported('target/resource-id-undefined', { target: 'resource' });
  exported('target/resource-id-zero', { target: 'resource', id: 0 });
  exported('target/resource-id-numeric-string', { target: 'resource', id: String(stdio.id) });
  exported('target/aggregation', { target: 'aggregation', id: aggregation.id });
  exported('target/enabled-aggregation', { target: 'aggregation', id: enabledAggregation.id });
  for (const [id, options] of [
    ['resource-missing', { target: 'resource', id: 9999 }],
    ['resource-negative', { target: 'resource', id: -1 }],
    ['resource-fraction', { target: 'resource', id: 1.5 }],
    ['resource-text', { target: 'resource', id: 'not-a-number' }],
    ['aggregation-missing', { target: 'aggregation', id: 9999 }],
    ['aggregation-invalid', { target: 'aggregation', id: 'bad' }],
    ['unknown', { target: 'server', id: stdio.id }],
  ])
    captureThrow(`export/target/${id}`, () => mcp.exportMcpConfig(options));
});

test('D2 同名后写覆盖但保留首次键位置；variables 不去重，外部 subdeck 覆盖 gateway', () => {
  const all = exported('overwrite/all');
  relation(
    'D2 same-name-later-row',
    all.config.mcpServers['same name'].url === 'wss://two.example.test/mcp',
  );
  relation(
    'D2 builtin-overwritten',
    all.config.mcpServers.subdeck.type === 'http' &&
      all.config.mcpServers.subdeck.url === 'https://disabled.example.test/mcp',
  );
  relation(
    'D2 no-builtin-variable-after-overwrite',
    all.variables.some(({ kind }) => kind === 'builtin'),
  );
  assert.deepEqual(
    all.variables.map(({ serverId, kind }) => ({ serverId, kind })),
    [
      { serverId: 0, kind: 'builtin' },
      { serverId: stdio.id, kind: 'env' },
      { serverId: stdio.id, kind: 'env' },
      { serverId: http.id, kind: 'env' },
      { serverId: http.id, kind: 'header' },
      { serverId: http.id, kind: 'header' },
      { serverId: ws.id, kind: 'env' },
      { serverId: emptyNameId, kind: 'env' },
      { serverId: emptyNameId, kind: 'header' },
      { serverId: emptyNameId, kind: 'header' },
    ],
  );
  relation(
    'D2 count-final-object-keys',
    all.serverCount === Object.keys(all.config.mcpServers).length,
  );
});

test('D3 public URL、resource disabled、aggregation disabled/empty warnings 次序', () => {
  publicTarget('warnings/public-info', { target: 'resource', id: stdio.id });
  exported('warnings/disabled-resource', { target: 'resource', id: disabled.id });
  exported('warnings/disabled-empty-aggregation', { target: 'aggregation', id: aggregation.id });
  publicTarget('warnings/public-empty-aggregation', { target: 'aggregation', id: aggregation.id });
  const all = exported('warnings/all-disabled-resource', {});
  relation(
    'D3 all-no-disabled-warning',
    all.warnings.every(({ code }) => code !== 'endpoint_disabled'),
  );
});

test('D4 顶层形状/notice/baseUrl 与空、占位变量矩阵', () => {
  publicTarget('top-level/all', { plaintext: false });
  publicTarget('top-level/plain', {
    target: 'resource',
    id: http.id,
    plaintext: true,
    confirm: true,
  });
  const emptyAggregation = exported('top-level/empty-aggregation', {
    target: 'aggregation',
    id: aggregation.id,
  });
  relation(
    'D4 gateway-placeholder',
    emptyAggregation.config.mcpServers['s418-export-aggregation'].headers.Authorization ===
      'Bearer ${SUBDECK_MCP_TOKEN}',
  );
  assert.deepEqual(
    emptyAggregation.variables.map((item) => ({
      name: item.name,
      serverId: item.serverId,
      key: item.key,
      kind: item.kind,
    })),
    [{ name: 'SUBDECK_MCP_TOKEN', serverId: 0, key: 'Authorization', kind: 'builtin' }],
  );
});

test('D5 独立空 DB 默认导出仍有内置 gateway 与 public URL warning', async () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s418-empty-'), { mode: 0o700 });
  const script = `
    const { exportMcpConfig } = await import('./src/mcp.js');
    const { db } = await import('./src/db.js');
    const result = exportMcpConfig();
    db.close();
    process.stdout.write(JSON.stringify(result));
  `;
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--no-warnings', '--input-type=module', '--eval', script],
      {
        cwd: path.dirname(path.dirname(new URL(import.meta.url).pathname)),
        env: { ...process.env, DATA_DIR: emptyDir, SUB_DECK_HOLIDAY_SCHEDULER: '0' },
        timeout: 15_000,
      },
    );
    assert.equal(stderr, '', 'D5 empty-db stderr');
    capture('export/empty-db', JSON.parse(stdout));
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('纯导出及公共 CRUD 不发起 fetch/DNS/spawn', () => {
  assert.deepEqual(ioAttempts, { fetch: 0, dns: 0, spawn: 0 });
  assert.ok(redactSecrets({ safe: true }).safe);
});

test('AC-02 纯导出安全快照 ID 与 fixture 一一对应', () => {
  assertCapturesComplete('export/');
});
