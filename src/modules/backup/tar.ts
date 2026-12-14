/* 最小 ustar + gzip 打包（仅普通文件）：备份下载用，无外部依赖。 */
import { gzipSync } from 'node:zlib';

export type TarEntryInput = {
  name: string;
  data: Buffer | string;
  mode?: number;
  mtime?: number;
};
export type TarEntry = {
  name: string;
  size: number;
  chunks: AsyncIterable<Buffer>;
};
export type TarStreamOptions = {
  allowedNames?: readonly string[] | null;
  maxTotalBytes?: number;
  onEntry?: (entry: TarEntry) => void | Promise<void>;
};
export type TarEntriesOptions = {
  allowedNames?: readonly string[] | null;
  maxEntryBytes?: number;
};

const BLOCK = 512;

function writeOctal(buffer: Buffer, value: number, offset: number, length: number): void {
  const text = Math.max(0, Math.floor(value))
    .toString(8)
    .padStart(length - 1, '0');
  buffer.write(`${text}\0`, offset, length, 'ascii');
}

function header(name: unknown, size: number, mode: number, mtime: number): Buffer {
  const buffer = Buffer.alloc(BLOCK);
  const encoded = Buffer.from(String(name), 'utf8');
  if (encoded.length > 100) throw new Error('归档文件名过长');
  encoded.copy(buffer, 0);
  writeOctal(buffer, mode, 100, 8);
  writeOctal(buffer, 0, 108, 8);
  writeOctal(buffer, 0, 116, 8);
  writeOctal(buffer, size, 124, 12);
  writeOctal(buffer, mtime, 136, 12);
  buffer.fill(0x20, 148, 156);
  buffer.write('0', 156, 1, 'ascii');
  buffer.write('ustar\0', 257, 6, 'ascii');
  buffer.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of buffer) sum += byte;
  buffer.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return buffer;
}

/**
 * entries: [{ name, data: Buffer, mode?: number, mtime?: number }]
 * 返回 gzip 压缩后的 tar Buffer（ustar，文件权限默认 0600）。
 */
export function createTarGz(
  entries: unknown,
  { mtime = Math.floor(Date.now() / 1000) }: { mtime?: number } = {},
): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries as TarEntryInput[]) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '');
    parts.push(header(entry.name, data.length, entry.mode ?? 0o600, entry.mtime ?? mtime));
    parts.push(data);
    const padding = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (padding) parts.push(Buffer.alloc(padding));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(parts), { level: 6 });
}

/* ------------------------------------------------------------------------- *
 * 流式读取（解密 CLI 用）：只接受普通文件、固定白名单条目、拒绝绝对路径/
 * `..`/反斜杠/符号链接/目录/额外条目，并限制总解压体积防压缩炸弹。
 * ------------------------------------------------------------------------- */

export class TarArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TarArchiveError';
  }
}

class ChunkReader {
  declare iterator: AsyncIterator<Buffer>;
  declare buffer: Buffer;
  declare done: boolean;

  constructor(iterator: AsyncIterator<Buffer>) {
    this.iterator = iterator;
    this.buffer = Buffer.alloc(0);
    this.done = false;
  }

  async fill(min: number): Promise<number> {
    while (this.buffer.length < min && !this.done) {
      const next = await this.iterator.next();
      if (next.done) {
        this.done = true;
        break;
      }
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    }
    return this.buffer.length;
  }

  async readExact(size: number): Promise<Buffer | null> {
    const available = await this.fill(size);
    if (available < size) return null;
    const value = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return value;
  }

  async readSome(max: number): Promise<Buffer | null> {
    if (this.buffer.length === 0) {
      const next = await this.iterator.next();
      if (next.done) return null;
      this.buffer = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
    }
    const size = Math.min(max, this.buffer.length);
    const value = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return value;
  }
}

function parseOctal(buffer: Buffer): number {
  const text = buffer.toString('ascii').replace(/\0.*$/, '').trim();
  if (text === '') return 0;
  if (!/^[0-7]+$/.test(text)) throw new TarArchiveError('归档头字段非法');
  return Number.parseInt(text, 8);
}

function verifyChecksum(block: Buffer): void {
  const expected = parseOctal(block.subarray(148, 156));
  let sum = 0;
  for (let index = 0; index < block.length; index += 1) {
    sum += index >= 148 && index < 156 ? 0x20 : block[index];
  }
  if (sum !== expected) throw new TarArchiveError('归档校验和失败');
}

function readName(block: Buffer): string {
  const name = block.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
  const prefix = block.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
  if (prefix) throw new TarArchiveError('不接受 ustar 前缀扩展');
  if (!name) throw new TarArchiveError('归档条目名为空');
  if (name.includes('\\') || name.includes('\0')) throw new TarArchiveError('归档条目名非法');
  if (name.startsWith('/') || name.split('/').some((part) => part === '..' || part === '.')) {
    throw new TarArchiveError('归档条目路径非法');
  }
  if (name.includes('/')) throw new TarArchiveError('归档只允许单层文件');
  return name;
}

/**
 * 流式解析 tar.gz（gzip 解压后的 tar 字节流）。
 * onEntry({name, size, chunks})：必须在回调内消费完全部 chunks。
 */
export async function readTarGzStream(
  stream: AsyncIterable<Buffer>,
  { allowedNames = null, maxTotalBytes = 4 * 1024 * 1024 * 1024, onEntry }: TarStreamOptions = {},
): Promise<void> {
  if (typeof onEntry !== 'function') throw new TarArchiveError('缺少条目处理函数');
  const allowed = allowedNames ? new Set(allowedNames) : null;
  const reader = new ChunkReader(stream[Symbol.asyncIterator]());
  let total = 0;
  let count = 0;
  for (;;) {
    const block = await reader.readExact(BLOCK);
    if (!block) {
      if (count === 0) throw new TarArchiveError('归档为空');
      break;
    }
    if (block.every((byte) => byte === 0)) break;
    verifyChecksum(block);
    const name = readName(block);
    const typeflag = block.subarray(156, 157).toString('ascii');
    if (typeflag !== '0' && typeflag !== '\0' && typeflag !== '') {
      throw new TarArchiveError('归档只允许普通文件');
    }
    if (allowed && !allowed.has(name)) throw new TarArchiveError('归档包含不允许的条目');
    const size = parseOctal(block.subarray(124, 136));
    total += size;
    if (total > maxTotalBytes) throw new TarArchiveError('归档解压体积超限');
    count += 1;
    let remaining = size;
    const chunks = {
      [Symbol.asyncIterator](): AsyncIterator<Buffer> {
        return {
          async next(): Promise<IteratorResult<Buffer>> {
            if (remaining <= 0) return { done: true, value: undefined };
            const chunk = await reader.readSome(Math.min(64 * 1024, remaining));
            if (!chunk) throw new TarArchiveError('归档条目被截断');
            remaining -= chunk.length;
            return { done: false, value: chunk };
          },
        };
      },
    };
    await onEntry({ name, size, chunks });
    while (remaining > 0) {
      const chunk = await reader.readSome(Math.min(64 * 1024, remaining));
      if (!chunk) throw new TarArchiveError('归档条目被截断');
      remaining -= chunk.length;
    }
    const padding = (BLOCK - (size % BLOCK)) % BLOCK;
    if (padding) await reader.readExact(padding);
  }
}

/** 便利封装：把 tar.gz 字节流收集为 Map<string, Buffer>（仅测试/小包使用）。 */
export async function readTarGzEntries(
  stream: AsyncIterable<Buffer>,
  { allowedNames = null, maxEntryBytes = 64 * 1024 * 1024 }: TarEntriesOptions = {},
): Promise<Map<string, Buffer>> {
  const entries = new Map<string, Buffer>();
  let total = 0;
  await readTarGzStream(stream, {
    allowedNames,
    maxTotalBytes: maxEntryBytes * 8,
    async onEntry({ name, size, chunks }) {
      if (size > maxEntryBytes) throw new TarArchiveError('归档条目过大');
      const parts: Buffer[] = [];
      for await (const chunk of chunks) {
        total += chunk.length;
        if (total > maxEntryBytes * 8) throw new TarArchiveError('归档解压体积超限');
        parts.push(chunk);
      }
      entries.set(name, Buffer.concat(parts));
    },
  });
  return entries;
}
