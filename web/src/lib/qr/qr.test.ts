/*
 * QR 编码器单测：
 * - 标准容量/对齐/格式/版本信息表；
 * - 版本自动选择、UTF-8、容量上限、稳定性；
 * - 独立解码器（不 import 实现内部）：读格式/版本信息、去掩码、按标准顺序取码字、
 *   反交织、RS 校验子为 0、解析模式/计数/UTF-8 还原原文，并核对功能图案。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  alignmentPositions,
  blockGroups,
  byteCapacity,
  dataCodewords,
  formatInfoBits,
  rawDataModules,
  totalCodewords,
  versionInfoBits,
} from './tables';
import { encodeQr, QrCapacityError, QR_MAX_BYTES } from './index';

const BYTE_CAPACITY_M = [
  14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560, 624, 666,
  711, 779, 857, 911, 997, 1059, 1125, 1190, 1264, 1370, 1452, 1538, 1628, 1722, 1809, 1911, 1989,
  2099, 2213, 2331,
];

const ALIGN_POSITIONS_REF: number[][] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
  [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110],
  [6, 30, 58, 86, 114],
  [6, 34, 62, 90, 118],
  [6, 26, 50, 74, 98, 122],
  [6, 30, 54, 78, 102, 126],
  [6, 26, 52, 78, 104, 130],
  [6, 30, 56, 82, 108, 134],
  [6, 34, 60, 86, 112, 138],
  [6, 30, 58, 86, 114, 142],
  [6, 34, 62, 90, 118, 146],
  [6, 30, 54, 78, 102, 126, 150],
  [6, 24, 50, 76, 102, 128, 154],
  [6, 28, 54, 80, 106, 132, 158],
  [6, 32, 58, 84, 110, 136, 162],
  [6, 26, 54, 82, 110, 138, 166],
  [6, 30, 58, 86, 114, 142, 170],
];

const EC_PER_BLOCK_M = [
  10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28,
  28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
];
const BLOCKS_M = [
  1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26,
  28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
];

// ---------- 独立标准算法（不 import 实现内部） ----------

/** 数据模块总数（标准公式的独立实现）。 */
function rawModulesRef(version: number): number {
  let count = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    count -= (25 * align - 10) * align - 55;
    if (version >= 7) count -= 36;
  }
  return count;
}

function totalRef(version: number): number {
  return Math.floor(rawModulesRef(version) / 8);
}

function dataRef(version: number): number {
  return totalRef(version) - EC_PER_BLOCK_M[version - 1] * BLOCKS_M[version - 1];
}

/** 8 种掩码条件的独立实现（(row, col) 坐标系）。 */
function maskRef(mask: number, row: number, col: number): boolean {
  const product = row * col;
  if (mask === 0) return (row + col) % 2 === 0;
  if (mask === 1) return row % 2 === 0;
  if (mask === 2) return col % 3 === 0;
  if (mask === 3) return (row + col) % 3 === 0;
  if (mask === 4) return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
  if (mask === 5) return (product % 2) + (product % 3) === 0;
  if (mask === 6) return ((product % 2) + (product % 3)) % 2 === 0;
  return (((row + col) % 2) + (product % 3)) % 2 === 0;
}

function bchRemainder(value: number, generator: number, generatorBits: number): number {
  let rem = value;
  for (let i = 0; i < generatorBits; i += 1) {
    rem = (rem << 1) ^ (((rem >>> (generatorBits - 1)) & 1) * generator);
  }
  return rem & ((1 << generatorBits) - 1);
}

function expectedFormatBits(mask: number): number {
  const data = mask; // ECL M = 0b00
  return (((data << 10) | bchRemainder(data, 0x537, 10)) ^ 0x5412) & 0x7fff;
}

function expectedVersionBits(version: number): number {
  return (version << 12) | bchRemainder(version, 0x1f25, 12);
}

const GF_EXP = new Uint8Array(512);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a: number, b: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((b >>> i) & 1) * a;
  }
  return z & 0xff;
}

/** 码字多项式在 α^0..α^(ec-1) 处求值必须全为 0（RS 校验子）。 */
function syndromesZero(codewords: number[], ecLength: number): boolean {
  for (let k = 0; k < ecLength; k += 1) {
    let acc = 0;
    const root = GF_EXP[k];
    for (const c of codewords) acc = gfMul(acc, root) ^ c;
    if (acc !== 0) return false;
  }
  return true;
}

function isFunctionModule(version: number, x: number, y: number): boolean {
  const size = 17 + 4 * version;
  if ((x <= 8 && y <= 8) || (x >= size - 8 && y <= 8) || (y >= size - 8 && x <= 8)) return true;
  if (x === 6 || y === 6) return true;
  const positions = ALIGN_POSITIONS_REF[version - 1];
  const last = positions.length - 1;
  for (let i = 0; i <= last; i += 1) {
    for (let j = 0; j <= last; j += 1) {
      const corner = (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
      if (corner) continue;
      if (Math.abs(x - positions[i]) <= 2 && Math.abs(y - positions[j]) <= 2) return true;
    }
  }
  if (version >= 7) {
    if (x >= size - 11 && x <= size - 9 && y <= 5) return true;
    if (y >= size - 11 && y <= size - 9 && x <= 5) return true;
  }
  return false;
}

function readFormatBits(rows: Uint8Array[], size: number): { first: number; second: number } {
  const bitAt = (x: number, y: number) => (rows[y][x] ? 1 : 0);
  let first = 0;
  for (let i = 0; i <= 5; i += 1) first |= bitAt(8, i) << i;
  first |= bitAt(8, 7) << 6;
  first |= bitAt(8, 8) << 7;
  first |= bitAt(7, 8) << 8;
  for (let i = 9; i < 15; i += 1) first |= bitAt(14 - i, 8) << i;
  let second = 0;
  for (let i = 0; i < 8; i += 1) second |= bitAt(size - 1 - i, 8) << i;
  for (let i = 8; i < 15; i += 1) second |= bitAt(8, size - 15 + i) << i;
  return { first, second };
}

function readVersionBits(rows: Uint8Array[]): number | null {
  const size = rows.length;
  if (size < 45) return null;
  let top = 0;
  let left = 0;
  for (let i = 0; i < 18; i += 1) {
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    top |= (rows[b][a] ? 1 : 0) << i;
    left |= (rows[a][b] ? 1 : 0) << i;
  }
  return top === left ? top : null;
}

function extractCodewords(rows: Uint8Array[], version: number, mask: number): number[] {
  const size = 17 + 4 * version;
  const bits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const y = upward ? size - 1 - vert : vert;
        if (isFunctionModule(version, x, y)) continue;
        const unmasked = rows[y][x] ^ (maskRef(mask, y, x) ? 1 : 0);
        bits.push(unmasked);
      }
    }
  }
  const codewords: number[] = [];
  const total = totalRef(version);
  for (let i = 0; i < total; i += 1) {
    let byte = 0;
    for (let k = 0; k < 8; k += 1) byte = (byte << 1) | bits[i * 8 + k];
    codewords.push(byte);
  }
  return codewords;
}

function deinterleave(codewords: number[], version: number): { data: number[]; ok: boolean } {
  const blocks = BLOCKS_M[version - 1];
  const ecLen = EC_PER_BLOCK_M[version - 1];
  const dataTotal = dataRef(version);
  const shortData = Math.floor(dataTotal / blocks);
  const longCount = dataTotal % blocks;
  const shortCount = blocks - longCount;
  const dataLen = (b: number) => (b < shortCount ? shortData : shortData + 1);
  const dataBlocks: number[][] = Array.from({ length: blocks }, () => []);
  let cursor = 0;
  for (let i = 0; i < shortData + (longCount > 0 ? 1 : 0); i += 1) {
    for (let b = 0; b < blocks; b += 1) {
      if (i < dataLen(b)) dataBlocks[b].push(codewords[cursor++]);
    }
  }
  const ecBlocks: number[][] = Array.from({ length: blocks }, () => []);
  for (let i = 0; i < ecLen; i += 1) {
    for (let b = 0; b < blocks; b += 1) ecBlocks[b].push(codewords[cursor++]);
  }
  let ok = cursor === codewords.length;
  for (let b = 0; b < blocks; b += 1) {
    if (!syndromesZero([...dataBlocks[b], ...ecBlocks[b]], ecLen)) ok = false;
  }
  return { data: dataBlocks.flat(), ok };
}

function parseByteSegment(data: number[], version: number): string {
  const bits: number[] = [];
  for (const byte of data) {
    for (let i = 7; i >= 0; i -= 1) bits.push((byte >>> i) & 1);
  }
  const take = (start: number, count: number) => {
    let value = 0;
    for (let i = 0; i < count; i += 1) value = (value << 1) | bits[start + i];
    return value;
  };
  expect(take(0, 4)).toBe(0b0100);
  const countBits = version <= 9 ? 8 : 16;
  const length = take(4, countBits);
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) bytes[i] = take(4 + countBits + i * 8, 8);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/** 独立还原：校验格式/版本信息与功能图案，解码数据并返回原字符串。 */
function decodeQr(rows: Uint8Array[]): { text: string; version: number; mask: number } {
  const size = rows.length;
  const version = (size - 17) / 4;
  expect(Number.isInteger(version)).toBe(true);
  const format = readFormatBits(rows, size);
  expect(format.first).toBe(format.second);
  const mask = (format.first ^ 0x5412) >>> 10;
  expect(mask).toBeGreaterThanOrEqual(0);
  expect(mask).toBeLessThanOrEqual(7);
  expect(format.first).toBe(expectedFormatBits(mask));
  if (version >= 7) expect(readVersionBits(rows)).toBe(expectedVersionBits(version));
  expect(rows[size - 8][8]).toBe(1);
  const codewords = extractCodewords(rows, version, mask);
  const { data, ok } = deinterleave(codewords, version);
  expect(ok).toBe(true);
  return { text: parseByteSegment(data, version), version, mask };
}

describe('QR 标准表与常量', () => {
  it('M 级字节容量表与标准一致（版本 1–40）', () => {
    for (let v = 1; v <= 40; v += 1) expect(byteCapacity(v), `v${v}`).toBe(BYTE_CAPACITY_M[v - 1]);
    expect(QR_MAX_BYTES).toBe(2331);
  });

  it('对齐图案坐标表与标准一致（版本 1–40）', () => {
    for (let v = 1; v <= 40; v += 1) {
      expect(alignmentPositions(v), `v${v}`).toEqual(ALIGN_POSITIONS_REF[v - 1]);
    }
  });

  it('总码字数与纠错块分组自洽', () => {
    expect(totalCodewords(1)).toBe(26);
    expect(totalCodewords(10)).toBe(346);
    expect(totalCodewords(40)).toBe(3706);
    for (let v = 1; v <= 40; v += 1) {
      const groups = blockGroups(v);
      expect(groups.shortCount * groups.shortData + groups.longCount * groups.longData).toBe(
        dataCodewords(v),
      );
      expect(dataCodewords(v) + groups.ecPerBlock * (groups.shortCount + groups.longCount)).toBe(
        totalCodewords(v),
      );
      expect(rawDataModules(v)).toBeGreaterThanOrEqual(totalCodewords(v) * 8);
      expect(rawDataModules(v) - totalCodewords(v) * 8).toBeLessThan(8);
    }
  });

  it('格式信息为 BCH(15,5)+0x5412，M 级指示位为 00', () => {
    expect(formatInfoBits(0)).toBe(0x5412);
    for (let mask = 0; mask < 8; mask += 1) {
      const bits = formatInfoBits(mask);
      expect(bits).toBe(expectedFormatBits(mask));
      expect(bits >>> 15).toBe(0);
      expect((bits ^ 0x5412) >>> 10).toBe(mask);
    }
  });

  it('版本信息为 BCH(18,6)，版本 7 = 0x07C94', () => {
    expect(versionInfoBits(7)).toBe(0x07c94);
    for (let v = 7; v <= 40; v += 1) {
      expect(versionInfoBits(v), `v${v}`).toBe(expectedVersionBits(v));
      expect(versionInfoBits(v) >>> 18).toBe(0);
    }
  });
});

describe('encodeQr：版本选择与容量边界', () => {
  it('按字节长度自动选择最小版本 1–40，超 2331 字节抛固定错误', () => {
    for (let v = 1; v <= 40; v += 1) {
      const capacity = BYTE_CAPACITY_M[v - 1];
      const exact = encodeQr('a'.repeat(capacity));
      expect(exact.version, `cap v${v}`).toBe(v);
      expect(exact.size).toBe(17 + 4 * v);
      if (v < 40) {
        expect(encodeQr('a'.repeat(capacity + 1)).version, `cap+1 v${v}`).toBe(v + 1);
      }
    }
    expect(() => encodeQr('a'.repeat(2332))).toThrow(QrCapacityError);
    expect(() => encodeQr('a'.repeat(2332))).toThrow('链接过长，无法生成二维码');
    expect(() => encodeQr('a'.repeat(5000))).toThrow(QrCapacityError);
  }, 30000);

  it('UTF-8 按字节计版本（中文/emoji 不按字符数）', () => {
    expect(encodeQr('中'.repeat(4)).version).toBe(1);
    expect(encodeQr('中'.repeat(5)).version).toBe(2);
    expect(encodeQr('😀'.repeat(3)).version).toBe(1);
    expect(encodeQr('😀'.repeat(4)).version).toBe(2);
    expect(encodeQr('中'.repeat(14)).version).toBe(3);
    expect(encodeQr('中'.repeat(15)).version).toBe(4);
  });

  it('同输入输出稳定且掩码在 0–7', () => {
    const text = 'https://deck.example.test/sub/demo?token=' + 'k'.repeat(51);
    const a = encodeQr(text);
    const b = encodeQr(text);
    expect(a.mask).toBe(b.mask);
    expect(a.version).toBe(b.version);
    expect(a.rows.map((row) => Array.from(row))).toEqual(b.rows.map((row) => Array.from(row)));
    expect(a.mask).toBeGreaterThanOrEqual(0);
    expect(a.mask).toBeLessThanOrEqual(7);
  });
});

describe('encodeQr：容量预检（F-4 守卫）', () => {
  it('超长输入在容量预检直接抛 QrCapacityError，不调用 TextEncoder.encode', () => {
    const spy = vi.spyOn(TextEncoder.prototype, 'encode');
    try {
      for (const text of ['a'.repeat(QR_MAX_BYTES + 1), '😀'.repeat(1200), 'x'.repeat(5000)]) {
        let caught: unknown;
        try {
          encodeQr(text);
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(QrCapacityError);
        expect((caught as QrCapacityError).code).toBe('qr_capacity');
        expect((caught as Error).message).toBe('链接过长，无法生成二维码');
      }
      expect(spy).not.toHaveBeenCalled();
      expect(encodeQr('a'.repeat(QR_MAX_BYTES)).version).toBe(40);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('字符数 ≤2331 但 UTF-8 字节数超限仍抛 QrCapacityError（预检不放宽字节语义）', () => {
    const wide = '中'.repeat(778);
    expect(wide.length).toBeLessThanOrEqual(QR_MAX_BYTES);
    expect(new TextEncoder().encode(wide).length).toBeGreaterThan(QR_MAX_BYTES);
    expect(() => encodeQr(wide)).toThrow(QrCapacityError);
    const emoji = '😀'.repeat(600);
    expect(emoji.length).toBeLessThanOrEqual(QR_MAX_BYTES);
    expect(new TextEncoder().encode(emoji).length).toBeGreaterThan(QR_MAX_BYTES);
    expect(() => encodeQr(emoji)).toThrow('链接过长，无法生成二维码');
  });
});

describe('encodeQr：独立解码还原原文', () => {
  const samples: Array<[string, string]> = [
    ['短链接', 'https://deck.example.test/sub/demo'],
    ['格式链接', 'https://subdeck.example.com/sub/demo?target=sing-box'],
    [
      '51 位 token 链接',
      'https://subdeck.example.com/sub/demo?full=1&target=quantumultx&token=' + 'k'.repeat(51),
    ],
    ['UTF-8 链接', 'https://deck.example.test/sub/测试?x=😀&y=中文'],
    ['空串', ''],
    ['特殊字符', 'https://example.test/sub/a?x=1&b=%20%2F#frag()~*'],
    ['约 600 字符', 'https://deck.example.test/sub/' + 'abcdefghij'.repeat(60)],
    ['容量上限 2331', 'a'.repeat(2331)],
  ];

  for (const [name, text] of samples) {
    it(`解码 ${name}`, () => {
      const qr = encodeQr(text);
      const decoded = decodeQr(qr.rows);
      expect(decoded.text).toBe(text);
      expect(decoded.version).toBe(qr.version);
      expect(decoded.mask).toBe(qr.mask);
    }, 15000);
  }
});

describe('encodeQr：真实 URL 长度与功能图案', () => {
  it('真实 URL 长度（约 200 字符）落在合理版本区间', () => {
    const url =
      'https://subdeck.example.com/sub/my-aggregate?full=1&target=mihomo&token=' + 'T'.repeat(51);
    const qr = encodeQr(url);
    const bytes = new TextEncoder().encode(url).length;
    const expectedVersion = BYTE_CAPACITY_M.findIndex((capacity) => capacity >= bytes) + 1;
    expect(bytes).toBeGreaterThanOrEqual(100);
    expect(qr.version).toBe(expectedVersion);
    expect(qr.version).toBeGreaterThanOrEqual(8);
    expect(qr.version).toBeLessThanOrEqual(12);
    expect(decodeQr(qr.rows).text).toBe(url);
  });

  it('功能图案：定位/定时/暗模块/版本信息不随掩码破坏', () => {
    const qr = encodeQr('https://deck.example.test/sub/demo');
    const size = qr.size;
    const at = (x: number, y: number) => qr.rows[y][x];
    const expectedFinder = (dx: number, dy: number) => {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      return dist !== 2 ? 1 : 0;
    };
    for (const [ox, oy] of [
      [0, 0],
      [size - 7, 0],
      [0, size - 7],
    ]) {
      for (let dy = 0; dy < 7; dy += 1) {
        for (let dx = 0; dx < 7; dx += 1) {
          expect(at(ox + dx, oy + dy)).toBe(expectedFinder(dx - 3, dy - 3));
        }
      }
    }
    for (let i = 8; i < size - 8; i += 1) {
      expect(at(i, 6)).toBe(i % 2 === 0 ? 1 : 0);
      expect(at(6, i)).toBe(i % 2 === 0 ? 1 : 0);
    }
    expect(at(8, size - 8)).toBe(1);
  });
});
