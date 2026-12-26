/**
 * 测试用 MCP 上游（http / sse）。
 *
 * 用法：node mcp-mock-http.ts <port> <mode> [toolCount] [slowMs]
 * - mode=http：Streamable HTTP（POST /mcp）
 * - mode=sse：HTTP+SSE（GET /sse 下发 endpoint，POST /messages 收消息）
 *
 * 仅用于测试，不写入仓库 data/。
 */
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';

interface MockTool {
  name: string;
  description: string;
  inputSchema: { type: string; properties: Record<string, unknown> };
}

interface RpcParams {
  name?: string;
  arguments?: Record<string, unknown>;
}

interface RpcMessage {
  id?: string | number | null;
  method?: string;
  params?: RpcParams;
}

const port = Number(process.argv[2] || 19001);
const mode = process.argv[3] || 'http';
const toolCount = Number(process.argv[4] || 2);
const slowMs = Number(process.argv[5] || 0);

const TOOLS: MockTool[] = [
  {
    name: 'echo',
    description: 'Echo text',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  },
  {
    name: 'sum',
    description: 'Sum two integers',
    inputSchema: {
      type: 'object',
      properties: { a: { type: 'integer' }, b: { type: 'integer' } },
    },
  },
];
for (let index = TOOLS.length; index < toolCount; index += 1) {
  TOOLS.push({
    name: `tool_${index}`,
    description: `Tool ${index}`,
    inputSchema: { type: 'object', properties: {} },
  });
}

function rpc(message: RpcMessage) {
  const { id, method, params } = message;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-http', version: '1.0.0' },
      },
    };
  }
  if (method === 'notifications/initialized') return null;
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }
  if (method === 'tools/call') {
    const name = params?.name;
    const args: Record<string, unknown> = params?.arguments || {};
    if (name === 'echo') {
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: String(args.text ?? '') }] },
      };
    }
    if (name === 'sum') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: String(Number(args.a || 0) + Number(args.b || 0)) }],
        },
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: `called:${name}` }] },
    };
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
}

/** HTTP+SSE：session -> res；POST 收到的结果写回对应事件流。 */
const streams = new Map<string, ServerResponse>();

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && mode === 'sse' && req.url?.startsWith('/sse')) {
    handleSseStream(req, res);
    return;
  }

  if (req.method === 'POST') {
    await handlePostRequest(req, res);
    return;
  }

  res.writeHead(405).end();
});

function handleSseStream(req: IncomingMessage, res: ServerResponse): void {
  const session = `s${Date.now()}${Math.random().toString(16).slice(2)}`;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
  });
  streams.set(session, res);
  res.write(`event: endpoint\ndata: /messages?session=${session}\n\n`);
  const timer = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(timer);
    }
  }, 5000);
  timer.unref?.();
  req.on('close', () => {
    clearInterval(timer);
    streams.delete(session);
  });
}

async function handlePostRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body = '';
  for await (const chunk of req) body += chunk;
  let message;
  try {
    message = JSON.parse(body);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse' } }),
    );
    return;
  }
  if (mode === 'sse') {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const session = url.searchParams.get('session');
    const stream = session === null ? undefined : streams.get(session);
    if (!stream) {
      res.writeHead(404).end();
      return;
    }
    const response = rpc(message);
    res.writeHead(202).end();
    if (response) stream.write(`event: message\ndata: ${JSON.stringify(response)}\n\n`);
    return;
  }
  if (slowMs && (message.method === 'tools/call' || message.method === 'tools/list')) {
    await new Promise((resolve) => setTimeout(resolve, slowMs));
  }
  const response = rpc(message);
  if (!response) {
    res.writeHead(202).end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Mcp-Session-Id': 'mock-session',
  });
  res.end(JSON.stringify(response));
}

server.listen(port, '127.0.0.1', () => {
  console.log(`mcp mock ${mode} on ${port}`);
});

// 兜底自毁：测试进程被强杀时 after() 不会执行，孤儿夹具需自行退出
// （ppid=1 即父已死；max-life 防其他形式的永久常驻）。
const MOCK_MAX_LIFE_MS = 30 * 60 * 1000;
const MOCK_STARTED_AT = Date.now();
setInterval(() => {
  if (process.ppid === 1 || Date.now() - MOCK_STARTED_AT > MOCK_MAX_LIFE_MS) process.exit(0);
}, 5000).unref?.();
