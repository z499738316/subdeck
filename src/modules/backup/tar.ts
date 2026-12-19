/* 备份 tar + gzip：头写入、校验与流式扫描统一在 src/shared/tar-ustar.ts，IO 留在本模块。 */
import { gzipSync } from 'node:zlib';
import {
  TAR_BLOCK,
  TAR_DEFAULT_TRAILING_ZERO_BYTES,
  TAR_MAX_ID,
  TAR_MAX_MODE,
  TAR_MAX_OCTAL_11,
  TAR_NAME_MAX_BYTES,
  TAR_PREFIX_MAX_BYTES,
  TarBlockScanner,
  buildTarHeader,
  decodeTarHeader,
  parseTarStrictOctalField,
  tarPadding,
  validateTarEntryName,
  type TarHeaderDecision,
  type TarScanEvent,
} from '../../shared/tar-ustar.js';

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
  allowedEntry?: ((name: string) => boolean) | null;
  allowNested?: boolean;
  maxTotalBytes?: number;
  maxEntries?: number;
  maxTrailingZeroBytes?: number;
  onEntry?: (entry: TarEntry) => void | Promise<void>;
};
export type TarEntriesOptions = {
  allowedNames?: readonly string[] | null;
  allowedEntry?: ((name: string) => boolean) | null;
  allowNested?: boolean;
  maxEntryBytes?: number;
  maxEntries?: number;
};

export class TarArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TarArchiveError';
  }
}

const DEFAULT_MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 64;
const DEFAULT_MAX_TRAILING_ZERO_BYTES = TAR_DEFAULT_TRAILING_ZERO_BYTES;

function tarFail(message: string): never {
  throw new TarArchiveError(message);
}

export function tarHeaderFor(
  name: string,
  size: number,
  mode: number,
  mtime: number,
  allowNested = true,
): Buffer {
  return buildTarHeader({ name, size, mode, mtime, allowNested }, tarFail);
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
    allowNested = false,
  }: { mtime?: number; maxEntries?: number; allowNested?: boolean } = {},
): Buffer {
  if (!Array.isArray(entries)) throw new TarArchiveError('归档条目必须是数组');
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new TarArchiveError('归档条目数量上限非法');
  }
  if (entries.length > maxEntries) throw new TarArchiveError('归档条目数量超限');
  if (!Number.isSafeInteger(mtime) || mtime < 0 || mtime > TAR_MAX_OCTAL_11) {
    throw new TarArchiveError('归档条目时间非法');
  }
  const seen = new Set<string>();
  const parts: Buffer[] = [];
  for (const raw of entries as TarEntryInput[]) {
    if (!raw || typeof raw !== 'object') throw new TarArchiveError('归档条目非法');
    const name = validateTarEntryName(raw.name, allowNested, tarFail);
    if (seen.has(name)) throw new TarArchiveError('归档包含重复条目');
    seen.add(name);
    const data = Buffer.isBuffer(raw.data) ? raw.data : Buffer.from(String(raw.data ?? ''));
    const mode = raw.mode === undefined ? 0o600 : raw.mode;
    const stamp = raw.mtime === undefined ? mtime : raw.mtime;
    parts.push(
      buildTarHeader({ name, size: data.length, mode, mtime: stamp, allowNested }, tarFail),
    );
    parts.push(data);
    const padding = tarPadding(data.length);
    if (padding) parts.push(Buffer.alloc(padding));
  }
  parts.push(Buffer.alloc(TAR_BLOCK * 2));
  return gzipSync(Buffer.concat(parts), { level: 6 });
}

/* ------------------------------------------------------------------------- *
 * 流式读取（解密 CLI 用）：只接受普通文件、固定白名单/回调白名单条目、拒绝
 * 绝对路径/`..`/反斜杠/符号链接/目录/PAX/GNU 扩展/重复条目/额外条目，并限制
 * 条目数、声明与真实解压体积、尾部填充，防压缩炸弹。
 * ------------------------------------------------------------------------- */

class SourceReader {
  private done = false;
  private bytesRead = 0;
  constructor(
    private readonly iterator: AsyncIterator<Buffer>,
    private readonly maxBytes: number,
  ) {}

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

  async close(): Promise<void> {
    if (this.done) return;
    this.done = true;
    const ret = this.iterator.return;
    if (typeof ret !== 'function') return;
    try {
      await ret.call(this.iterator);
    } catch {
      /* 资源关闭失败不覆盖原始解析错误 */
    }
  }
}

function readCStringField(block: Buffer, start: number, length: number): string {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  if (end < 0) return field.toString('utf8');
  const tail = field.subarray(end);
  if (tail.some((byte) => byte !== 0)) throw new TarArchiveError('归档条目名非法');
  return field.subarray(0, end).toString('utf8');
}

function readName(block: Buffer, allowNested: boolean): string {
  const name = readCStringField(block, 0, TAR_NAME_MAX_BYTES);
  const prefixBytes = block.subarray(345, 500);
  if (!prefixBytes.some((byte) => byte !== 0)) {
    return validateTarEntryName(name, allowNested, tarFail);
  }
  if (!allowNested) throw new TarArchiveError('不接受 ustar 前缀扩展');
  const prefix = readCStringField(block, 345, TAR_PREFIX_MAX_BYTES);
  return validateTarEntryName(`${prefix}/${name}`, allowNested, tarFail);
}

interface StreamContext {
  allowed: Set<string> | null;
  allowedEntry: ((name: string) => boolean) | null;
  allowNested: boolean;
  maxTotalBytes: number;
  maxEntries: number;
  maxTrailingZeroBytes: number;
  onEntry: (entry: TarEntry) => void | Promise<void>;
}

interface EntryMeta {
  name: string;
  size: number;
}

interface HeaderState {
  seen: Set<string>;
  total: number;
  count: number;
  current: EntryMeta | null;
}

function assertTypeAndFields(block: Buffer): void {
  const typeflag = block.subarray(156, 157).toString('ascii');
  if (typeflag !== '0' && typeflag !== '\0' && typeflag !== '') {
    throw new TarArchiveError('归档只允许普通文件');
  }
  parseTarStrictOctalField(block, 100, 8, TAR_MAX_MODE, tarFail);
  parseTarStrictOctalField(block, 108, 8, TAR_MAX_ID, tarFail);
  parseTarStrictOctalField(block, 116, 8, TAR_MAX_ID, tarFail);
  parseTarStrictOctalField(block, 136, 12, TAR_MAX_OCTAL_11, tarFail);
}

function assertAllowedAndUnique(name: string, ctx: StreamContext, state: HeaderState): void {
  if (ctx.allowed && !ctx.allowed.has(name)) throw new TarArchiveError('归档包含不允许的条目');
  if (ctx.allowedEntry && !ctx.allowedEntry(name)) {
    throw new TarArchiveError('归档包含不允许的条目');
  }
  if (state.seen.has(name)) throw new TarArchiveError('归档包含重复条目');
  state.seen.add(name);
}

function onBackupHeader(block: Buffer, ctx: StreamContext, state: HeaderState): TarHeaderDecision {
  if (state.count >= ctx.maxEntries) throw new TarArchiveError('归档条目数量超限');
  decodeTarHeader(block, tarFail, 'backup');
  const name = readName(block, ctx.allowNested);
  assertTypeAndFields(block);
  assertAllowedAndUnique(name, ctx, state);
  const size = parseTarStrictOctalField(block, 124, 12, TAR_MAX_OCTAL_11, tarFail);
  state.total += size;
  if (state.total > ctx.maxTotalBytes) throw new TarArchiveError('归档解压体积超限');
  state.count += 1;
  state.current = { name, size };
  return { type: 'file', size, deliver: true };
}

async function scanNext(
  scanner: TarBlockScanner,
  reader: SourceReader,
): Promise<TarScanEvent | null> {
  for (;;) {
    const event = scanner.nextEvent();
    if (event) return event;
    const chunk = await reader.nextChunk();
    if (!chunk) {
      scanner.finish();
      return null;
    }
    scanner.push(chunk);
  }
}

async function handleEntry(
  meta: EntryMeta,
  scanner: TarBlockScanner,
  reader: SourceReader,
  ctx: StreamContext,
): Promise<void> {
  let remaining = meta.size;
  const chunks: AsyncIterable<Buffer> = {
    [Symbol.asyncIterator](): AsyncIterator<Buffer> {
      return {
        async next(): Promise<IteratorResult<Buffer>> {
          if (remaining <= 0) return { done: true, value: undefined };
          const event = await scanNext(scanner, reader);
          if (!event || event.type !== 'body') throw new TarArchiveError('归档条目被截断');
          remaining -= event.data.length;
          return { done: false, value: event.data };
        },
      };
    },
  };
  await ctx.onEntry({ name: meta.name, size: meta.size, chunks });
  while (remaining > 0) {
    const event = await scanNext(scanner, reader);
    if (!event || event.type !== 'body') throw new TarArchiveError('归档条目被截断');
    remaining -= event.data.length;
  }
  for (;;) {
    const event = await scanNext(scanner, reader);
    if (!event) throw new TarArchiveError('归档条目被截断');
    if (event.type === 'entryEnd') return;
  }
}

function validateLimits(
  maxTotalBytes: number,
  maxEntries: number,
  maxTrailingZeroBytes: number,
): void {
  if (!Number.isFinite(maxTotalBytes) || maxTotalBytes < 0) {
    throw new TarArchiveError('归档解压体积上限非法');
  }
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new TarArchiveError('归档条目数量上限非法');
  }
  if (!Number.isInteger(maxTrailingZeroBytes) || maxTrailingZeroBytes < TAR_BLOCK) {
    throw new TarArchiveError('归档尾部填充上限非法');
  }
}

/**
 * 流式解析 tar.gz（gzip 解压后的 tar 字节流）。
 * onEntry({name, size, chunks})：必须在回调内消费完全部 chunks。
 */
export async function readTarGzStream(
  stream: AsyncIterable<Buffer>,
  {
    allowedNames = null,
    allowedEntry = null,
    allowNested = false,
    maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxTrailingZeroBytes = DEFAULT_MAX_TRAILING_ZERO_BYTES,
    onEntry,
  }: TarStreamOptions = {},
): Promise<void> {
  if (typeof onEntry !== 'function') throw new TarArchiveError('缺少条目处理函数');
  validateLimits(maxTotalBytes, maxEntries, maxTrailingZeroBytes);
  const ctx: StreamContext = {
    allowed: allowedNames ? new Set(allowedNames) : null,
    allowedEntry,
    allowNested,
    maxTotalBytes,
    maxEntries,
    maxTrailingZeroBytes,
    onEntry,
  };
  const maxStreamBytes = maxTotalBytes + maxEntries * 1024 + maxTrailingZeroBytes;
  const reader = new SourceReader(stream[Symbol.asyncIterator](), maxStreamBytes);
  const state: HeaderState = { seen: new Set(), total: 0, count: 0, current: null };
  const scanner = new TarBlockScanner({
    fail: tarFail,
    maxTrailingZeroBytes,
    bodyTruncatedMessage: '归档条目被截断',
    onHeader: (block) => onBackupHeader(block, ctx, state),
  });
  try {
    for (;;) {
      const event = await scanNext(scanner, reader);
      if (!event) break;
      if (event.type !== 'entry' || !state.current) {
        throw new TarArchiveError('归档条目状态异常');
      }
      const meta = state.current;
      state.current = null;
      await handleEntry(meta, scanner, reader, ctx);
    }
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
    allowedEntry = null,
    allowNested = false,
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
    allowedEntry,
    allowNested,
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
