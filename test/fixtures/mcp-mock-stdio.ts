#!/usr/bin/env node
/**
 * 测试用 MCP stdio 上游（newline-delimited JSON-RPC）。
 *
 * 用法：node mcp-mock-stdio.ts <mode>
 * mode:
 * - normal     echo / sum / cwd
 * - env        env 工具返回白名单环境变量
 * - huge       huge 工具输出 >1 MB 单行
 * - sleep      slow 工具永不返回（用于超时）
 * - ignore     slow 工具永不返回且忽略 SIGTERM（用于 SIGKILL 升级）
 *
 * 仅用于测试，不写入仓库 data/。
 */
interface JsonRpcParams {
  name?: string;
  arguments?: Record<string, unknown>;
}

interface JsonRpcMessage {
  id?: string | number | null;
  method?: string;
  params?: JsonRpcParams;
}

const mode = process.argv[2] || 'normal';
if (mode === 'ignore') {
  process.on('SIGTERM', () => {
    /* 故意忽略，验证 2s 后 SIGKILL */
  });
}

const TOOLS = [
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
  { name: 'cwd', description: 'Current cwd', inputSchema: { type: 'object', properties: {} } },
  { name: 'env', description: 'Environment', inputSchema: { type: 'object', properties: {} } },
  { name: 'huge', description: 'Huge output', inputSchema: { type: 'object', properties: {} } },
  { name: 'slow', description: 'Never returns', inputSchema: { type: 'object', properties: {} } },
];

function write(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handle(message: JsonRpcMessage): void {
  const { id, method, params } = message;
  if (method === 'initialize') {
    writeInitialize(id);
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'tools/list') {
    writeToolsList(id);
    return;
  }
  if (method === 'tools/call') {
    handleToolCall(id, params);
    return;
  }
  write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
}

function writeInitialize(id: string | number | null | undefined): void {
  write({
    jsonrpc: '2.0',
    id,
    result: {
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'mock-stdio', version: '1.0.0' },
    },
  });
}

function writeToolsList(id: string | number | null | undefined): void {
  write({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
}

function handleToolCall(id: string | number | null | undefined, params?: JsonRpcParams): void {
  const name = params?.name;
  const args: Record<string, unknown> = params?.arguments || {};
  if (name === 'slow') return; // 永不返回
  if (name === 'huge') {
    write({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: 'x'.repeat(1024 * 1024 + 64) }] },
    });
    return;
  }
  if (name === 'cwd') {
    write({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: process.cwd() }] },
    });
    return;
  }
  if (name === 'env') {
    write({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: JSON.stringify(process.env) }] },
    });
    return;
  }
  if (name === 'echo') {
    write({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: String(args.text ?? '') }] },
    });
    return;
  }
  if (name === 'sum') {
    write({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: String(Number(args.a || 0) + Number(args.b || 0)) }],
      },
    });
    return;
  }
  write({
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text: `called:${name}` }] },
  });
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf('\n');
  while (index !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\n');
    if (!line) continue;
    try {
      handle(JSON.parse(line));
    } catch {
      /* 忽略坏行 */
    }
  }
});
process.stdin.on('end', () => process.exit(0));
