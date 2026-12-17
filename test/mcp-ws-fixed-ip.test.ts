/*
 * A3 / W2-1：MCP WebSocket 上游固定已校验 IP、TLS SNI/Host 与 DNS rebinding 负向测试。
 * 全部使用本机回环、自签证书（临时目录）与可控 DNS/连接记录；不真实外联。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import {
  createTestCert,
  makeLookup,
  opensslAvailable,
  withConnectRecorder,
  withTlsCa,
} from './helpers/outbound-testkit.ts';
import { createMcpUpstream } from '../src/modules/b5b/mcp/upstream/index.js';
import type { McpConfig, McpUpstreamRow } from '../src/modules/b5b/mcp/config.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const HAS_OPENSSL = opensslAvailable();
const PUBLIC_V4 = '93.184.216.34';
const PUBLIC_V6 = '2606:4700:4700::1111';

interface WsState {
  hits: number;
  hosts: string[];
  sni: string[];
}

function encodeFrame(text: string, opcode = 0x1) {
  const payload = Buffer.from(text, 'utf8');
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[1] = payload.length;
  } else {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, payload]);
}

function decodeFrames(buffer: Buffer) {
  const frames: Array<{ opcode: number; payload: Buffer }> = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = Boolean(second & 0x80);
    let length = second & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (cursor + 2 > buffer.length) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (cursor + 8 > buffer.length) break;
      length = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    if (masked) {
      if (cursor + 4 > buffer.length) break;
      cursor += 4;
    }
    if (cursor + length > buffer.length) break;
    const payload = Buffer.from(buffer.subarray(cursor, cursor + length));
    if (masked) {
      const mask = buffer.subarray(cursor - 4, cursor);
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
    }
    frames.push({ opcode, payload });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

function rpcReply(raw: string) {
  let message: {
    id?: unknown;
    method?: string;
    params?: { name?: string; arguments?: Record<string, unknown> };
  };
  try {
    message = JSON.parse(raw);
  } catch {
    return null;
  }
  if (message.method === 'notifications/initialized') return null;
  if (message.id === undefined) return null;
  const id = message.id;
  if (message.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'spike-ws', version: '1.0.0' },
      },
    };
  }
  if (message.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'echo',
            description: 'echo',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
          },
        ],
      },
    };
  }
  if (message.method === 'tools/call') {
    const text = String(message.params?.arguments?.text ?? '');
    return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `ok:${text}` }] } };
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
}

function attachWs(server: http.Server | https.Server, state: WsState) {
  server.on('upgrade', (req, socket) => {
    state.hits += 1;
    state.hosts.push(String(req.headers.host || ''));
    const key = String(req.headers['sec-websocket-key'] || '');
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(key + WS_GUID)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let buffer: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const { frames, rest } = decodeFrames(buffer);
      buffer = rest;
      for (const frame of frames) {
        if (frame.opcode === 0x8) {
          socket.end(encodeFrame('', 0x8));
          return;
        }
        if (frame.opcode !== 0x1) continue;
        const reply = rpcReply(frame.payload.toString('utf8'));
        if (reply) socket.write(encodeFrame(JSON.stringify(reply)));
      }
    });
    socket.on('error', () => {});
  });
}

async function startPlainWs(state: WsState, host = '127.0.0.1') {
  const server: http.Server = http.createServer((_req, res) => res.writeHead(426).end());
  attachWs(server, state);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function startWss(state: WsState, pems: { key: Buffer; cert: Buffer }) {
  const server: https.Server = https.createServer(
    {
      key: pems.key,
      cert: pems.cert,
      SNICallback: (name, callback) => {
        state.sni.push(String(name));
        callback(null, tls.createSecureContext({ key: pems.key, cert: pems.cert }));
      },
    },
    (_req, res) => res.writeHead(426).end(),
  );
  attachWs(server, state);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function wsRow(url: string, allowPrivate: boolean, timeout = 2): McpUpstreamRow {
  const config: McpConfig = {
    command: '',
    args: [],
    url,
    env: [],
    headers: [],
    allowPrivate,
    cwd: '',
    timeout,
  };
  return { transport: 'ws', config };
}

function makeUpstream(
  dnsLookup?: (host: string) => Promise<{ address: string; family: number }[]>,
) {
  return createMcpUpstream({
    fetchImpl: async () => {
      throw new Error('ws 测试不应调用 fetch');
    },
    ...(dnsLookup ? { dnsLookup } : {}),
    MCP_INIT_TIMEOUT_MS: 600,
  });
}

test(
  'wss 固定已校验 IP：SNI/Host 为原域名，证书校验开启，工具调用成功',
  { skip: !HAS_OPENSSL },
  async () => {
    const pems = createTestCert('DNS:mcp-ws.example.test');
    const state: WsState = { hits: 0, hosts: [], sni: [] };
    const server = await startWss(state, pems);
    const lookup = makeLookup({
      'mcp-ws.example.test': [{ address: PUBLIC_V4, family: 4 }],
    });
    const recorder = withConnectRecorder({
      mapAddress: (address) => (address === PUBLIC_V4 ? '127.0.0.1' : address),
    });
    const ca = withTlsCa(pems.cert);
    try {
      const upstream = makeUpstream(lookup.lookup);
      const row = wsRow(`wss://mcp-ws.example.test:${server.port}/ws`, false);
      const listed = await upstream.fetchUpstreamTools(row);
      assert.deepEqual(
        listed.tools.map((tool) => tool.name),
        ['echo'],
      );
      const called = (await upstream.callUpstreamTool(row, 'echo', {
        text: 'secure',
      })) as { content: Array<{ text: string }> };
      assert.equal(called.content[0].text, 'ok:secure');
      assert.equal(state.hits, 2, 'initialize + tools/call 各一次连接');
      assert.deepEqual(state.hosts, [
        `mcp-ws.example.test:${server.port}`,
        `mcp-ws.example.test:${server.port}`,
      ]);
      assert.ok(state.sni.includes('mcp-ws.example.test'));
      assert.equal(lookup.calls.filter((host) => host === 'mcp-ws.example.test').length, 2);
      assert.ok(recorder.records.length >= 2);
      for (const record of recorder.records) {
        assert.equal(record.host, 'mcp-ws.example.test');
        assert.deepEqual(record.addresses, [PUBLIC_V4], '连接必须只使用校验阶段固定 IP');
      }
    } finally {
      ca.restore();
      recorder.restore();
      pems.cleanup();
      await server.close();
    }
  },
);

test('wss 证书校验保持开启：主机名不匹配失败', { skip: !HAS_OPENSSL }, async () => {
  const pems = createTestCert('DNS:other.example.test');
  const state: WsState = { hits: 0, hosts: [], sni: [] };
  const server = await startWss(state, pems);
  const lookup = makeLookup({
    'mcp-ws.example.test': [{ address: PUBLIC_V4, family: 4 }],
  });
  const recorder = withConnectRecorder({
    mapAddress: (address) => (address === PUBLIC_V4 ? '127.0.0.1' : address),
  });
  const ca = withTlsCa(pems.cert);
  try {
    const upstream = makeUpstream(lookup.lookup);
    const row = wsRow(`wss://mcp-ws.example.test:${server.port}/ws`, false);
    const outcome = await upstream.checkUpstream(row);
    assert.equal(outcome.status, 'bad');
    assert.equal(outcome.errorCode, 'upstream_unavailable');
    assert.equal(state.hits, 0, '证书主机名不匹配不得完成握手');
  } finally {
    ca.restore();
    recorder.restore();
    pems.cleanup();
    await server.close();
  }
});

test(
  'wss 证书校验保持开启：主机名匹配但未受信自签 CA 被拒，0 次握手',
  { skip: !HAS_OPENSSL },
  async () => {
    const pems = createTestCert('DNS:untrusted.example.test');
    const state: WsState = { hits: 0, hosts: [], sni: [] };
    const server = await startWss(state, pems);
    const lookup = makeLookup({
      'untrusted.example.test': [{ address: PUBLIC_V4, family: 4 }],
    });
    const recorder = withConnectRecorder({
      mapAddress: (address) => (address === PUBLIC_V4 ? '127.0.0.1' : address),
    });
    try {
      const upstream = makeUpstream(lookup.lookup);
      const row = wsRow(`wss://untrusted.example.test:${server.port}/ws`, false);
      const outcome = await upstream.checkUpstream(row);
      assert.equal(outcome.status, 'bad');
      assert.equal(outcome.errorCode, 'upstream_unavailable');
      assert.equal(state.hits, 0, '未受信证书不得完成 TLS 握手/WS upgrade');
      assert.equal(JSON.stringify(outcome).includes('untrusted.example.test'), false);
      assert.equal(JSON.stringify(outcome).includes(PUBLIC_V4), false);
    } finally {
      recorder.restore();
      pems.cleanup();
      await server.close();
    }
  },
);

test('ws 重绑定负向：DNS 校验后翻转私网，不连接回环且错误不泄漏目标', async () => {
  const state: WsState = { hits: 0, hosts: [], sni: [] };
  const server = await startPlainWs(state);
  let calls = 0;
  const lookup = async () => {
    calls += 1;
    const address = calls === 1 ? PUBLIC_V4 : '127.0.0.1';
    return [{ address, family: 4 }];
  };
  // 把已校验公网 IP 改写到无服务的回环地址 127.0.0.2（不产生真实外联）；
  // 若实现二次解析并连接到翻转后的 127.0.0.1，本地服务会收到连接。
  const recorder = withConnectRecorder({
    mapAddress: (address) => (address === PUBLIC_V4 ? '127.0.0.2' : address),
  });
  try {
    const upstream = makeUpstream(lookup);
    const row = wsRow(`ws://rebind.example.test:${server.port}/ws`, false, 1);
    const outcome = await upstream.checkUpstream(row);
    assert.notEqual(outcome.status, 'on');
    assert.ok(['upstream_timeout', 'upstream_unavailable'].includes(String(outcome.errorCode)));
    assert.equal(state.hits, 0, '绝不连接翻转后的回环地址');
    assert.equal(calls, 1, '校验后不再二次解析域名');
    assert.ok(recorder.records.length >= 1);
    for (const record of recorder.records) {
      assert.deepEqual(record.addresses, [PUBLIC_V4], '只使用已校验公网 IP');
    }
    const text = JSON.stringify(outcome);
    assert.equal(text.includes('rebind.example.test'), false);
    assert.equal(text.includes(PUBLIC_V4), false);
    assert.equal(text.includes('127.0.0.1'), false);
  } finally {
    recorder.restore();
    await server.close();
  }
});

test('ws 初始解析私网：allowPrivate=false 拒绝且 0 连接', async () => {
  const state: WsState = { hits: 0, hosts: [], sni: [] };
  const server = await startPlainWs(state);
  const lookup = makeLookup({ 'private.example.test': [{ address: '127.0.0.1', family: 4 }] });
  try {
    const upstream = makeUpstream(lookup.lookup);
    const row = wsRow(`ws://private.example.test:${server.port}/ws`, false);
    const outcome = await upstream.checkUpstream(row);
    assert.equal(outcome.status, 'bad');
    assert.equal(outcome.errorCode, 'upstream_unavailable');
    assert.equal(state.hits, 0);
    assert.equal(JSON.stringify(outcome).includes('private.example.test'), false);
  } finally {
    await server.close();
  }
});

test('allowPrivate=true：回环 ws 仍可连接（语义不弱化）', async () => {
  const state: WsState = { hits: 0, hosts: [], sni: [] };
  const server = await startPlainWs(state);
  try {
    const upstream = makeUpstream();
    const row = wsRow(`ws://127.0.0.1:${server.port}/ws`, true);
    const listed = await upstream.fetchUpstreamTools(row);
    assert.deepEqual(
      listed.tools.map((tool) => tool.name),
      ['echo'],
    );
    assert.equal(state.hits, 1);
  } finally {
    await server.close();
  }
});

test('IPv6：固定已校验 IPv6 地址连接本地 ::1 上游', { skip: !HAS_OPENSSL }, async () => {
  const pems = createTestCert('DNS:mcp-ws6.example.test');
  const state: WsState = { hits: 0, hosts: [], sni: [] };
  let server: Awaited<ReturnType<typeof startWss>>;
  try {
    const httpsServer = https.createServer(pems, (_req, res) => res.writeHead(426).end());
    attachWs(httpsServer, state);
    await new Promise<void>((resolve, reject) => {
      httpsServer.once('error', reject);
      httpsServer.listen(0, '::1', resolve);
    });
    const port = (httpsServer.address() as AddressInfo).port;
    server = {
      port,
      close: () =>
        new Promise<void>((resolve) => {
          httpsServer.closeAllConnections?.();
          httpsServer.close(() => resolve());
        }),
    };
    const lookup = makeLookup({
      'mcp-ws6.example.test': [{ address: PUBLIC_V6, family: 6 }],
    });
    const recorder = withConnectRecorder({
      mapAddress: (address) => (address === PUBLIC_V6 ? '::1' : address),
    });
    const ca = withTlsCa(pems.cert);
    try {
      const upstream = makeUpstream(lookup.lookup);
      const row = wsRow(`wss://mcp-ws6.example.test:${port}/ws`, false);
      const listed = await upstream.fetchUpstreamTools(row);
      assert.deepEqual(
        listed.tools.map((tool) => tool.name),
        ['echo'],
      );
      assert.equal(recorder.records[0].addresses[0], PUBLIC_V6);
      assert.ok(state.hosts[0].startsWith('mcp-ws6.example.test:'));
    } finally {
      ca.restore();
      recorder.restore();
    }
  } catch (err) {
    if (
      (err as { code?: string }).code === 'EADDRNOTAVAIL' ||
      (err as { code?: string }).code === 'EAFNOSUPPORT'
    ) {
      return;
    }
    throw err;
  } finally {
    pems.cleanup();
    if (server!) await server.close();
  }
});
