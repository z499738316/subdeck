/* L2 安全 zip 解压：yauzl 解析 + node:zlib crc32；仅 store/deflate，拒绝加密/未知方法/zip64/链接/穿越/超限。 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fromBufferPromise } from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';
import { pluginError } from './errors.js';
import { safeOpenFlags } from './paths.js';

export const ZIP_LIMITS = Object.freeze({
  maxEntries: 2000,
  maxTotalBytes: 100 * 1024 * 1024,
  maxPathLength: 300,
});

const EOCD_SIG = 0x06054b50;
const LOCAL_SIG = 0x04034b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EXTRA_ID = 0x0001;
const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;

function fail(message: string): never {
  throw pluginError('invalid_package', { message });
}

export function crc32(buffer: Buffer): number {
  return zlib.crc32(buffer) >>> 0;
}

export function validateArchiveEntryPath(name: string): string[] {
  if (!name || name.length > ZIP_LIMITS.maxPathLength) fail('插件包条目路径无效');
  // eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
  if (/[\u0000-\u001f\u007f]/.test(name) || name.includes('\\') || name.startsWith('/')) {
    fail('插件包条目路径非法');
  }
  const trimmed = name.endsWith('/') ? name.slice(0, -1) : name;
  if (!trimmed) fail('插件包条目路径为空');
  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') fail('插件包条目路径非法');
  }
  return segments;
}

export function safeDestination(root: string, segments: string[]): string {
  const target = path.join(root, ...segments);
  const rel = path.relative(root, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) fail('插件包条目路径越界');
  return target;
}

function lstatSafe(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

export function ensureExtractedDir(root: string, segments: string[]): string {
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    const stat = lstatSafe(current);
    if (!stat) {
      fs.mkdirSync(current, { mode: 0o700 });
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) fail('插件包路径冲突');
  }
  return current;
}

export function writeExtractedFile(root: string, segments: string[], data: Buffer): void {
  const parent = ensureExtractedDir(root, segments.slice(0, -1));
  const target = safeDestination(parent, segments.slice(-1));
  const stat = lstatSafe(target);
  if (stat) fail('插件包包含重复或冲突路径');
  const fd = fs.openSync(target, 'wx', 0o600);
  try {
    writeAll(fd, data);
    fs.fchmodSync(fd, 0o600);
  } finally {
    fs.closeSync(fd);
  }
}

function writeAll(fd: number, data: Buffer): void {
  let offset = 0;
  while (offset < data.length) {
    offset += fs.writeSync(fd, data, offset, data.length - offset);
  }
}

function findEocd(bytes: Buffer): number {
  const minimum = Math.max(0, bytes.length - 65557);
  for (let offset = bytes.length - 22; offset >= minimum; offset -= 1) {
    if (bytes.readUInt32LE(offset) === EOCD_SIG) return offset;
  }
  return -1;
}

/** 轻量结构预检：拒绝 zip64、额外尾部数据、中央目录越界与条目数量超限。 */
function validateZipContainer(bytes: Buffer): void {
  if (bytes.length > MAX_ARCHIVE_BYTES) fail('插件包超过 20 MiB 上限');
  const eocd = findEocd(bytes);
  if (eocd < 0) fail('不是有效的 zip 文件');
  if (eocd + 22 > bytes.length) fail('zip 结构无效');
  const entriesTotal = bytes.readUInt16LE(eocd + 10);
  const cdSize = bytes.readUInt32LE(eocd + 12);
  const cdOffset = bytes.readUInt32LE(eocd + 16);
  const commentLen = bytes.readUInt16LE(eocd + 20);
  if (
    entriesTotal === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    (eocd >= 20 && bytes.readUInt32LE(eocd - 20) === ZIP64_LOCATOR_SIG)
  ) {
    fail('不支持 zip64 格式');
  }
  if (eocd + 22 + commentLen !== bytes.length) fail('zip 结构无效或包含额外尾部数据');
  if (cdOffset > eocd || cdOffset + cdSize > eocd) fail('zip 中央目录越界');
  if (entriesTotal > ZIP_LIMITS.maxEntries) fail('zip 条目数量超限');
}

function decodeEntryName(entry: Entry): { name: string; raw: Buffer } {
  const raw = Buffer.isBuffer(entry.fileName) ? entry.fileName : Buffer.from(entry.fileName);
  let name: string;
  try {
    name = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    fail('zip 条目文件名不是合法 UTF-8');
  }
  return { name, raw };
}

function checkZipEntryFlags(entry: Entry, name: string): void {
  if ((entry.generalPurposeBitFlag & 0x1) !== 0 || (entry.generalPurposeBitFlag & 0x40) !== 0) {
    fail('不支持加密的 zip 包');
  }
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    fail('zip 使用了不支持的压缩方法');
  }
  if (name.length > ZIP_LIMITS.maxPathLength) fail('zip 条目路径过长');
}

function entryKind(externalAttrs: number, name: string): 'file' | 'dir' {
  const mode = (externalAttrs >>> 16) & 0xffff;
  const type = mode & 0o170000;
  if (type === 0o120000) fail('zip 包不允许符号链接');
  if (type && type !== 0o040000 && type !== 0o100000) fail('zip 包包含不支持的文件类型');
  if (name.endsWith('/') || type === 0o040000) return 'dir';
  return 'file';
}

function checkLocalHeader(bytes: Buffer, entry: Entry, rawName: Buffer): void {
  const offset = entry.relativeOffsetOfLocalHeader;
  if (offset + 30 > bytes.length || bytes.readUInt32LE(offset) !== LOCAL_SIG) {
    fail('zip 本地文件头损坏');
  }
  const flags = bytes.readUInt16LE(offset + 6);
  const method = bytes.readUInt16LE(offset + 8);
  const nameLen = bytes.readUInt16LE(offset + 26);
  const extraLen = bytes.readUInt16LE(offset + 28);
  if ((flags & 0x1) !== 0) fail('不支持加密的 zip 包');
  if (method !== entry.compressionMethod) fail('zip 本地文件头与中央目录不一致');
  const nameStart = offset + 30;
  const nameEnd = nameStart + nameLen;
  const dataStart = nameEnd + extraLen;
  if (nameEnd > bytes.length || !bytes.subarray(nameStart, nameEnd).equals(rawName)) {
    fail('zip 本地文件头与中央目录不一致');
  }
  if (dataStart + entry.compressedSize > bytes.length) fail('zip 条目数据被截断');
}

function validateEntryBudget(entry: Entry): void {
  if (
    !Number.isSafeInteger(entry.uncompressedSize) ||
    entry.uncompressedSize < 0 ||
    !Number.isSafeInteger(entry.compressedSize) ||
    entry.compressedSize < 0
  ) {
    fail('zip 条目大小无效');
  }
  if (entry.uncompressedSize > ZIP_LIMITS.maxTotalBytes) fail('zip 解压体积超限');
  if (entry.extraFields?.some((field) => field.id === ZIP64_EXTRA_ID)) {
    fail('不支持 zip64 格式');
  }
}

interface ZipState {
  files: number;
  bytes: number;
  declared: number;
  entries: number;
  seen: Set<string>;
}

function validateZipEntry(
  entry: Entry,
  state: ZipState,
): { name: string; raw: Buffer; segments: string[]; directory: boolean } {
  if (entry.extraFields?.some((field) => field.id === ZIP64_EXTRA_ID)) {
    fail('不支持 zip64 格式');
  }
  const { name, raw } = decodeEntryName(entry);
  checkZipEntryFlags(entry, name);
  validateEntryBudget(entry);
  const directory = entryKind(entry.externalFileAttributes, name) === 'dir';
  const segments = validateArchiveEntryPath(name);
  const key = segments.join('/');
  if (state.seen.has(key)) fail('zip 包含重复路径');
  state.seen.add(key);
  state.entries += 1;
  if (state.entries > ZIP_LIMITS.maxEntries) fail('zip 条目数量超限');
  if (!directory) {
    state.files += 1;
    if (state.files > ZIP_LIMITS.maxEntries) fail('zip 文件数量超限');
    state.declared += entry.uncompressedSize;
    if (state.declared > ZIP_LIMITS.maxTotalBytes) fail('zip 解压体积超限');
  }
  return { name, raw, segments, directory };
}

async function extractZipFile(
  zipfile: ZipFile,
  bytes: Buffer,
  destDir: string,
): Promise<{ files: number; bytes: number }> {
  const state: ZipState = { files: 0, bytes: 0, declared: 0, entries: 0, seen: new Set() };
  if (zipfile.entryCount > ZIP_LIMITS.maxEntries) fail('zip 条目数量超限');
  for await (const entry of zipfile.eachEntry()) {
    const { raw, segments, directory } = validateZipEntry(entry, state);
    if (directory) {
      ensureExtractedDir(destDir, segments);
      continue;
    }
    checkLocalHeader(bytes, entry, raw);
    const parent = ensureExtractedDir(destDir, segments.slice(0, -1));
    const target = safeDestination(parent, segments.slice(-1));
    if (lstatSafe(target)) fail('插件包包含重复或冲突路径');
    await extractZipEntry(zipfile, entry, target);
    state.bytes += entry.uncompressedSize;
    if (state.bytes > ZIP_LIMITS.maxTotalBytes) fail('zip 解压体积超限');
  }
  return { files: state.files, bytes: state.bytes };
}

async function extractZipEntry(zipfile: ZipFile, entry: Entry, target: string): Promise<void> {
  const fd = fs.openSync(target, 'wx', 0o600);
  let received = 0;
  let checksum = 0;
  try {
    const stream = (await zipfile.openReadStreamPromise(entry)) as AsyncIterable<Uint8Array>;
    for await (const chunk of stream) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      received += data.length;
      if (received > entry.uncompressedSize) fail('zip 条目解压失败或超过声明大小');
      checksum = zlib.crc32(data, checksum) >>> 0;
      writeAll(fd, data);
    }
    if (received !== entry.uncompressedSize) fail('zip 条目解压大小与声明不一致');
    if (checksum !== entry.crc32 >>> 0) fail('zip 条目 CRC 校验失败');
    fs.fchmodSync(fd, 0o600);
  } catch (err) {
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    fail('zip 条目解压失败或超过声明大小');
  } finally {
    fs.closeSync(fd);
  }
}

/** 安全解压 zip 到已创建的 0700 临时目录。 */
export async function extractZip(
  bytes: Buffer,
  destDir: string,
): Promise<{ files: number; bytes: number }> {
  validateZipContainer(bytes);
  let zipfile: ZipFile;
  try {
    zipfile = await fromBufferPromise(bytes, {
      lazyEntries: true,
      decodeStrings: false,
      validateEntrySizes: true,
      strictFileNames: false,
    });
  } catch {
    return fail('不是有效的 zip 文件');
  }
  try {
    return await extractZipFile(zipfile, bytes, destDir);
  } catch (err) {
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    return fail('不是有效的 zip 文件或结构损坏');
  } finally {
    try {
      zipfile.close();
    } catch {
      /* 关闭失败不覆盖原错误 */
    }
  }
}

export { safeOpenFlags };
