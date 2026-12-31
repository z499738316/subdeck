/*
 * QR 矩阵构建：功能图案（定位/分隔/定时/对齐/暗模块）、数据放置、8 种掩码评分择优、
 * 格式信息与版本信息写入。纯矩阵运算，不依赖 DOM。
 */
import { alignmentPositions, formatInfoBits, versionInfoBits } from './tables';
import { applyMask, MASK_COUNT, penaltyScore } from './mask';

export interface Grid {
  version: number;
  size: number;
  modules: Uint8Array[];
  reserved: boolean[][];
}

export interface BuiltMatrix {
  version: number;
  size: number;
  mask: number;
  modules: Uint8Array[];
}

function createGrid(version: number): Grid {
  const size = 17 + 4 * version;
  const modules: Uint8Array[] = [];
  const reserved: boolean[][] = [];
  for (let y = 0; y < size; y += 1) {
    modules.push(new Uint8Array(size));
    reserved.push(new Array<boolean>(size).fill(false));
  }
  return { version, size, modules, reserved };
}

function setFunction(grid: Grid, x: number, y: number, dark: boolean): void {
  grid.modules[y][x] = dark ? 1 : 0;
  grid.reserved[y][x] = true;
}

/** 定位图案（7×7）+ 分隔符（1 模块宽浅色环）：以中心坐标绘制。 */
function drawFinder(grid: Grid, cx: number, cy: number): void {
  for (let dy = -4; dy <= 4; dy += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || x >= grid.size || y < 0 || y >= grid.size) continue;
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      setFunction(grid, x, y, dist !== 2 && dist !== 4);
    }
  }
}

/** 对齐图案 5×5：外圈深色、内圈浅色、中心深色。 */
function drawAlignment(grid: Grid, cx: number, cy: number): void {
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      setFunction(grid, cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
}

function drawTimingPatterns(grid: Grid): void {
  for (let i = 0; i < grid.size; i += 1) {
    setFunction(grid, 6, i, i % 2 === 0);
    setFunction(grid, i, 6, i % 2 === 0);
  }
}

/** 两份 15 位格式信息 + 固定暗模块（暗模块位于 (8, size-8)）。 */
function drawFormatBits(grid: Grid, mask: number): void {
  const bits = formatInfoBits(mask);
  const bit = (i: number) => Boolean((bits >>> i) & 1);
  for (let i = 0; i <= 5; i += 1) setFunction(grid, 8, i, bit(i));
  setFunction(grid, 8, 7, bit(6));
  setFunction(grid, 8, 8, bit(7));
  setFunction(grid, 7, 8, bit(8));
  for (let i = 9; i < 15; i += 1) setFunction(grid, 14 - i, 8, bit(i));
  for (let i = 0; i < 8; i += 1) setFunction(grid, grid.size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i += 1) setFunction(grid, 8, grid.size - 15 + i, bit(i));
  setFunction(grid, 8, grid.size - 8, true);
}

/** 版本 ≥ 7 的两份 18 位版本信息。 */
function drawVersionBits(grid: Grid): void {
  if (grid.version < 7) return;
  const bits = versionInfoBits(grid.version);
  for (let i = 0; i < 18; i += 1) {
    const dark = Boolean((bits >>> i) & 1);
    const a = grid.size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    setFunction(grid, a, b, dark);
    setFunction(grid, b, a, dark);
  }
}

function drawFunctionPatterns(grid: Grid): void {
  drawTimingPatterns(grid);
  drawFinder(grid, 3, 3);
  drawFinder(grid, grid.size - 4, 3);
  drawFinder(grid, 3, grid.size - 4);
  const positions = alignmentPositions(grid.version);
  const last = positions.length - 1;
  for (let i = 0; i <= last; i += 1) {
    for (let j = 0; j <= last; j += 1) {
      const corner = (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
      if (!corner) drawAlignment(grid, positions[i], positions[j]);
    }
  }
  drawFormatBits(grid, 0);
  drawVersionBits(grid);
}

/** 按两列一组之字形放置码字比特（跳过功能模块；余比特保持浅色）。 */
function placeData(grid: Grid, codewords: Uint8Array): void {
  const { size, modules, reserved } = grid;
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size && bitIndex < totalBits; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const y = upward ? size - 1 - vert : vert;
        if (reserved[y][x] || bitIndex >= totalBits) continue;
        const byte = codewords[bitIndex >>> 3];
        modules[y][x] = (byte >>> (7 - (bitIndex & 7))) & 1;
        bitIndex += 1;
      }
    }
  }
}

/** 构建完整矩阵：依次遍历 8 种掩码，取标准罚分最低者（并列取较小掩码号）。 */
export function buildMatrix(version: number, codewords: Uint8Array): BuiltMatrix {
  const grid = createGrid(version);
  drawFunctionPatterns(grid);
  placeData(grid, codewords);
  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < MASK_COUNT; mask += 1) {
    applyMask(grid.modules, grid.reserved, mask);
    drawFormatBits(grid, mask);
    const penalty = penaltyScore(grid.modules, grid.size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
    }
    applyMask(grid.modules, grid.reserved, mask);
  }
  applyMask(grid.modules, grid.reserved, bestMask);
  drawFormatBits(grid, bestMask);
  return { version, size: grid.size, mask: bestMask, modules: grid.modules };
}
