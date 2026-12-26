/**
 * SafeMarkdown 表格块（批次 4，M-R6 / M-R7）：表头行 + 分隔行 + 数据行；
 * 列数超限或表头不合法返回 null（走普通段落）；单元格都走行内白名单。
 * 拆分自 safe-markdown.tsx（只挪结构，不改行为与 key 序列）。
 */
import * as React from 'react';
import { parseInline, type NodeBudget } from './inline';

/** 表格列数上限；超出按普通段落渲染。 */
export const MAX_TABLE_COLUMNS = 12;

/** 表格行拆分：| a | b | 形态；列数超限返回 null。 */
export function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  const cells = trimmed
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
  if (cells.length < 1 || cells.length > MAX_TABLE_COLUMNS) return null;
  return cells;
}

export function isTableDivider(line: string): boolean {
  return /^\|(\s*:?-{1,20}:?\s*\|)+$/.test(line.trim());
}

/** 渲染表格：外层横向滚动容器可聚焦（02-ui §10.5-3）。 */
function renderTable(
  header: string[],
  rows: string[][],
  seq: number,
  budget?: NodeBudget,
): React.ReactElement {
  return (
    <div
      key={`t${seq}`}
      className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-focus-ring"
      /* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 宽表格横向滚动容器可聚焦（02-ui §10.5-3） */
      tabIndex={0}
    >
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {header.map((cell, cellIndex) => (
              <th
                key={cellIndex}
                className="border border-border-soft px-2 py-1 text-left font-medium"
              >
                {parseInline(cell, `th${seq}-${cellIndex}`, budget)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="border border-border-soft px-2 py-1 align-top">
                  {parseInline(cell, `td${seq}-${rowIndex}-${cellIndex}`, budget)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 消费表格块：起始行是表头且下一行是分隔行才消费；否则返回 null。 */
export function consumeTable(
  lines: Array<{ text: string }>,
  start: number,
  seq: number,
  budget?: NodeBudget,
): { element: React.ReactElement; next: number } | null {
  const line = lines[start];
  if (
    !line.text.startsWith('|') ||
    start + 1 >= lines.length ||
    !isTableDivider(lines[start + 1].text)
  ) {
    return null;
  }
  const header = splitTableRow(line.text);
  if (header === null) return null;
  const rows: string[][] = [];
  let index = start + 2;
  while (index < lines.length && lines[index].text.startsWith('|')) {
    const row = splitTableRow(lines[index].text);
    if (row === null) break;
    rows.push(row);
    index += 1;
  }
  return { element: renderTable(header, rows, seq, budget), next: index };
}
