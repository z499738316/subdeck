/*
 * 插件子进程协议解析（fd 3）：
 * `SDP1 <nonce> ok <bytes>\n` + 原始 UTF-8 输出，或 `SDP1 <nonce> fail <category>\n`。
 * 非 nonce 匹配/畸形/超长头/多余字节一律安全失败；输出按 UTF-8 字节硬上限校验。
 */
import { PLUGIN_RUNTIME_OUTPUT_MAX_BYTES } from './types.js';
import type { PluginErrorCategory } from './types.js';

export const MAX_PROTOCOL_HEADER_BYTES = 1024;
const FAIL_CATEGORIES: ReadonlySet<string> = new Set([
  'crash',
  'invalid_output',
  'output_too_large',
  'runner_error',
]);

export type ProtocolHeader =
  | { kind: 'ok'; bytes: number }
  | { kind: 'fail'; category: PluginErrorCategory }
  | { kind: 'error' };

export type ParsedChunk = { outcome?: PluginErrorCategory | { output: string } };

export function parseProtocolHeader(line: string, nonce: string): ProtocolHeader {
  const match = /^SDP1 ([A-Za-z0-9_-]+) (ok|fail) (\S+)$/.exec(line);
  if (!match || match[1] !== nonce) return { kind: 'error' };
  if (match[2] === 'fail') {
    const category = FAIL_CATEGORIES.has(match[3]) ? match[3] : 'runner_error';
    return { kind: 'fail', category: category as PluginErrorCategory };
  }
  if (!/^\d+$/.test(match[3])) return { kind: 'error' };
  const bytes = Number(match[3]);
  if (!Number.isSafeInteger(bytes) || bytes < 0) return { kind: 'error' };
  return { kind: 'ok', bytes };
}

export class PluginProtocolReader {
  private buffer = Buffer.alloc(0);
  private header: ProtocolHeader | null = null;
  private headerLength = 0;

  constructor(private readonly nonce: string) {}

  push(chunk: Buffer): ParsedChunk {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (!this.header) return this.readHeader();
    if (this.header.kind === 'fail') return { outcome: this.header.category };
    return this.readPayload(this.header, this.headerLength);
  }

  private readHeader(): ParsedChunk {
    const newline = this.buffer.indexOf(0x0a);
    if (newline < 0) {
      return this.buffer.length > MAX_PROTOCOL_HEADER_BYTES ? { outcome: 'runner_error' } : {};
    }
    if (newline > MAX_PROTOCOL_HEADER_BYTES) return { outcome: 'runner_error' };
    const parsed = parseProtocolHeader(
      this.buffer.subarray(0, newline).toString('utf8'),
      this.nonce,
    );
    if (parsed.kind === 'error') return { outcome: 'runner_error' };
    if (parsed.kind === 'fail') {
      this.header = parsed;
      return { outcome: parsed.category };
    }
    if (parsed.bytes > PLUGIN_RUNTIME_OUTPUT_MAX_BYTES) return { outcome: 'output_too_large' };
    this.header = parsed;
    this.headerLength = newline + 1;
    return this.readPayload(parsed, this.headerLength);
  }

  private readPayload(header: ProtocolHeader, headerLength: number): ParsedChunk {
    if (header.kind !== 'ok') return {};
    const expected = headerLength + header.bytes;
    if (this.buffer.length < expected) return {};
    if (this.buffer.length > expected) return { outcome: 'runner_error' };
    try {
      const output = new TextDecoder('utf-8', { fatal: true }).decode(
        this.buffer.subarray(headerLength, expected),
      );
      return { outcome: { output } };
    } catch {
      return { outcome: 'invalid_output' };
    }
  }
}
