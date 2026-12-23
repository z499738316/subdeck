/* 统一 ustar/tar 纯逻辑（无 IO、无副作用）：头写入/解码校验、原始八进制字段、
 * PAX 全局头校验与块扫描器；备份、离线包、插件包与解密 CLI 共用这一套实现。 */
import { Header } from 'tar';

export const TAR_BLOCK = 512;
export const TAR_MAX_OCTAL_11 = 0o77777777777;
export const TAR_MAX_ID = 0o7777777;
export const TAR_MAX_MODE = 0o7777;
// 标准 tar 写入器（git archive/GitHub codeload、GNU tar、bsdtar、Python tarfile）按
// 记录大小（默认 20 块 = 10240 字节）补零；当 1024 字节结束标记跨记录边界时，
// 写入器会先补齐当前记录再写一整段新记录填充，尾部零填充实测可达 10752 字节。
// 上限取两个记录段（20480），既覆盖全部标准写入器，又保持对无限零填充的防御。
export const TAR_DEFAULT_TRAILING_ZERO_BYTES = 20480;
export const TAR_NAME_MAX_BYTES = 100;
export const TAR_PREFIX_MAX_BYTES = 155;
const NESTED_NAME_MAX_BYTES = 255;
const MAX_CHECKSUM = 0o777777;
const MAX_PAX_GLOBAL_HEADERS = 4;
export const TAR_MAX_PAX_GLOBAL_BYTES = 16 * 1024;
const MAX_PAX_RECORDS = 32;
const MAX_BODY_CHUNK = 64 * 1024;
const PAX_GLOBAL_KEYS = new Set(
  'comment hdrcharset mtime atime ctime uid gid uname gname'.split(' '),
);

export type TarFail = (message: string) => never;
export const defaultTarFail: TarFail = (message) => {
  throw new Error(message);
};
export function isZeroBlock(block: Buffer): boolean {
  for (let index = 0; index < block.length; index += 1) {
    if (block[index] !== 0) return false;
  }
  return true;
}

export function tarPadding(size: number): number {
  return (TAR_BLOCK - (size % TAR_BLOCK)) % TAR_BLOCK;
}

function utf8Length(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function inRange(value: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= max;
}

export function validateTarEntryName(name: unknown, allowNested: boolean, fail: TarFail): string {
  if (typeof name !== 'string' || !name) fail('归档条目名为空');
  // eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
  if (name.includes('\\') || /[\u0000-\u001f\u007f]/.test(name)) fail('归档条目名非法');
  const limit = allowNested ? NESTED_NAME_MAX_BYTES : TAR_NAME_MAX_BYTES;
  if (utf8Length(name) > limit) fail('归档文件名过长');
  const parts = name.split('/');
  if (name.startsWith('/') || parts.some((part) => !part || part === '.' || part === '..')) {
    fail('归档条目路径非法');
  }
  if (!allowNested && name.includes('/')) fail('归档只允许单层文件');
  return name;
}

export function splitTarName(
  name: string,
  allowNested: boolean,
  fail: TarFail,
): { name: string; prefix: string } {
  if (utf8Length(name) <= TAR_NAME_MAX_BYTES) return { name, prefix: '' };
  if (!allowNested) fail('归档文件名过长');
  for (let index = name.indexOf('/'); index > 0; index = name.indexOf('/', index + 1)) {
    const prefix = name.slice(0, index);
    const rest = name.slice(index + 1);
    if (utf8Length(prefix) <= TAR_PREFIX_MAX_BYTES && utf8Length(rest) <= TAR_NAME_MAX_BYTES) {
      return { name: rest, prefix };
    }
  }
  return fail('归档文件名过长');
}

function writeOctal(
  buffer: Buffer,
  value: number,
  offset: number,
  length: number,
  label: string,
  fail: TarFail,
): void {
  if (!Number.isSafeInteger(value) || value < 0) fail(`${label}非法`);
  if (value > 8 ** (length - 1) - 1) fail(`${label}超出范围`);
  buffer.write(`${value.toString(8).padStart(length - 1, '0')}\0`, offset, length, 'ascii');
}

export interface TarHeaderInput {
  name: unknown;
  size: number;
  mode: number;
  mtime: number;
  allowNested?: boolean;
}

/** 写 ustar 头（与旧备份/离线包字节完全一致）：typeflag '0'、magic `ustar\0`+`00`。 */
export function buildTarHeader(input: TarHeaderInput, fail: TarFail = defaultTarFail): Buffer {
  const allowNested = input.allowNested === true;
  const name = validateTarEntryName(input.name, allowNested, fail);
  const split = splitTarName(name, allowNested, fail);
  if (!inRange(input.size, TAR_MAX_OCTAL_11)) fail('归档条目大小非法');
  if (!inRange(input.mode, TAR_MAX_MODE)) fail('归档条目权限非法');
  if (!inRange(input.mtime, TAR_MAX_OCTAL_11)) fail('归档条目时间非法');
  const buffer = Buffer.alloc(TAR_BLOCK);
  Buffer.from(split.name, 'utf8').copy(buffer, 0);
  if (split.prefix) Buffer.from(split.prefix, 'utf8').copy(buffer, 345);
  writeOctal(buffer, input.mode, 100, 8, '归档条目权限', fail);
  writeOctal(buffer, 0, 108, 8, '归档头字段', fail);
  writeOctal(buffer, 0, 116, 8, '归档头字段', fail);
  writeOctal(buffer, input.size, 124, 12, '归档条目大小', fail);
  writeOctal(buffer, input.mtime, 136, 12, '归档条目时间', fail);
  buffer.fill(0x20, 148, 156);
  buffer.write('0', 156, 1, 'ascii');
  buffer.write('ustar\0', 257, 6, 'ascii');
  buffer.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of buffer) sum += byte;
  if (sum > MAX_CHECKSUM) fail('归档头校验和溢出');
  buffer.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return buffer;
}

function decodeUtf8(bytes: Buffer, message: string, fail: TarFail): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail(message);
  }
}

function decodeHeaderField(block: Buffer, offset: number, length: number, fail: TarFail): string {
  const field = block.subarray(offset, offset + length);
  const end = field.indexOf(0);
  if (end >= 0 && field.subarray(end).some((byte) => byte !== 0)) fail('归档条目名非法');
  const bytes = end < 0 ? field : field.subarray(0, end);
  return decodeUtf8(bytes, '归档条目名不是合法 UTF-8', fail);
}

/** 插件包读取：严格 UTF-8 名称与前缀 magic 校验。 */
export function validateTarRawHeaderName(block: Buffer, fail: TarFail): void {
  decodeHeaderField(block, 0, TAR_NAME_MAX_BYTES, fail);
  const prefix = decodeHeaderField(block, 345, TAR_PREFIX_MAX_BYTES, fail);
  const magic = block.subarray(257, 263).toString('ascii');
  if (prefix && magic !== 'ustar\0') fail('不接受该归档扩展格式');
}

function parsePaxGlobalRecord(data: Buffer, offset: number, fail: TarFail): number {
  const space = data.indexOf(0x20, offset);
  if (space <= offset) fail('归档 PAX 全局头记录格式非法');
  const lengthText = data.subarray(offset, space).toString('ascii');
  if (!/^[1-9]\d{0,4}$/.test(lengthText)) fail('归档 PAX 全局头记录长度非法');
  const length = Number(lengthText);
  const minLength = space - offset + 3;
  if (!Number.isSafeInteger(length) || length < minLength || offset + length > data.length) {
    fail('归档 PAX 全局头记录长度非法');
  }
  const record = data.subarray(offset, offset + length);
  if (record[record.length - 1] !== 0x0a) fail('归档 PAX 全局头记录缺少换行');
  const body = record.subarray(space - offset + 1, record.length - 1);
  const text = decodeUtf8(body, '归档 PAX 全局头不是合法 UTF-8', fail);
  if (text.includes('\0')) fail('归档 PAX 全局头包含非法字符');
  // eslint-disable-next-line no-control-regex -- 拒绝控制字符
  if (/[\u0000-\u001f\u007f]/.test(text)) fail('归档 PAX 全局头包含控制字符');
  const eq = text.indexOf('=');
  if (eq <= 0) fail('归档 PAX 全局头记录格式非法');
  const key = text.slice(0, eq);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(key) || !PAX_GLOBAL_KEYS.has(key)) {
    fail('归档 PAX 全局头字段不被允许');
  }
  return offset + length;
}

/** 校验标准 PAX 记录（长度前缀为字节数、UTF-8 无 NUL、仅安全全局键）；不应用任何覆盖。 */
export function validatePaxGlobalRecords(data: Buffer, fail: TarFail): void {
  let offset = 0;
  let records = 0;
  while (offset < data.length) {
    records += 1;
    if (records > MAX_PAX_RECORDS) fail('归档 PAX 全局头记录数量超限');
    offset = parsePaxGlobalRecord(data, offset, fail);
  }
}

function parseAsciiOctal(field: Buffer, fail: TarFail): number {
  const text = field.toString('ascii').replace(/\0.*$/, '').trim();
  if (text === '') return 0;
  if (!/^[0-7]+$/.test(text)) fail('归档头字段非法');
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value)) fail('归档头字段非法');
  return value;
}

/** 备份读取：固定长度数值字段必须 NUL 终止且尾随全 NUL，只允许空格/八进制并检查上界。 */
export function parseTarStrictOctalField(
  block: Buffer,
  offset: number,
  length: number,
  max: number,
  fail: TarFail,
): number {
  const field = block.subarray(offset, offset + length);
  if (field.length !== length) fail('归档头字段非法');
  const terminator = field.indexOf(0);
  if (terminator < 0) fail('归档头字段非法');
  for (let index = terminator + 1; index < length; index += 1) {
    if (field[index] !== 0) fail('归档头字段非法');
  }
  for (let index = 0; index < terminator; index += 1) {
    const byte = field[index];
    if (byte !== 0x20 && (byte < 0x30 || byte > 0x37)) fail('归档头字段非法');
  }
  const value = parseAsciiOctal(field, fail);
  if (!Number.isSafeInteger(value) || value > max) fail('归档头字段非法');
  return value;
}

/** 插件包扫描：宽容原始八进制（可空格结尾/NUL 缺失，空值=0），仅安全整数校验。 */
export function parseTarRawOctal(
  block: Buffer,
  offset: number,
  length: number,
  fail: TarFail,
): number {
  const field = block.subarray(offset, offset + length);
  const end = field.indexOf(0);
  const text = (end < 0 ? field : field.subarray(0, end)).toString('ascii').trim();
  if (!/^[0-7]*$/.test(text)) fail('归档头字段非法');
  if (text === '') return 0;
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value) || value < 0) fail('归档头字段非法');
  return value;
}

export function verifyTarChecksum(block: Buffer, fail: TarFail): void {
  const expected = parseAsciiOctal(block.subarray(148, 156), fail);
  let sum = 0;
  for (const [index, byte] of block.entries()) sum += index >= 148 && index < 156 ? 0x20 : byte;
  if (sum !== expected) fail('归档校验和失败');
}

/** 用 tar 库 Header 解码 512 字节头；backup 校验无符号校验和，pax 用 cksumValid + 原始名校验。 */
export function decodeTarHeader(block: Buffer, fail: TarFail, mode: 'backup' | 'pax'): Header {
  let header: Header;
  try {
    header = new Header(block);
  } catch {
    return fail('归档头字段非法');
  }
  if (mode === 'pax') {
    if (!header.cksumValid) fail('归档校验和失败');
    validateTarRawHeaderName(block, fail);
    return header;
  }
  verifyTarChecksum(block, fail);
  return header;
}

export type TarHeaderDecision =
  | { type: 'file'; size: number; deliver: boolean }
  | { type: 'directory' }
  | { type: 'pax-global'; size: number };
export type TarScanEvent =
  { type: 'entry' } | { type: 'body'; data: Buffer } | { type: 'entryEnd' };
export interface TarBlockScannerOptions {
  fail: TarFail;
  maxTrailingZeroBytes: number;
  bodyTruncatedMessage?: string;
  onHeader(block: Buffer): TarHeaderDecision;
  onPaxGlobalData?(data: Buffer): void;
}

type ScanMode = 'header' | 'body' | 'tail';
type StepResult = TarScanEvent | null | 'again';

/** 共享 tar 块扫描：头/体/填充/PAX 全局头/尾部零块；调用方按需 push 并拉取事件。 */
export class TarBlockScanner {
  private pending: Buffer = Buffer.alloc(0);
  private mode: ScanMode = 'header';
  private deliver = false;
  private collectPax = false;
  private bodyRemain = 0;
  private padRemain = 0;
  private paxChunks: Buffer[] = [];
  private paxHeaders = 0;
  private tailBytes = 0;
  private sawEntry = false;

  constructor(private readonly options: TarBlockScannerOptions) {}

  push(chunk: Buffer): void {
    if (!chunk.length) return;
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
  }

  nextEvent(): TarScanEvent | null {
    for (;;) {
      const result = this.advance();
      if (result !== 'again') return result;
    }
  }

  finish(): void {
    if (this.mode === 'body') {
      this.options.fail(this.options.bodyTruncatedMessage ?? '归档被截断');
    }
    if (this.pending.length > 0) this.options.fail('归档被截断');
    if (this.mode === 'tail') return;
    this.options.fail(this.sawEntry ? '归档缺少结束标记' : '归档为空');
  }

  private advance(): StepResult {
    if (this.mode === 'header') return this.advanceHeader();
    if (this.mode === 'body') return this.advanceBody();
    return this.advanceTail();
  }

  private takePending(limit: number): Buffer | null {
    if (!this.pending.length) return null;
    const take = Math.min(limit, this.pending.length);
    const data = this.pending.subarray(0, take);
    this.pending = this.pending.subarray(take);
    return data;
  }

  private advanceHeader(): StepResult {
    if (this.pending.length < TAR_BLOCK) return null;
    const block = Buffer.from(this.takePending(TAR_BLOCK) as Buffer);
    if (isZeroBlock(block)) {
      if (!this.sawEntry) this.options.fail('归档为空');
      this.mode = 'tail';
      this.tailBytes = TAR_BLOCK;
      return 'again';
    }
    const decision = this.options.onHeader(block);
    if (decision.type === 'pax-global') {
      this.paxHeaders += 1;
      if (this.paxHeaders > MAX_PAX_GLOBAL_HEADERS) {
        this.options.fail('归档 PAX 全局头数量超限');
      }
      if (decision.size > TAR_MAX_PAX_GLOBAL_BYTES) this.options.fail('归档 PAX 全局头超限');
      if (decision.size > 0) {
        this.mode = 'body';
        this.bodyRemain = decision.size;
        this.padRemain = tarPadding(decision.size);
        this.collectPax = true;
        this.paxChunks = [];
      }
      return 'again';
    }
    this.sawEntry = true;
    if (decision.type === 'directory') return 'again';
    this.bodyRemain = decision.size;
    this.padRemain = tarPadding(decision.size);
    this.deliver = decision.deliver;
    this.mode = 'body';
    return decision.deliver ? { type: 'entry' } : 'again';
  }

  private advanceBody(): StepResult {
    if (this.bodyRemain > 0) {
      if (this.collectPax) {
        const data = this.takePending(this.bodyRemain);
        if (!data) return null;
        this.paxChunks.push(Buffer.from(data));
        this.bodyRemain -= data.length;
        if (this.bodyRemain === 0) {
          this.options.onPaxGlobalData?.(Buffer.concat(this.paxChunks));
          this.paxChunks = [];
          this.collectPax = false;
        }
        return 'again';
      }
      const limit = this.deliver ? Math.min(this.bodyRemain, MAX_BODY_CHUNK) : this.bodyRemain;
      const data = this.takePending(limit);
      if (!data) return null;
      this.bodyRemain -= data.length;
      return this.deliver ? { type: 'body', data } : 'again';
    }
    if (this.padRemain > 0) {
      const pad = this.takePending(this.padRemain);
      if (!pad) return null;
      this.padRemain -= pad.length;
      return 'again';
    }
    this.mode = 'header';
    return this.deliver ? { type: 'entryEnd' } : 'again';
  }

  private advanceTail(): StepResult {
    if (this.pending.length < TAR_BLOCK) return null;
    const block = this.takePending(TAR_BLOCK) as Buffer;
    if (!isZeroBlock(block)) this.options.fail('归档结束后仍有数据');
    this.tailBytes += TAR_BLOCK;
    if (this.tailBytes > this.options.maxTrailingZeroBytes) {
      this.options.fail('归档尾部填充超限');
    }
    return 'again';
  }
}
