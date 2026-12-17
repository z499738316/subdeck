/*
 * A12：MCP 上游 SSE 分块解析——LF/CRLF/CR 混合换行、分隔符跨块、多行 data、EOF 尾块 flush、
 * id/控制字符与超大事件回归。全部使用内存分块流，无真实网络。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpUpstream } from '../src/modules/b5b/mcp/upstream/index.js';
import { SseSession } from '../src/modules/b5b/mcp/upstream/session-sse.js';
import { parseSseBlock, sseEvents } from '../src/modules/b5b/mcp/upstream/messages.js';
import type { McpConfig, McpUpstreamRow } from '../src/modules/b5b/mcp/config.js';

const encoder = new TextEncoder();
const TOOLS_RESULT = {
  tools: [
    { name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: {} } },
    { name: 'sum', description: 'sum', inputSchema: { type: 'object', properties: {} } },
  ],
};

function header(name: string, value: string) {
  return { get: (key: string) => (key.toLowerCase() === name ? value : null) };
}

function rowConfig(url = 'http://127.0.0.1:9/sse'): McpUpstreamRow {
  const config: McpConfig = {
    command: '',
    args: [],
    url,
    env: [],
    headers: [],
    allowPrivate: true,
    cwd: '',
    timeout: 5,
  };
  return { transport: 'sse', config };
}

type PostPlan = {
  chunks: string[];
  close?: boolean;
};

interface PostMessage {
  id?: number;
  method: string;
}

function createChunkedUpstream({
  initial = ['event: endpoint\ndata: /messages\n\n'],
  plan,
}: {
  initial?: string[];
  plan: (message: PostMessage, index: number) => PostPlan;
}) {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let postIndex = 0;
  const openStream = () =>
    new ReadableStream<Uint8Array>({
      start(ctrl) {
        controller = ctrl;
        for (const chunk of initial) ctrl.enqueue(encoder.encode(chunk));
      },
    });
  const fetchImpl = async (_url: unknown, init: unknown) => {
    const options = init as { method?: string; body?: string } | undefined;
    const method = String(options?.method || 'GET').toUpperCase();
    if (method === 'GET') {
      return {
        status: 200,
        headers: header('content-type', 'text/event-stream'),
        body: openStream(),
      };
    }
    const message = JSON.parse(String(options?.body || '{}')) as PostMessage;
    if (!message.method || message.method.startsWith('notifications/')) {
      return { status: 202, headers: header('content-type', 'text/plain'), body: null };
    }
    const next = plan(message, postIndex);
    postIndex += 1;
    for (const chunk of next.chunks) controller?.enqueue(encoder.encode(chunk));
    if (next.close) controller?.close();
    return { status: 202, headers: header('content-type', 'text/plain'), body: null };
  };
  return createMcpUpstream({
    fetchImpl: fetchImpl as never,
    MCP_INIT_TIMEOUT_MS: 1500,
    MCP_SSE_ENDPOINT_WAIT_MS: 500,
    MCP_SSE_RECONNECT_BACKOFF_MS: 1,
  });
}

function responseEvent(id: number, result: unknown, lineSep: string, sep: string) {
  const json = JSON.stringify({ jsonrpc: '2.0', id, result });
  return `event: message${lineSep}data: ${json}${lineSep}${sep}`;
}

test('CRLF / CR / 混合换行与分隔符跨块：事件按顺序恰好派发一次', async () => {
  const variants: Array<{ lines: string; sep: string }> = [
    { lines: '\r\n', sep: '\r\n' },
    { lines: '\n', sep: '\n' },
    { lines: '\r', sep: '\r' },
    { lines: '\r\n', sep: '\n' },
  ];
  for (const variant of variants) {
    const upstream = createChunkedUpstream({
      plan: (message) => {
        if (message.method === 'initialize') {
          return {
            chunks: [
              responseEvent(
                Number(message.id),
                {
                  protocolVersion: '2025-06-18',
                  capabilities: { tools: {} },
                  serverInfo: { name: 'chunk', version: '1' },
                },
                variant.lines,
                variant.sep,
              ),
            ],
          };
        }
        const raw = responseEvent(Number(message.id), TOOLS_RESULT, variant.lines, variant.sep);
        // 每个字节都拆块：覆盖 \r\n 被切开、\n\n 被切开、UTF-8 跨块。
        return { chunks: Array.from(raw).map((ch) => ch) };
      },
    });
    const listed = await upstream.fetchUpstreamTools(rowConfig());
    assert.deepEqual(
      listed.tools.map((tool) => tool.name),
      ['echo', 'sum'],
      JSON.stringify(variant),
    );
  }
});

test('混合换行分隔（\\r\\n 与 \\n 混用）与多行 data 拼接', async () => {
  const upstream = createChunkedUpstream({
    plan: (message) => {
      if (message.method === 'initialize') {
        const json = JSON.stringify({
          jsonrpc: '2.0',
          id: Number(message.id),
          result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: {} },
        });
        return { chunks: [`event: message\r\ndata: ${json}\r\n\r\n`] };
      }
      return {
        chunks: [
          'event: message\r\n',
          'data: {"jsonrpc":"2.0",\r\n',
          `data: "id":${Number(message.id)},"result":{"tools":[`,
          '{"name":"echo","inputSchema":{"type":"object"}}]}}\r\n',
          '\n',
        ],
      };
    },
  });
  const listed = await upstream.fetchUpstreamTools(rowConfig());
  assert.deepEqual(
    listed.tools.map((tool) => tool.name),
    ['echo'],
  );
});

test('未知 event 类型忽略：不派发 JSON-RPC 响应，随后 message 事件正常生效', async () => {
  const upstream = createChunkedUpstream({
    plan: (message) => {
      if (message.method === 'initialize') {
        const json = JSON.stringify({
          jsonrpc: '2.0',
          id: Number(message.id),
          result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: {} },
        });
        return { chunks: [`event: message\ndata: ${json}\n\n`] };
      }
      const ignored = JSON.stringify({
        jsonrpc: '2.0',
        id: Number(message.id),
        result: { tools: [{ name: 'ignored-tool', inputSchema: { type: 'object' } }] },
      });
      return {
        chunks: [
          `event: custom\ndata: ${ignored}\n\n`,
          responseEvent(Number(message.id), TOOLS_RESULT, '\r\n', '\n'),
        ],
      };
    },
  });
  const listed = await upstream.fetchUpstreamTools(rowConfig());
  assert.deepEqual(
    listed.tools.map((tool) => tool.name),
    ['echo', 'sum'],
  );
});

test('EOF 尾块 flush：响应无结尾空行且流结束仍完成挂起请求', async () => {
  const upstream = createChunkedUpstream({
    plan: (message) => {
      if (message.method === 'initialize') {
        const json = JSON.stringify({
          jsonrpc: '2.0',
          id: Number(message.id),
          result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: {} },
        });
        return { chunks: [`data: ${json}\r\n\r\n`] };
      }
      const json = JSON.stringify({
        jsonrpc: '2.0',
        id: Number(message.id),
        result: { content: [{ type: 'text', text: 'tail-ok' }] },
      });
      return { chunks: [`event: message\r\ndata: ${json}\r\n`], close: true };
    },
  });
  const result = (await upstream.callUpstreamTool(rowConfig(), 'echo', {})) as {
    content: Array<{ text: string }>;
  };
  assert.equal(result.content[0].text, 'tail-ok');
});

test('事件 id 去控制字符/限长；parseSseBlock 保留 event/id 与多行 data', async () => {
  const parsed = parseSseBlock(
    'event: custom\r\nid: evt-1\n data: ignored\ndata: line1\rdata: line2',
  );
  assert.equal(parsed.event, 'custom');
  assert.equal(parsed.id, 'evt-1');
  assert.equal(parsed.data, 'line1\nline2');
  const events = sseEvents('event: a\r\ndata: one\r\rdata: two\r\n\r\n');
  assert.deepEqual(events, [
    { event: 'a', data: 'one' },
    { event: 'message', data: 'two' },
  ]);

  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
      ctrl.enqueue(encoder.encode('event: endpoint\ndata: /messages\n\n'));
      ctrl.enqueue(encoder.encode('id: good-id\ndata: {}\n\n'));
      ctrl.enqueue(encoder.encode('id: bad\u0000id\ndata: {}\n\n'));
    },
  });
  const deps = {
    fetchImpl: async () => ({
      status: 200,
      headers: header('content-type', 'text/event-stream'),
      body: stream,
    }),
    now: Date.now,
    MCP_UPSTREAM_SSE_EVENT_LIMIT: 1024 * 1024,
    MCP_UPSTREAM_BODY_LIMIT: 4 * 1024 * 1024,
    MCP_PROTOCOL_VERSION: '2025-06-18',
    MCP_SERVER_VERSION: '0.0.0',
    MCP_INIT_TIMEOUT_MS: 500,
    MCP_SSE_MAX_RECONNECTS: 0,
    MCP_SSE_RECONNECT_BACKOFF_MS: 1,
    MCP_SSE_ENDPOINT_WAIT_MS: 500,
  };
  const config: McpConfig = {
    command: '',
    args: [],
    url: 'http://127.0.0.1:9/sse',
    env: [],
    headers: [],
    allowPrivate: true,
    cwd: '',
    timeout: 5,
  };
  const session = new SseSession(deps as never, config.url, config, 500);
  await session.openStream(400);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(session.lastEventId, 'good-id', '控制字符 id 不得覆盖 lastEventId');
  void controller;
  session.close();
});

test('CRLF 超大事件仍按超限中止（upstream_response_too_large）', async () => {
  const big = 'x'.repeat(1024 * 1024 + 10);
  const upstream = createChunkedUpstream({
    plan: (message) => {
      if (message.method === 'initialize') {
        const json = JSON.stringify({
          jsonrpc: '2.0',
          id: Number(message.id),
          result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: {} },
        });
        return { chunks: [`data: ${json}\r\n\r\n`] };
      }
      return { chunks: [`data: ${big}\r\n\r\n`] };
    },
  });
  const outcome = await upstream.checkUpstream(rowConfig());
  assert.notEqual(outcome.status, 'on');
  assert.equal(outcome.errorCode, 'upstream_response_too_large');
});
