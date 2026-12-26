/**
 * 测试用 MCP WebSocket 上游（手写最小 RFC6455 握手与文本帧）。
 *
 * 用法：node mcp-mock-ws.ts <port>
 * 仅用于测试，不写入仓库 data/。
 */
import crypto from 'node:crypto';
import http from 'node:http';

interface RpcParams {
  name?: string;
  arguments?: Record<string, unknown>;
}

interface RpcMessage {
  id?: string | number | null;
  method?: string;
  params?: RpcParams;
}

interface DecodedFrame {
  opcode: number;
  payload: Buffer;
}

interface DecodedFrames {
  frames: DecodedFrame[];
  rest: Buffer;
}

const port = Number(process.argv[2] || 19002);
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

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
];

function encodeFrame(text: unknown, opcode: number = 0x1): Buffer {
  const payload = Buffer.from(String(text), 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[1] = payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, payload]);
}

function decodeFrames(buffer: Buffer): DecodedFrames {
  const frames: DecodedFrame[] = [];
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
    let mask = null;
    if (masked) {
      if (cursor + 4 > buffer.length) break;
      mask = buffer.subarray(cursor, cursor + 4);
      cursor += 4;
    }
    if (cursor + length > buffer.length) break;
    const payload = Buffer.from(buffer.subarray(cursor, cursor + length));
    if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
    frames.push({ opcode, payload });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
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
        serverInfo: { name: 'mock-ws', version: '1.0.0' },
      },
    };
  }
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

const server = http.createServer((req, res) => {
  res.writeHead(426).end('websocket only');
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + GUID)
    .digest('base64');
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  let buffer: Buffer = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    const { frames, rest } = decodeFrames(buffer);
    buffer = rest;
    for (const frame of frames) {
      if (frame.opcode === 0x8) {
        socket.end(encodeFrame('', 0x8));
        return;
      }
      if (frame.opcode === 0x9) {
        socket.write(encodeFrame(frame.payload.toString('utf8'), 0xa));
        continue;
      }
      if (frame.opcode !== 0x1) continue;
      let message;
      try {
        message = JSON.parse(frame.payload.toString('utf8'));
      } catch {
        socket.write(encodeFrame('not-json', 0x1));
        continue;
      }
      if (message.method === 'notifications/initialized') continue;
      if (message.id === undefined) continue;
      socket.write(encodeFrame(JSON.stringify(rpc(message)), 0x1));
    }
  });
  socket.on('error', () => {});
});

server.listen(port, '127.0.0.1', () => {
  console.log(`mcp mock ws on ${port}`);
});

// 兜底自毁：测试进程被强杀时 after() 不会执行，孤儿夹具需自行退出
// （ppid=1 即父已死；max-life 防其他形式的永久常驻）。
const MOCK_MAX_LIFE_MS = 30 * 60 * 1000;
const MOCK_STARTED_AT = Date.now();
setInterval(() => {
  if (process.ppid === 1 || Date.now() - MOCK_STARTED_AT > MOCK_MAX_LIFE_MS) process.exit(0);
}, 5000).unref?.();
