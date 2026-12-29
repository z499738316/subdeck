/**
 * SafeMarkdown 块级解析（批次 4，M-R7 / M-R10）：逐行状态机产出白名单元素；
 * 围栏代码块、标题、表格、列表、段落各由 consume* 函数消费若干行，
 * 每个块占一个 key 序号，key 序列与原文一致。拆分自 safe-markdown.tsx（只挪结构）。
 */
import * as React from 'react';
import { parseInline, type NodeBudget } from './inline';
import { consumeTable } from './table';

/** 输入长度上限（M-R7）：超限整段降级为纯文本段落。 */
export const MAX_INPUT_CHARS = 20_000;
/** 列表嵌套深度上限。 */
const MAX_LIST_DEPTH = 4;
/** 单行长度上限：超长行按纯文本截断保护（导出/正文组件预检同口径）。 */
export const MAX_LINE_CHARS = 4_000;
/**
 * 显式节点数上限（M-R7 返工）：块元素 + 行内节点合计超限即整段降级为纯文本段落，
 * 不再只靠 20k 输入长度的隐式上界（密集行内语法的文本可在 20k 内产出约 1 万节点）。
 */
export const MAX_RENDER_NODES = 1_200;

interface BlockLine {
  text: string;
  indent: number;
}

/** 单个块级的消费结果：element 为块元素，next 为后续行起点。 */
interface BlockConsume {
  element: React.ReactElement;
  next: number;
}

function splitLines(content: string): BlockLine[] {
  return content.split('\n').map((line) => {
    const clipped = line.length > MAX_LINE_CHARS ? line.slice(0, MAX_LINE_CHARS) : line;
    const indentMatch = /^ {0,8}/.exec(clipped);
    const indent = indentMatch ? Math.min(indentMatch[0].length, 8) : 0;
    return { text: clipped.slice(indent), indent };
  });
}

/** 代码块：围栏内原样文本（M-R6：不高亮、不解析）。 */
function renderCodeBlock(lines: string[], key: string): React.ReactElement {
  return (
    <pre
      key={key}
      className="overflow-x-auto rounded-sm bg-code-bg p-2.5 font-mono text-code focus-visible:outline-2 focus-visible:outline-focus-ring"
      // 滚动容器可聚焦是 02-ui §10.5-3 的键盘可达性要求（长代码块横向滚动）。
      /* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 代码块横向滚动容器可聚焦（02-ui §10.5-3 键盘可达） */
      tabIndex={0}
    >
      <code>{lines.join('\n')}</code>
    </pre>
  );
}

/** 消费围栏代码块：收集到闭合围栏（或 EOF）。 */
function consumeCodeFence(lines: BlockLine[], start: number, seq: number): BlockConsume | null {
  if (!lines[start].text.startsWith('```')) return null;
  const buffer: string[] = [];
  let index = start + 1;
  while (index < lines.length && !lines[index].text.startsWith('```')) {
    buffer.push(lines[index].text);
    index += 1;
  }
  index += 1; // 跳过闭合围栏（或 EOF）
  return { element: renderCodeBlock(buffer, `b${seq}`), next: index };
}

/** 消费标题：渲染为加粗段落，不占标题层级（页面 h1 → 卡片 h2 → 提案 h3）。 */
function consumeHeading(
  lines: BlockLine[],
  start: number,
  seq: number,
  budget: NodeBudget,
): BlockConsume | null {
  const heading = /^#{1,6}\s+(.*)$/.exec(lines[start].text);
  if (heading === null) return null;
  return {
    element: (
      <p key={`h${seq}`} className="font-semibold">
        {parseInline(heading[1], `h${seq}`, budget)}
      </p>
    ),
    next: start + 1,
  };
}

/** 列表项收集：连续列表行折叠为层级数组；起始行不是列表返回 null。 */
function collectListItems(
  lines: BlockLine[],
  start: number,
): Array<{ indent: number; ordered: boolean; text: string }> | null {
  if (/^([-*]|\d{1,3}[.)])\s+(.*)$/.exec(lines[start].text) === null) return null;
  const items: Array<{ indent: number; ordered: boolean; text: string }> = [];
  let index = start;
  while (index < lines.length) {
    const current = lines[index];
    const match = /^([-*]|\d{1,3}[.)])\s+(.*)$/.exec(current.text);
    if (match === null) break;
    items.push({
      indent: current.indent,
      ordered: /^\d/.test(match[1]),
      text: match[2],
    });
    index += 1;
  }
  return items;
}

/** 列表渲染：嵌套按缩进层级，深度封顶（M-R7）。 */
function renderList(
  items: Array<{ indent: number; ordered: boolean; text: string }>,
  key: string,
  budget: NodeBudget,
): React.ReactElement {
  const buildLevel = (
    start: number,
    depth: number,
    baseIndent: number,
  ): [React.ReactElement[], number] => {
    const children: React.ReactElement[] = [];
    let cursor = start;
    while (cursor < items.length) {
      const item = items[cursor];
      if (depth < MAX_LIST_DEPTH && item.indent > baseIndent) {
        const [nested, next] = buildLevel(cursor, depth + 1, item.indent);
        if (children.length > 0) {
          const prev = children[children.length - 1] as React.ReactElement<{
            children?: React.ReactNode;
          }>;
          children[children.length - 1] = React.cloneElement(prev, undefined, [
            ...(Array.isArray(prev.props.children) ? prev.props.children : [prev.props.children]),
            <ul key={`${key}-n${cursor}`} className="ml-4 list-disc">
              {nested}
            </ul>,
          ]);
        } else {
          children.push(<li key={`${key}-ln${cursor}`}>{nested}</li>);
          budget.nodes += 1;
        }
        cursor = next;
        continue;
      }
      if (item.indent < baseIndent && cursor > start) break;
      children.push(
        <li key={`${key}-l${cursor}`}>{parseInline(item.text, `${key}-li${cursor}`, budget)}</li>,
      );
      budget.nodes += 1; // 列表项 li 计入节点预算（M-R7）
      cursor += 1;
    }
    return [children, cursor];
  };
  const [top] = buildLevel(0, 0, items[0].indent);
  const ordered = items[0].ordered;
  const ListTag = ordered ? 'ol' : 'ul';
  return (
    <ListTag key={key} className={ordered ? 'ml-5 list-decimal' : 'ml-5 list-disc'}>
      {top}
    </ListTag>
  );
}

/** 消费列表块：起始行是列表项才消费；否则返回 null。 */
function consumeList(
  lines: BlockLine[],
  start: number,
  seq: number,
  budget: NodeBudget,
): BlockConsume | null {
  const items = collectListItems(lines, start);
  if (items === null) return null;
  return { element: renderList(items, `ul${seq}`, budget), next: start + items.length };
}

/** 消费段落：合并连续非空行（到空行或围栏为止）；恒成功（兜底块）。 */
function consumeParagraph(
  lines: BlockLine[],
  start: number,
  seq: number,
  budget: NodeBudget,
): BlockConsume {
  const paragraph: string[] = [lines[start].text];
  let index = start + 1;
  while (
    index < lines.length &&
    lines[index].text.trim() !== '' &&
    !lines[index].text.startsWith('```')
  ) {
    paragraph.push(lines[index].text);
    index += 1;
  }
  return {
    element: <p key={`p${seq}`}>{parseInline(paragraph.join(' '), `p${seq}`, budget)}</p>,
    next: index,
  };
}

/** 块级解析结果：blocks 为白名单元素；degraded 表示整段因超限降级为纯文本（同一实现信号）。 */
export interface MarkdownRenderResult {
  blocks: React.ReactElement[];
  degraded: boolean;
}

function overflowParagraph(content: string): React.ReactElement {
  return (
    <p key="overflow" className="whitespace-pre-wrap break-words">
      {content}
    </p>
  );
}

/** 块级解析：逐行状态机（M-R10），产出白名单元素并报告是否降级（M-R7）。 */
export function renderMarkdownResult(content: string): MarkdownRenderResult {
  if (content.length > MAX_INPUT_CHARS) {
    // 超限整段降级纯文本（M-R7）。
    return { blocks: [overflowParagraph(content)], degraded: true };
  }
  const lines = splitLines(content);
  const blocks: React.ReactElement[] = [];
  const budget: NodeBudget = { nodes: 0 };
  let index = 0;
  let seq = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.text.trim() === '') {
      index += 1;
      continue;
    }
    const consumed =
      consumeCodeFence(lines, index, seq) ??
      consumeHeading(lines, index, seq, budget) ??
      consumeTable(lines, index, seq, budget) ??
      consumeList(lines, index, seq, budget) ??
      consumeParagraph(lines, index, seq, budget);
    blocks.push(consumed.element);
    budget.nodes += 1; // 块元素本身计入节点预算
    index = consumed.next;
    seq += 1;
    if (budget.nodes > MAX_RENDER_NODES) {
      // 显式节点数超限：整段降级为纯文本段落（M-R7 返工：有界，不渲染上千节点）。
      return { blocks: [overflowParagraph(content)], degraded: true };
    }
  }
  return { blocks, degraded: false };
}

/** 块级解析：逐行状态机（M-R10），产出白名单元素（兼容出口，行为不变）。 */
export function renderMarkdownBlocks(content: string): React.ReactElement[] {
  return renderMarkdownResult(content).blocks;
}
