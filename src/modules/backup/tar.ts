/* 最小 ustar + gzip 打包（仅普通文件）：备份下载与离线恢复用，无外部依赖。 */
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
  maxEntries?: number;
  maxTrailingZeroBytes?: number;
  onEntry?: (entry: TarEntry) => void | Promise<void>;
};
export type TarEntriesOptions = {
  allowedNames?: readonly string[] | null;
  maxEntryBytes?: number;
  maxEntries?: number;
};

export class TarArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TarArchiveError';
  }
}

const BLOCK = 512;
const ENTRY_NAME_MAX_BYTES = 100;
const MAX_OCTAL_11 = 0o77777777777;
const MAX_ID = 0o7777777;
const MAX_MODE = 0o7777;
const MAX_CHECKSUM = 0o777777;
const DEFAULT_MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 64;
const DEFAULT_MAX_TRAILING_ZERO_BYTES = 10240;

function assertEntryName(name: unknown): string {
  if (typeof name !== 'string' || !name) throw new TarArchiveError('归档条目名为空');
  if (name.includes('\0') || name.includes('\\')) throw new TarArchiveError('归档条目名非法');
  // eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new TarArchiveError('归档条目名非法');
  if (Buffer.byteLength(name, 'utf8') > ENTRY_NAME_MAX_BYTES) {
    throw new TarArchiveError('归档文件名过长');
  }
  if (name.startsWith('/') || name.split('/').some((part) => part === '..' || part === '.')) {
    throw new TarArchiveError('归档条目路径非法');
  }
  if (name.includes('/')) throw new TarArchiveError('归档只允许单层文件');
  return name;
}

function encodeOctal(value: number, length: number, label: string): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new TarArchiveError(`${label}非法`);
  const max = 8 ** (length - 1) - 1;
  if (value > max) throw new TarArchiveError(`${label}超出范围`);
  return `${value.toString(8).padStart(length - 1, '0')}\0`;
}

function writeOctal(
  buffer: Buffer,
  value: number,
  offset: number,
  length: number,
  label: string,
): void {
  buffer.write(encodeOctal(value, length, label), offset, length, 'ascii');
}

function header(name: unknown, size: number, mode: number, mtime: number): Buffer {
  const safeName = assertEntryName(name);
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_OCTAL_11) {
    throw new TarArchiveError('归档条目大小非法');
  }
  if (!Number.isSafeInteger(mode) || mode < 0 || mode > MAX_MODE) {
    throw new TarArchiveError('归档条目权限非法');
  }
  if (!Number.isSafeInteger(mtime) || mtime < 0 || mtime > MAX_OCTAL_11) {
    throw new TarArchiveError('归档条目时间非法');
  }
  const buffer = Buffer.alloc(BLOCK);
  Buffer.from(safeName, 'utf8').copy(buffer, 0);
  writeOctal(buffer, mode, 100, 8, '归档条目权限');
  writeOctal(buffer, 0, 108, 8, '归档头字段');
  writeOctal(buffer, 0, 116, 8, '归档头字段');
  writeOctal(buffer, size, 124, 12, '归档条目大小');
  writeOctal(buffer, mtime, 136, 12, '归档条目时间');
  buffer.fill(0x20, 148, 156);
  buffer.write('0', 156, 1, 'ascii');
  buffer.write('ustar\0', 257, 6, 'ascii');
  buffer.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of buffer) sum += byte;
  if (sum > MAX_CHECKSUM) throw new TarArchiveError('归档头校验和溢出');
  buffer.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return buffer;
}

/**
 * entries: [{ name, data: Buffer, mode?: number, mtime?: number }]
 * 返回 gzip 压缩后的 tar Buffer（ustar，文件权限默认 0600）。
 */
export function createTarGz(
  entries: unknown,
  {
    mtime = Math.floor(Date.now() / 1000),
    maxEntries = DEFAULT_MAX_ENTRIES,
  }: { mtime?: number; maxEntries?: number } = {},
): Buffer {
  if (!Array.isArray(entries)) throw new TarArchiveError('归档条目必须是数组');
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new TarArchiveError('归档条目数量上限非法');
  }
  if (entries.length > maxEntries) throw new TarArchiveError('归档条目数量超限');
  if (!Number.isSafeInteger(mtime) || mtime < 0 || mtime > MAX_OCTAL_11) {
    throw new TarArchiveError('归档条目时间非法');
  }
  const seen = new Set<string>();
  const parts: Buffer[] = [];
  for (const raw of entries as TarEntryInput[]) {
    if (!raw || typeof raw !== 'object') throw new TarArchiveError('归档条目非法');
    const name = assertEntryName(raw.name);
    if (seen.has(name)) throw new TarArchiveError('归档包含重复条目');
    seen.add(name);
    const data = Buffer.isBuffer(raw.data) ? raw.data : Buffer.from(String(raw.data ?? ''));
    const mode = raw.mode === undefined ? 0o600 : raw.mode;
    const stamp = raw.mtime === undefined ? mtime : raw.mtime;
    parts.push(header(name, data.length, mode, stamp));
    parts.push(data);
    const padding = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (padding) parts.push(Buffer.alloc(padding));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(parts), { level: 6 });
}

/* ------------------------------------------------------------------------- *
 * 流式读取（解密 CLI 用）：只接受普通文件、固定白名单条目、拒绝绝对路径/
 * `..`/反斜杠/符号链接/目录/PAX/GNU 扩展/重复条目/额外条目，并限制条目数、
 * 声明与真实解压体积、尾部填充，防压缩炸弹。
 * ------------------------------------------------------------------------- */

class ChunkReader {
  declare iterator: AsyncIterator<Buffer>;
  declare buffer: Buffer;
  declare done: boolean;
  declare bytesRead: number;
  declare maxBytes: number;

  constructor(iterator: AsyncIterator<Buffer>, maxBytes: number) {
    this.iterator = iterator;
    this.buffer = Buffer.alloc(0);
    this.done = false;
    this.bytesRead = 0;
    this.maxBytes = maxBytes;
  }

  async nextChunk(): Promise<Buffer | null> {
    if (this.done) return null;
    const next = await this.iterator.next();
    if (next.done) {
      this.done = true;
      return null;
    }
    const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
    this.bytesRead += chunk.length;
    if (this.bytesRead > this.maxBytes) throw new TarArchiveError('归档解压体积超限');
    return chunk;
  }

  async fill(min: number): Promise<number> {
    while (this.buffer.length < min && !this.done) {
      const chunk = await this.nextChunk();
      if (!chunk) break;
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    }
    return this.buffer.length;
  }

  async readExact(size: number): Promise<Buffer | null> {
    const available = await this.fill(size);
    if (available === 0 && this.done) return null;
    if (available < size) throw new TarArchiveError('归档被截断');
    const value = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return value;
  }

  async readSome(max: number): Promise<Buffer | null> {
    if (this.buffer.length === 0) {
      const chunk = await this.nextChunk();
      if (!chunk) return null;
      this.buffer = chunk;
    }
    const size = Math.min(max, this.buffer.length);
    const value = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return value;
  }

  async close(): Promise<void> {
    if (this.done) return;
    this.done = true;
    const ret = this.iterator.return;
    if (typeof ret === 'function') {
      try {
        await ret.call(this.iterator);
      } catch {
        /* 资源关闭失败不覆盖原始解析错误 */
      }
    }
  }
}

function parseOctal(buffer: Buffer): number {
  const text = buffer.toString('ascii').replace(/\0.*$/, '').trim();
  if (text === '') return 0;
  if (!/^[0-7]+$/.test(text)) throw new TarArchiveError('归档头字段非法');
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value)) throw new TarArchiveError('归档头字段非法');
  return value;
}

/**
 * 读取路径数值头字段校验：固定长度内必须有 NUL 终止符且其后全为 NUL，
 * 数字部分只允许 ASCII 空格与八进制数字（沿用 parseOctal 语义），
 * 并按字段语义上限校验溢出（mode ≤0o7777、uid/gid ≤0o7777777、
 * size/mtime ≤0o77777777777）。任何非法均抛固定 TarArchiveError。
 */
function parseOctalField(block: Buffer, offset: number, length: number, max: number): number {
  const field = block.subarray(offset, offset + length);
  if (field.length !== length) throw new TarArchiveError('归档头字段非法');
  const terminator = field.indexOf(0);
  if (terminator < 0) throw new TarArchiveError('归档头字段非法');
  for (let index = terminator + 1; index < length; index += 1) {
    if (field[index] !== 0) throw new TarArchiveError('归档头字段非法');
  }
  for (let index = 0; index < terminator; index += 1) {
    const byte = field[index];
    if (byte !== 0x20 && (byte < 0x30 || byte > 0x37)) {
      throw new TarArchiveError('归档头字段非法');
    }
  }
  const value = parseOctal(field);
  if (!Number.isSafeInteger(value) || value > max) {
    throw new TarArchiveError('归档头字段非法');
  }
  return value;
}

function verifyChecksum(block: Buffer): void {
  const expected = parseOctal(block.subarray(148, 156));
  let sum = 0;
  for (let index = 0; index < block.length; index += 1) {
    sum += index >= 148 && index < 156 ? 0x20 : block[index];
  }
  if (sum !== expected) throw new TarArchiveError('归档校验和失败');
}

function readCStringField(block: Buffer, start: number, length: number): string {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  if (end < 0) return field.toString('utf8');
  const tail = field.subarray(end);
  if (tail.some((byte) => byte !== 0)) throw new TarArchiveError('归档条目名非法');
  return field.subarray(0, end).toString('utf8');
}

function readName(block: Buffer): string {
  const name = readCStringField(block, 0, 100);
  const prefix = block.subarray(345, 500);
  if (prefix.some((byte) => byte !== 0)) throw new TarArchiveError('不接受 ustar 前缀扩展');
  return assertEntryName(name);
}

function isZeroBlock(block: Buffer): boolean {
  return block.every((byte) => byte === 0);
}

interface EntryParseContext {
  allowed: Set<string> | null;
  maxTotalBytes: number;
  maxEntries: number;
  onEntry: (entry: TarEntry) => void | Promise<void>;
}

function assertEntryMeta(
  block: Buffer,
  name: string,
  seen: Set<string>,
  ctx: EntryParseContext,
): number {
  const typeflag = block.subarray(156, 157).toString('ascii');
  if (typeflag !== '0' && typeflag !== '\0' && typeflag !== '') {
    throw new TarArchiveError('归档只允许普通文件');
  }
  parseOctalField(block, 100, 8, MAX_MODE);
  parseOctalField(block, 108, 8, MAX_ID);
  parseOctalField(block, 116, 8, MAX_ID);
  parseOctalField(block, 136, 12, MAX_OCTAL_11);
  if (ctx.allowed && !ctx.allowed.has(name)) throw new TarArchiveError('归档包含不允许的条目');
  if (seen.has(name)) throw new TarArchiveError('归档包含重复条目');
  seen.add(name);
  const size = parseOctalField(block, 124, 12, MAX_OCTAL_11);
  return size;
}

async function consumeEntry(
  reader: ChunkReader,
  name: string,
  size: number,
  onEntry: EntryParseContext['onEntry'],
): Promise<void> {
  let remaining = size;
  const chunks: AsyncIterable<Buffer> = {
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
  if (padding) {
    const pad = await reader.readExact(padding);
    if (!pad) throw new TarArchiveError('归档条目被截断');
  }
}

async function assertZeroTrailer(reader: ChunkReader, maxTrailingZeroBytes: number): Promise<void> {
  let trailing = BLOCK;
  for (;;) {
    const block = await reader.readExact(BLOCK);
    if (!block) break;
    if (!isZeroBlock(block)) throw new TarArchiveError('归档结束后仍有数据');
    trailing += BLOCK;
    if (trailing > maxTrailingZeroBytes) throw new TarArchiveError('归档尾部填充超限');
  }
}

async function parseStream(
  reader: ChunkReader,
  ctx: EntryParseContext & { maxTrailingZeroBytes: number },
): Promise<void> {
  const seen = new Set<string>();
  let total = 0;
  let count = 0;
  for (;;) {
    const block = await reader.readExact(BLOCK);
    if (!block) throw new TarArchiveError(count === 0 ? '归档为空' : '归档缺少结束标记');
    if (isZeroBlock(block)) {
      if (count === 0) throw new TarArchiveError('归档为空');
      break;
    }
    if (count >= ctx.maxEntries) throw new TarArchiveError('归档条目数量超限');
    verifyChecksum(block);
    const name = readName(block);
    const size = assertEntryMeta(block, name, seen, ctx);
    total += size;
    if (total > ctx.maxTotalBytes) throw new TarArchiveError('归档解压体积超限');
    count += 1;
    await consumeEntry(reader, name, size, ctx.onEntry);
  }
  await assertZeroTrailer(reader, ctx.maxTrailingZeroBytes);
}

/**
 * 流式解析 tar.gz（gzip 解压后的 tar 字节流）。
 * onEntry({name, size, chunks})：必须在回调内消费完全部 chunks。
 */
export async function readTarGzStream(
  stream: AsyncIterable<Buffer>,
  {
    allowedNames = null,
    maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxTrailingZeroBytes = DEFAULT_MAX_TRAILING_ZERO_BYTES,
    onEntry,
  }: TarStreamOptions = {},
): Promise<void> {
  if (typeof onEntry !== 'function') throw new TarArchiveError('缺少条目处理函数');
  if (!Number.isFinite(maxTotalBytes) || maxTotalBytes < 0) {
    throw new TarArchiveError('归档解压体积上限非法');
  }
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new TarArchiveError('归档条目数量上限非法');
  }
  if (!Number.isInteger(maxTrailingZeroBytes) || maxTrailingZeroBytes < BLOCK) {
    throw new TarArchiveError('归档尾部填充上限非法');
  }
  const allowed = allowedNames ? new Set(allowedNames) : null;
  const maxStreamBytes = maxTotalBytes + maxEntries * 1024 + maxTrailingZeroBytes;
  const reader = new ChunkReader(stream[Symbol.asyncIterator](), maxStreamBytes);
  try {
    await parseStream(reader, {
      allowed,
      maxTotalBytes,
      maxEntries,
      maxTrailingZeroBytes,
      onEntry,
    });
  } catch (err) {
    await reader.close();
    throw err;
  }
}

/** 便利封装：把 tar.gz 字节流收集为 Map<string, Buffer>（仅测试/小包使用）。 */
export async function readTarGzEntries(
  stream: AsyncIterable<Buffer>,
  {
    allowedNames = null,
    maxEntryBytes = 64 * 1024 * 1024,
    maxEntries = DEFAULT_MAX_ENTRIES,
  }: TarEntriesOptions = {},
): Promise<Map<string, Buffer>> {
  if (!Number.isFinite(maxEntryBytes) || maxEntryBytes < 0) {
    throw new TarArchiveError('归档条目大小上限非法');
  }
  const entries = new Map<string, Buffer>();
  let total = 0;
  await readTarGzStream(stream, {
    allowedNames,
    maxEntries,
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
