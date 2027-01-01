/*
 * 纯 TypeScript QR 编码器（ISO/IEC 18004，字节模式 + UTF-8，纠错级固定 M，自动版本 1–40）。
 * 零依赖、零网络/DOM；输入字符串只在调用栈内使用，不落任何状态。
 */
import { buildMatrix } from './build';
import { rsGenerator, rsRemainder } from './gf';
import {
  blockGroups,
  byteCapacity,
  charCountBits,
  dataCodewords,
  MAX_VERSION,
  MIN_VERSION,
  MODE_BYTE,
  type BlockGroups,
} from './tables';

export interface QrMatrix {
  version: number;
  size: number;
  mask: number;
  /** 每行 size 个模块：1 为深色、0 为浅色（不含静区）。 */
  rows: Uint8Array[];
}

/** 内容超过版本 40 / M 级容量（2331 字节）时抛出。 */
export class QrCapacityError extends Error {
  readonly code = 'qr_capacity';
  constructor() {
    super('链接过长，无法生成二维码');
    this.name = 'QrCapacityError';
  }
}

function appendBits(bits: number[], value: number, length: number): void {
  for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
}

function packBits(bits: number[], byteCount: number): Uint8Array {
  const out = new Uint8Array(byteCount);
  for (let i = 0; i < bits.length; i += 1) out[i >>> 3] |= bits[i] << (7 - (i & 7));
  return out;
}

function selectVersion(byteLength: number): number {
  for (let version = MIN_VERSION; version <= MAX_VERSION; version += 1) {
    const capacityBits = dataCodewords(version) * 8;
    const usedBits = 4 + charCountBits(version) + byteLength * 8;
    if (usedBits <= capacityBits) return version;
  }
  throw new QrCapacityError();
}

/** 模式指示符 + 字符计数 + 数据字节 + 终止符/填充（0xEC/0x11 交替）。 */
function buildDataCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const capacityBits = dataCodewords(version) * 8;
  const bits: number[] = [];
  appendBits(bits, MODE_BYTE, 4);
  appendBits(bits, bytes.length, charCountBits(version));
  for (const byte of bytes) appendBits(bits, byte, 8);
  appendBits(bits, 0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) {
    appendBits(bits, pad, 8);
  }
  return packBits(bits, capacityBits / 8);
}

/** 按标准分块并交织数据码字与纠错码字（短块在前，长块数据字多 1 个）。 */
function interleaveBlocks(blocks: Uint8Array[], groups: BlockGroups): Uint8Array {
  const out: number[] = [];
  const dataLenOf = (index: number) =>
    index < groups.shortCount ? groups.shortData : groups.longData;
  for (let i = 0; i < groups.longData; i += 1) {
    for (let b = 0; b < blocks.length; b += 1) {
      if (i < dataLenOf(b)) out.push(blocks[b][i]);
    }
  }
  for (let i = 0; i < groups.ecPerBlock; i += 1) {
    for (let b = 0; b < blocks.length; b += 1) {
      out.push(blocks[b][dataLenOf(b) + i]);
    }
  }
  return Uint8Array.from(out);
}

function addErrorCorrection(data: Uint8Array, version: number): Uint8Array {
  const groups = blockGroups(version);
  const generator = rsGenerator(groups.ecPerBlock);
  const blocks: Uint8Array[] = [];
  let offset = 0;
  const blockCount = groups.shortCount + groups.longCount;
  for (let i = 0; i < blockCount; i += 1) {
    const length = i < groups.shortCount ? groups.shortData : groups.longData;
    const blockData = data.slice(offset, offset + length);
    offset += length;
    const ec = rsRemainder(blockData, generator);
    const block = new Uint8Array(length + groups.ecPerBlock);
    block.set(blockData, 0);
    block.set(ec, length);
    blocks.push(block);
  }
  return interleaveBlocks(blocks, groups);
}

/** 将字符串编码为 QR 矩阵（字节模式、UTF-8、纠错级 M）；超容量抛 QrCapacityError。 */
export function encodeQr(text: string): QrMatrix {
  if (text.length > QR_MAX_BYTES) throw new QrCapacityError();
  const bytes = new TextEncoder().encode(text);
  const version = selectVersion(bytes.length);
  const built = buildMatrix(
    version,
    addErrorCorrection(buildDataCodewords(bytes, version), version),
  );
  return { version: built.version, size: built.size, mask: built.mask, rows: built.modules };
}

/** 版本 40 / M 级字节容量（用于测试与 UI 提示口径）。 */
export const QR_MAX_BYTES = byteCapacity(MAX_VERSION);
