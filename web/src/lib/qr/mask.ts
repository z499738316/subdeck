/*
 * QR 掩码模式（0–7）与 4 项标准罚分（N1 连续、N2 2×2 同色、N3 类定位图案、N4 明暗比例）。
 * 罚分口径与 ISO/IEC 18004 一致（含行/列首尾视为浅色静区的类定位图案计数）。
 */

export const MASK_COUNT = 8;
const PENALTY_N1 = 3;
const PENALTY_N2 = 3;
const PENALTY_N3 = 40;
const PENALTY_N4 = 10;

/** 某掩码在 (row, col) 处是否翻转数据模块。 */
export function maskApplies(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

/** 对非功能模块应用掩码（同一掩码调用两次即还原）。 */
export function applyMask(modules: Uint8Array[], reserved: boolean[][], mask: number): void {
  for (let y = 0; y < modules.length; y += 1) {
    for (let x = 0; x < modules.length; x += 1) {
      if (!reserved[y][x] && maskApplies(mask, y, x)) modules[y][x] ^= 1;
    }
  }
}

function finderPatternCount(hist: number[]): number {
  const n = hist[1];
  const core = n > 0 && hist[2] === n && hist[3] === n * 3 && hist[4] === n && hist[5] === n;
  let count = 0;
  if (core && hist[0] >= n * 4 && hist[6] >= n) count += 1;
  if (core && hist[6] >= n * 4 && hist[0] >= n) count += 1;
  return count;
}

function addRunHistory(runLength: number, hist: number[], size: number): void {
  const length = hist[0] === 0 ? runLength + size : runLength;
  hist.pop();
  hist.unshift(length);
}

function terminateRun(
  currentColor: number,
  runLength: number,
  hist: number[],
  size: number,
): number {
  let length = runLength;
  if (currentColor === 1) {
    addRunHistory(length, hist, size);
    length = 0;
  }
  addRunHistory(length + size, hist, size);
  return finderPatternCount(hist);
}

function scanLinePenalty(line: Uint8Array, size: number): number {
  let total = 0;
  let runColor = 0;
  let runLength = 0;
  const hist = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < size; i += 1) {
    const color = line[i];
    if (color === runColor) {
      runLength += 1;
      if (runLength === 5) total += PENALTY_N1;
      else if (runLength > 5) total += 1;
      continue;
    }
    addRunHistory(runLength, hist, size);
    if (runColor === 0) total += finderPatternCount(hist) * PENALTY_N3;
    runColor = color;
    runLength = 1;
  }
  total += terminateRun(runColor, runLength, hist, size) * PENALTY_N3;
  return total;
}

function penaltyRuns(modules: Uint8Array[], size: number): number {
  let total = 0;
  const column = new Uint8Array(size);
  for (let y = 0; y < size; y += 1) total += scanLinePenalty(modules[y], size);
  for (let x = 0; x < size; x += 1) {
    for (let y = 0; y < size; y += 1) column[y] = modules[y][x];
    total += scanLinePenalty(column, size);
  }
  return total;
}

function penaltyBlocks(modules: Uint8Array[], size: number): number {
  let total = 0;
  for (let y = 0; y < size - 1; y += 1) {
    const row = modules[y];
    const next = modules[y + 1];
    for (let x = 0; x < size - 1; x += 1) {
      const color = row[x];
      if (color === row[x + 1] && color === next[x] && color === next[x + 1]) {
        total += PENALTY_N2;
      }
    }
  }
  return total;
}

function penaltyBalance(modules: Uint8Array[], size: number): number {
  let dark = 0;
  for (const row of modules) {
    for (let x = 0; x < size; x += 1) dark += row[x];
  }
  const total = size * size;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  return k * PENALTY_N4;
}

/** 当前矩阵（已含格式信息）的总罚分。 */
export function penaltyScore(modules: Uint8Array[], size: number): number {
  return penaltyRuns(modules, size) + penaltyBlocks(modules, size) + penaltyBalance(modules, size);
}
