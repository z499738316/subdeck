/* L2 安全 tar / tar.gz 解压：共享 TarBlockScanner 校验 + tar Parser 轻量提取；
 * 仅普通文件与目录，安全跳过标准 PAX 全局头，拒绝链接/设备/FIFO/PAX 扩展头/GNU 扩展头/穿越/重复/超限/尾部数据。 */
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { Parser } from 'tar';
import { pluginError } from './errors.js';
import {
  ensureExtractedDir,
  safeDestination,
  validateArchiveEntryPath,
  ZIP_LIMITS,
} from './archive-zip.js';
import {
  TAR_BLOCK,
  TAR_DEFAULT_TRAILING_ZERO_BYTES,
  TAR_MAX_PAX_GLOBAL_BYTES,
  TarBlockScanner,
  decodeTarHeader,
  parseTarRawOctal,
  validatePaxGlobalRecords,
  type TarHeaderDecision,
} from '../../shared/tar-ustar.js';

const MAX_DECOMPRESSED = ZIP_LIMITS.maxTotalBytes + ZIP_LIMITS.maxEntries * TAR_BLOCK + 65536;

function fail(message: string): never {
  throw pluginError('invalid_package', { message });
}

function rejectUnsupportedType(type: string): void {
  if (type === 'ExtendedHeader' || type === 'OldExtendedHeader') {
    fail('归档不允许 PAX 扩展头');
  }
  if (
    type === 'NextFileHasLongPath' ||
    type === 'NextFileHasLongLinkpath' ||
    type === 'OldGnuLongPath'
  ) {
    fail('归档包含不支持的 GNU 扩展头');
  }
  if (type === 'SymbolicLink' || type === 'Link') fail('归档不允许符号链接或硬链接');
}

function fileDecision(rawSize: number): TarHeaderDecision {
  if (rawSize > ZIP_LIMITS.maxTotalBytes) fail('归档条目大小超限');
  return { type: 'file', size: rawSize, deliver: false };
}

function directoryDecision(rawSize: number): TarHeaderDecision {
  if (rawSize !== 0) fail('归档目录条目大小非法');
  return { type: 'directory' };
}

function scanHeader(block: Buffer): TarHeaderDecision {
  const header = decodeTarHeader(block, fail, 'pax');
  const rawSize = parseTarRawOctal(block, 124, 12, fail);
  const type = header.type;
  if (type === 'GlobalExtendedHeader') return { type: 'pax-global', size: rawSize };
  rejectUnsupportedType(type);
  if (type === 'File' || type === 'OldFile') return fileDecision(rawSize);
  if (type === 'Directory') return directoryDecision(rawSize);
  return fail('归档包含不支持的文件类型');
}

function createScanner(): TarBlockScanner {
  return new TarBlockScanner({
    fail,
    maxTrailingZeroBytes: TAR_DEFAULT_TRAILING_ZERO_BYTES,
    onHeader: scanHeader,
    onPaxGlobalData: (data) => validatePaxGlobalRecords(data, fail),
  });
}

function drainScanner(scanner: TarBlockScanner): void {
  for (;;) {
    if (!scanner.nextEvent()) return;
  }
}

interface TarEntryLike {
  type: string;
  path: string;
  size: number;
  extended?: unknown;
}

interface ExtractState {
  destDir: string;
  seen: Set<string>;
  files: number;
  bytes: number;
  entries: number;
}

interface OpenFile {
  fd: number;
  remaining: number;
}

function startEntry(entry: TarEntryLike, state: ExtractState): OpenFile | null {
  if (entry.extended !== undefined) fail('归档不允许 PAX 扩展头');
  if (entry.type === 'SymbolicLink' || entry.type === 'Link') {
    fail('归档不允许符号链接或硬链接');
  }
  const isFile = entry.type === 'File' || entry.type === 'OldFile';
  const isDir = entry.type === 'Directory';
  if (!isFile && !isDir) fail('归档包含不支持的文件类型');
  const segments = validateArchiveEntryPath(entry.path || '');
  const key = segments.join('/');
  if (state.seen.has(key)) fail('归档包含重复路径');
  state.seen.add(key);
  // 目录条目与普通文件共用总条目上限，防止仅用目录头放大解压/建目录开销。
  state.entries += 1;
  if (state.entries > ZIP_LIMITS.maxEntries) fail('归档文件数量超限');
  if (isDir) {
    ensureExtractedDir(state.destDir, segments);
    return null;
  }
  if (
    !Number.isSafeInteger(entry.size) ||
    entry.size < 0 ||
    entry.size > ZIP_LIMITS.maxTotalBytes
  ) {
    fail('归档条目大小超限');
  }
  if (state.bytes + entry.size > ZIP_LIMITS.maxTotalBytes) fail('归档解压体积超限');
  const parent = ensureExtractedDir(state.destDir, segments.slice(0, -1));
  const target = safeDestination(parent, segments.slice(-1));
  let fd: number;
  try {
    fd = fs.openSync(target, 'wx', 0o600);
  } catch {
    fail('归档包含重复或冲突路径');
  }
  if (entry.size === 0) {
    try {
      fs.fchmodSync(fd, 0o600);
    } finally {
      fs.closeSync(fd);
    }
    state.files += 1;
    return null;
  }
  return { fd, remaining: entry.size };
}

function writeBody(data: Uint8Array, current: OpenFile | null, state: ExtractState): void {
  if (!current) fail('归档条目数据异常');
  const chunk = Buffer.from(data);
  if (chunk.length > current.remaining) fail('归档条目大小与声明不一致');
  let offset = 0;
  while (offset < chunk.length) {
    offset += fs.writeSync(current.fd, chunk, offset, chunk.length - offset);
  }
  current.remaining -= chunk.length;
  state.bytes += chunk.length;
  if (state.bytes > ZIP_LIMITS.maxTotalBytes) fail('归档解压体积超限');
}

function finishEntry(current: OpenFile | null, state: ExtractState): void {
  if (!current) return;
  try {
    if (current.remaining !== 0) fail('归档条目被截断');
    fs.fchmodSync(current.fd, 0o600);
  } finally {
    fs.closeSync(current.fd);
  }
  state.files += 1;
}

function isGzip(bytes: Buffer): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function streamDecompressed(
  bytes: Buffer,
  gzip: boolean,
  onChunk: (chunk: Buffer) => void,
): Promise<void> {
  if (!gzip) {
    onChunk(bytes);
    return;
  }
  const gunzip = createGunzip();
  const source = Readable.from([bytes]);
  source.on('error', () => {});
  gunzip.on('error', () => {});
  source.pipe(gunzip);
  try {
    for await (const chunk of gunzip) {
      onChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
  } catch (err) {
    gunzip.destroy();
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    fail('归档 gzip 解压失败或超过限制');
  } finally {
    source.destroy();
  }
}

interface ParserContext {
  parser: Parser;
  state: ExtractState;
  file: { current: OpenFile | null };
}

function handleTarEvent(ctx: ParserContext, event: NonNullable<ReturnType<Parser['next']>>): void {
  if (event.type === 'entry') {
    if (ctx.file.current) fail('归档条目状态异常');
    ctx.file.current = startEntry(event.entry as unknown as TarEntryLike, ctx.state);
  } else if (event.type === 'body') {
    writeBody(event.data, ctx.file.current, ctx.state);
  } else if (event.type === 'entryEnd') {
    finishEntry(ctx.file.current, ctx.state);
    ctx.file.current = null;
  }
}

function drainParser(ctx: ParserContext): void {
  for (;;) {
    const event = ctx.parser.next();
    if (!event) return;
    handleTarEvent(ctx, event);
  }
}

function closeCurrent(ctx: ParserContext): void {
  if (!ctx.file.current) return;
  try {
    fs.closeSync(ctx.file.current.fd);
  } catch {
    /* 关闭失败不覆盖原错误 */
  }
  ctx.file.current = null;
}

export async function extractTarBytes(
  bytes: Buffer,
  destDir: string,
  options: { gzip?: boolean } = {},
): Promise<{ files: number; bytes: number }> {
  const scanner = createScanner();
  const parser = new Parser({ strict: true, maxMetaEntrySize: TAR_MAX_PAX_GLOBAL_BYTES });
  const state: ExtractState = { destDir, seen: new Set(), files: 0, bytes: 0, entries: 0 };
  const ctx: ParserContext = { parser, state, file: { current: null } };
  let decompressed = 0;
  try {
    await streamDecompressed(bytes, options.gzip === true || isGzip(bytes), (chunk) => {
      decompressed += chunk.length;
      if (decompressed > MAX_DECOMPRESSED) fail('归档解压体积超限');
      scanner.push(chunk);
      drainScanner(scanner);
      parser.push(chunk);
      drainParser(ctx);
    });
    scanner.finish();
    parser.end();
    drainParser(ctx);
    if (ctx.file.current) fail('归档条目被截断');
    return { files: state.files, bytes: state.bytes };
  } catch (err) {
    closeCurrent(ctx);
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    fail('归档格式无效或已损坏');
  }
}

export function detectArchiveKind(fileName: string): 'zip' | 'tar' | 'tar.gz' {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'tar.gz';
  if (lower.endsWith('.tar')) return 'tar';
  throw pluginError('invalid_package', { message: '仅支持 zip、tar、tar.gz、tgz 插件包' });
}
