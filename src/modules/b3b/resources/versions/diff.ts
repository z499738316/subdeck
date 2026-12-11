/*
 * 资源版本 diff 域（S4-14 自 src/versions.js 原样移出）。
 * splitLines 与脱敏仍由根门面持有；本文件不复制共享实现，也不反向 import 门面。
 */
import type { DisplayLine } from './redact.js';
import type { VersionPayload } from './payload.js';

const MAX_DIFF_ROWS = 600;
const MAX_LCS_CELLS = 4_000_000;

/** LCS 前缀/中段参数（行数组与矩阵宽度）。 */
type LcsMidArgs = {
  aMid: string[];
  bMid: string[];
  prefix: number;
  maxCells: number;
  ops: DiffOp[];
};

/** 归一化 diff 操作：equal/del/add 带行号，gap 只带折叠数量。 */
type DiffOp =
  | { type: 'equal'; line: string; oldIndex: number; newIndex: number }
  | { type: 'del'; line: string; oldIndex: number; newIndex: null }
  | { type: 'add'; line: string; oldIndex: null; newIndex: number }
  | { type: 'gap'; count: number };

/** 展示行：行号按显示顺序递增，敏感行只标记不返回原值。 */
type DiffLine =
  | { type: 'equal'; oldNo: number; newNo: number; text: string; sensitive: boolean }
  | { type: 'del'; oldNo: number; newNo: null; text: string; sensitive: boolean }
  | { type: 'add'; oldNo: null; newNo: number; text: string; sensitive: boolean }
  | { type: 'gap'; count: number };

/** 展示行数组（逐行脱敏结果）。 */
type Lines = DisplayLine[];

/** diff 行结果（版本接口直接下发）。 */
export type DiffLinesResult = {
  lines: DiffLine[];
  addedLines: number;
  removedLines: number;
  truncated: boolean;
  sensitive: boolean;
};

/** 工厂注入：拆行与逐行脱敏展示（由同一域实现，避免复制）。 */
export type DiffLineDeps = {
  splitLines: (text: unknown) => string[];
  buildLineDisplay: (text: unknown) => DisplayLine[];
};

/** LCS 矩阵参数（中段行数组与矩阵维度）。 */
type LcsMatrixArgs = {
  aMid: string[];
  bMid: string[];
  n: number;
  m: number;
  width: number;
};

function buildLcsMatrix({ aMid, bMid, n, m, width }: LcsMatrixArgs) {
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] =
        aMid[i] === bMid[j]
          ? dp[(i + 1) * width + (j + 1)] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
    }
  }
  return dp;
}

function lcsMidOps({ aMid, bMid, prefix, maxCells, ops }: LcsMidArgs) {
  let adds = 0;
  let dels = 0;
  let truncated = false;

  if (aMid.length * bMid.length <= maxCells) {
    const n = aMid.length;
    const m = bMid.length;
    const width = m + 1;
    const dp = buildLcsMatrix({ aMid, bMid, n, m, width });
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) {
        ops.push({
          type: 'equal',
          line: aMid[i],
          oldIndex: prefix + i,
          newIndex: prefix + j,
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
        ops.push({ type: 'del', line: aMid[i], oldIndex: prefix + i, newIndex: null });
        dels += 1;
        i += 1;
      } else {
        ops.push({ type: 'add', line: bMid[j], oldIndex: null, newIndex: prefix + j });
        adds += 1;
        j += 1;
      }
    }
    while (i < n) {
      ops.push({ type: 'del', line: aMid[i], oldIndex: prefix + i, newIndex: null });
      dels += 1;
      i += 1;
    }
    while (j < m) {
      ops.push({ type: 'add', line: bMid[j], oldIndex: null, newIndex: prefix + j });
      adds += 1;
      j += 1;
    }
  } else {
    truncated = true;
    for (let i = 0; i < aMid.length; i += 1) {
      ops.push({ type: 'del', line: aMid[i], oldIndex: prefix + i, newIndex: null });
      dels += 1;
    }
    for (let j = 0; j < bMid.length; j += 1) {
      ops.push({ type: 'add', line: bMid[j], oldIndex: null, newIndex: prefix + j });
      adds += 1;
    }
  }
  return { ops, adds, dels, truncated };
}

export function lcsOps(a: string[], b: string[], maxCells = MAX_LCS_CELLS) {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ type: 'equal', line: a[i], oldIndex: i, newIndex: i });
  }

  const diff = lcsMidOps({ aMid, bMid, prefix, maxCells, ops });

  for (let i = a.length - suffix; i < a.length; i += 1) {
    ops.push({ type: 'equal', line: a[i], oldIndex: i, newIndex: b.length - (a.length - i) });
  }

  return {
    ops,
    adds: diff.adds,
    dels: diff.dels,
    truncated: diff.truncated,
    changed: diff.adds + diff.dels > 0,
  };
}

function collapseOps(ops: DiffOp[]) {
  const rows: DiffOp[] = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i].type !== 'equal') {
      rows.push(ops[i]);
      i += 1;
      continue;
    }
    let j = i;
    while (j < ops.length && ops[j].type === 'equal') j += 1;
    const run = ops.slice(i, j);
    if (run.length > 8) {
      rows.push(run[0], run[1]);
      rows.push({ type: 'gap', count: run.length - 4 });
      rows.push(run[run.length - 2], run[run.length - 1]);
    } else {
      rows.push(...run);
    }
    i = j;
  }
  return rows;
}

function diffDisplayRows(rows: DiffOp[], fromDisplay: Lines, toDisplay: Lines, lines: DiffLine[]) {
  let oldNo = 1;
  let newNo = 1;
  let shown = 0;
  let limited = false;
  let sensitive = false;

  for (const row of rows) {
    if (row.type === 'gap') {
      oldNo += row.count;
      newNo += row.count;
      lines.push({ type: 'gap', count: row.count });
      continue;
    }
    if (shown >= MAX_DIFF_ROWS) {
      limited = true;
      break;
    }
    if (row.type === 'equal') {
      const display = toDisplay[row.newIndex] || { text: row.line, sensitive: false };
      sensitive = sensitive || display.sensitive;
      lines.push({
        type: 'equal',
        oldNo,
        newNo,
        text: display.text,
        sensitive: display.sensitive,
      });
      oldNo += 1;
      newNo += 1;
    } else if (row.type === 'del') {
      const display = fromDisplay[row.oldIndex] || { text: row.line, sensitive: false };
      sensitive = sensitive || display.sensitive;
      lines.push({
        type: 'del',
        oldNo,
        newNo: null,
        text: display.text,
        sensitive: display.sensitive,
      });
      oldNo += 1;
    } else {
      const display = toDisplay[row.newIndex] || { text: row.line, sensitive: false };
      sensitive = sensitive || display.sensitive;
      lines.push({
        type: 'add',
        oldNo: null,
        newNo,
        text: display.text,
        sensitive: display.sensitive,
      });
      newNo += 1;
    }
    shown += 1;
  }
  return { limited, sensitive };
}

export function createDiffLinesForPayload({ splitLines, buildLineDisplay }: DiffLineDeps) {
  return function diffLinesForPayload(
    fromPayload: VersionPayload | null | undefined,
    toPayload: VersionPayload | null | undefined,
  ): DiffLinesResult {
    const fromLines = splitLines(fromPayload?.content || '');
    const toLines = splitLines(toPayload?.content || '');
    const diff = lcsOps(fromLines, toLines);
    if (!diff.changed) {
      return {
        lines: [],
        addedLines: 0,
        removedLines: 0,
        truncated: diff.truncated,
        sensitive: false,
      };
    }

    const fromDisplay = buildLineDisplay(fromPayload?.content || '');
    const toDisplay = buildLineDisplay(toPayload?.content || '');
    const rows = collapseOps(diff.ops);
    const lines: DiffLine[] = [];
    const { limited, sensitive } = diffDisplayRows(rows, fromDisplay, toDisplay, lines);

    const truncated = diff.truncated || limited;
    if (truncated) lines.push({ type: 'gap', count: 0 });

    return {
      lines,
      addedLines: diff.adds,
      removedLines: diff.dels,
      truncated,
      sensitive,
    };
  };
}
