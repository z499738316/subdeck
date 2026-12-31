/*
 * QR Code 标准表（ISO/IEC 18004 Model 2，纠错级固定为 M）。
 * 仅实现字节模式所需的容量/纠错块/对齐图案/格式与版本信息常量，零依赖、无 DOM。
 */

export const MIN_VERSION = 1;
export const MAX_VERSION = 40;
export const MODE_BYTE = 0b0100;
export const ECL_M_FORMAT_BITS = 0b00;

/** M 级每版本每块纠错码字数（下标 = version - 1）。 */
const EC_CODEWORDS_PER_BLOCK_M = [
  10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28,
  28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
];

/** M 级每版本纠错块数（下标 = version - 1）。 */
const NUM_BLOCKS_M = [
  1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26,
  28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
];

export interface BlockGroups {
  /** 较短数据块个数（数据字少 1 个）。 */
  shortCount: number;
  shortData: number;
  /** 较长数据块个数。 */
  longCount: number;
  longData: number;
  ecPerBlock: number;
}

/** 原始数据模块数（扣除功能图案后的比特数，含余比特）。 */
export function rawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

export function totalCodewords(version: number): number {
  return Math.floor(rawDataModules(version) / 8);
}

export function ecCodewordsPerBlock(version: number): number {
  return EC_CODEWORDS_PER_BLOCK_M[version - 1];
}

export function numBlocks(version: number): number {
  return NUM_BLOCKS_M[version - 1];
}

export function dataCodewords(version: number): number {
  return totalCodewords(version) - ecCodewordsPerBlock(version) * numBlocks(version);
}

/** 字节模式字符计数指示符位宽：版本 1–9 为 8 位，10–40 为 16 位。 */
export function charCountBits(version: number): number {
  return version <= 9 ? 8 : 16;
}

/** 某版本字节模式最多可放字节数。 */
export function byteCapacity(version: number): number {
  return Math.floor((dataCodewords(version) * 8 - 4 - charCountBits(version)) / 8);
}

export function blockGroups(version: number): BlockGroups {
  const blocks = numBlocks(version);
  const data = dataCodewords(version);
  const shortData = Math.floor(data / blocks);
  const longCount = data % blocks;
  return {
    shortCount: blocks - longCount,
    shortData,
    longCount,
    longData: shortData + 1,
    ecPerBlock: ecCodewordsPerBlock(version),
  };
}

/** 对齐图案中心坐标（升序）；版本 1 无对齐图案。 */
export function alignmentPositions(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const result = [6];
  for (let pos = 17 + 4 * version - 7; result.length < count; pos -= step) {
    result.splice(1, 0, pos);
  }
  return result;
}

/** 15 位格式信息（M 级 + 掩码，BCH(15,5) 后 XOR 0x5412）。 */
export function formatInfoBits(mask: number): number {
  const data = (ECL_M_FORMAT_BITS << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return (((data << 10) | rem) ^ 0x5412) & 0x7fff;
}

/** 18 位版本信息（版本 ≥ 7，BCH(18,6)，无 XOR）。 */
export function versionInfoBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}
