import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { closeWorld } from './helpers/s420-mcp-world.js';

/*
 * S4-20 C1 导出面 parity 基线：三个根门面（mcp-upstream / mcp-gateway / mcp-tokens）
 * 的导出名、typeof、arity、常量值与关键 payload 键序快照。C2 搬移后本文件原样复跑，
 * 任何导出面/键序漂移都会在这里暴露（AC-02/AC-04 证据）。
 *
 * 快照没有重生成开关：缺 fixture 时把草稿写到 os.tmpdir 并失败（s418 口径）。
 * 随机值（token 明文/前缀/哈希/时间戳）在序列化后统一替换为占位符，不进 fixture。
 */

const upstream = await import('../src/mcp-upstream.js');
const gateway = await import('../src/mcp-gateway.js');
const tokens = await import('../src/mcp-tokens.js');
const { db } = await import('../src/db.js');

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  's420-mcp-exports.json',
);

test.after(async () => {
  if (!expected && Object.keys(draft).length) {
    const draftPath = path.join(os.tmpdir(), 's420-mcp-exports.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
    console.error(
      `S420 导出面快照 fixture 缺失，草稿已写入 ${draftPath}（人工确认无敏感值后复制为 test/fixtures/s420-mcp-exports.json）`,
    );
  }
  try {
    db.close();
  } catch {
    /* already closed */
  }
  await closeWorld();
});

/* ------------------------------ 快照工具 ------------------------------ */

function signature(value) {
  if (typeof value !== 'function') return { typeof: typeof value };
  return { typeof: 'function', name: value.name, length: value.length };
}

function moduleSurface(module) {
  const names = Object.keys(module).sort();
  const signatures = {};
  for (const name of names) signatures[name] = signature(module[name]);
  return { names, signatures };
}

function stable(value) {
  return JSON.stringify(value)
    .replace(/\bsk-[A-Za-z0-9]{48}\b/g, '[S420_TOKEN]')
    .replace(/\bsk-[A-Za-z0-9]{9}\b/g, '[S420_PREFIX12]')
    .replace(/sdk_[0-9a-f]{8}_[0-9a-f]{48}/g, '[S420_TOKEN]')
    .replace(/sdk_[0-9a-f]{8}/g, '[S420_PREFIX12]')
    .replace(/\b[0-9a-f]{64}\b/g, '[S420_SHA256]')
    .replace(/"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"/g, '"[S420_ISO]"');
}

function captureThrow(callback) {
  try {
    callback();
  } catch (error) {
    return {
      name: error?.name,
      status: error?.status,
      message: error?.message,
      code: error?.extra?.code,
      field: error?.extra?.field,
    };
  }
  return { noThrow: true };
}

/* ------------------------------ payload 构建 ------------------------------ */

const HEADERS_CONFIG = {
  allowPrivate: true,
  headers: [
    { key: 'accept', value: 'application/s420-custom' },
    { key: 'x-s420-a', value: 'va' },
  ],
};

function buildUpstreamPayloads(payloads) {
  const session = new upstream.SseSession('http://a.s420.example/sse', HEADERS_CONFIG, 3000);
  payloads['upstream.postOptions:same-origin'] = stable(
    session.postOptions('http://a.s420.example/messages'),
  );
  payloads['upstream.postOptions:cross-origin'] = stable(
    session.postOptions('http://b.s420.example/messages'),
  );
  payloads['upstream.normalizeUpstreamTools:conflicts'] = stable(
    upstream.normalizeUpstreamTools([
      { name: 'b-x', description: 'b1', inputSchema: { type: 'object' } },
      { name: 'b/x', description: 'b2', inputSchema: { type: 'object' } },
      { name: 'a', title: 'A', annotations: { title: 'A-title' } },
    ]),
  );
}

function buildGatewayPayloads(payloads) {
  payloads['gateway.parseMcpPath'] = stable(
    ['/mcp', '/mcp/s/abc', '/mcp/g/abc', '/mcp/nope', '/mcp/s/a/b'].map((value) =>
      gateway.parseMcpPath(value),
    ),
  );
  payloads['gateway.resolveMcpEndpoint:builtin'] = stable(
    gateway.resolveMcpEndpoint(gateway.parseMcpPath('/mcp')),
  );
  payloads['gateway.resolveMcpEndpoint:unknown'] = stable(
    gateway.resolveMcpEndpoint(gateway.parseMcpPath('/mcp/s/unknown-s420')),
  );
}

function buildTokensNormalizePayloads(payloads) {
  payloads['tokens.hashToken'] = stable(tokens.hashToken('s420-fixed-input'));
  payloads['tokens.generateToken'] = stable(tokens.generateToken());
  payloads['tokens.publicTokenRow'] = stable(
    tokens.publicTokenRow({
      id: 7,
      name: 's420-row',
      endpoint_type: 'resource',
      endpoint_id: 3,
      token_prefix: 'sdk_deadbeef',
      profile: 'readonly',
      scopes: 'read',
      tool_scope: JSON.stringify(['echo', 'sum']),
      rate_limit: 120,
      expires_at: null,
      revoked_at: null,
      last_used_at: null,
      created_at: '2026-11-21T00:00:00.000Z',
      enabled: 1,
    }),
  );
  payloads['tokens.getMcpTokenSummary'] = stable(
    tokens.getMcpTokenSummary([{ status: 'active' }, { status: 'active' }, { status: 'revoked' }]),
  );
  payloads['tokens.normalizeMcpRateLimit:ok'] = stable([
    tokens.normalizeMcpRateLimit(1),
    tokens.normalizeMcpRateLimit(600),
    tokens.normalizeMcpRateLimit(undefined),
  ]);
  payloads['tokens.normalizeMcpRateLimit:throw'] = stable([
    captureThrow(() => tokens.normalizeMcpRateLimit(0)),
    captureThrow(() => tokens.normalizeMcpRateLimit(601)),
    captureThrow(() => tokens.normalizeMcpRateLimit('x')),
  ]);
  payloads['tokens.normalizeMcpExpiry'] = stable([
    tokens.normalizeMcpExpiry(undefined),
    tokens.normalizeMcpExpiry('permanent'),
    tokens.normalizeMcpExpiry(7, true),
    captureThrow(() => tokens.normalizeMcpExpiry(0)),
    captureThrow(() => tokens.normalizeMcpExpiry(4000)),
  ]);
  payloads['tokens.normalizeToolScope'] = stable([
    tokens.normalizeToolScope(undefined),
    tokens.normalizeToolScope([]),
    tokens.normalizeToolScope(['a', 'a', ' b ', '']),
    captureThrow(() => tokens.normalizeToolScope('x')),
    captureThrow(() => tokens.normalizeToolScope([' ', ''])),
  ]);
  payloads['tokens.tokenEndpointType'] = stable([
    tokens.tokenEndpointType('resource'),
    tokens.tokenEndpointType('aggregation'),
    captureThrow(() => tokens.tokenEndpointType('nope')),
  ]);
}

function buildTokensLifecyclePayloads(payloads) {
  const created = tokens.createMcpToken(
    { name: 's420-exports', profile: 'builder', rateLimit: 300, toolScope: ['echo'] },
    { endpointType: 'resource', endpointId: 0 },
  );
  payloads['tokens.createMcpToken'] = stable(created);
  payloads['tokens.rotateMcpToken'] = stable(tokens.rotateMcpToken(created.item.id));
  payloads['tokens.revokeMcpToken'] = stable(tokens.revokeMcpToken(created.item.id));
}

function buildPayloads() {
  const payloads = {};
  buildUpstreamPayloads(payloads);
  buildGatewayPayloads(payloads);
  buildTokensNormalizePayloads(payloads);
  buildTokensLifecyclePayloads(payloads);
  return payloads;
}

const payloads = buildPayloads();
const surface = {
  upstream: moduleSurface(upstream),
  gateway: moduleSurface(gateway),
  tokens: moduleSurface(tokens),
};
const expected = fs.existsSync(fixturePath)
  ? JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
  : null;
const draft = {};
const compared = new Set();

function compare(id, actual) {
  compared.add(id);
  if (!expected) {
    draft[id] = actual;
    return;
  }
  assert.equal(typeof expected[id], 'string', `${id}: 快照缺失`);
  assert.equal(actual, expected[id], `${id}: 与基线不一致（导出面或键序漂移）`);
}

/* ------------------------------ 断言 ------------------------------ */

test('导出面：mcp-upstream 名称/typeof/arity 与 base 快照一致', () => {
  compare('upstream.names', JSON.stringify(surface.upstream.names));
  compare('upstream.signatures', JSON.stringify(surface.upstream.signatures));
});

test('导出面：mcp-gateway 名称/typeof/arity 与 base 快照一致', () => {
  compare('gateway.names', JSON.stringify(surface.gateway.names));
  compare('gateway.signatures', JSON.stringify(surface.gateway.signatures));
});

test('导出面：mcp-tokens 名称/typeof/arity 与 base 快照一致', () => {
  compare('tokens.names', JSON.stringify(surface.tokens.names));
  compare('tokens.signatures', JSON.stringify(surface.tokens.signatures));
});

test('关键 payload 键序：postOptions / normalizeUpstreamTools / 路由 / token 生命周期', () => {
  for (const [id, value] of Object.entries(payloads)) {
    compare(id, value);
  }
});

test('fixture 键集合与实际快照一致（无未解释差异）', () => {
  assert.ok(expected, 'S420_MISSING_EXPORTS_FIXTURE');
  assert.deepEqual([...compared].sort(), Object.keys(expected).sort());
});
