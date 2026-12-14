export type DiffKind = 'same' | 'add' | 'del';

export interface DiffRow {
  kind: DiffKind;
  text: string;
}

const MAX_DIFF_LINES = 400;

function clampLines(text: string): string[] {
  const lines = String(text ?? '').split('\n');
  if (lines.length <= MAX_DIFF_LINES) return lines;
  return [...lines.slice(0, MAX_DIFF_LINES), '…（内容过长，差异预览已截断）'];
}

/** 前端只做逐行 diff 展示，不改变提案内容；大文本按行数截断，避免卡住页面。 */
export function diffLines(before: string, after: string): DiffRow[] {
  const left = clampLines(before);
  const right = clampLines(after);
  const table: number[][] = Array.from({ length: left.length + 1 }, () =>
    new Array<number>(right.length + 1).fill(0),
  );
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i][j] =
        left[i] === right[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      rows.push({ kind: 'same', text: left[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      rows.push({ kind: 'del', text: left[i] });
      i += 1;
    } else {
      rows.push({ kind: 'add', text: right[j] });
      j += 1;
    }
  }
  while (i < left.length) rows.push({ kind: 'del', text: left[i++] });
  while (j < right.length) rows.push({ kind: 'add', text: right[j++] });
  return rows;
}

export function diffStats(rows: DiffRow[]): { adds: number; dels: number } {
  return {
    adds: rows.filter((row) => row.kind === 'add').length,
    dels: rows.filter((row) => row.kind === 'del').length,
  };
}
