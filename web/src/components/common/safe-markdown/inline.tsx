/**
 * SafeMarkdown 行内解析（批次 4，M-R6 / M-R10）：索引推进扫描行内代码/图片/链接/
 * 粗体/斜体，无回溯；图片语法整段可见文本保留（T17-04）；伪协议链接降级纯文本
 * （M-R4 / AC-09-2）。按语法拆出 match* 匹配函数，key 序列与原文一致（只挪结构）。
 */
import * as React from 'react';
import { renderLink, resolveLinkTarget } from './link';

/** 行内片段：代码片段按原样等宽，其余递归为强调与链接。 */
export type InlineNode = React.ReactElement | string;

/** 图片语法以可见文本保留（M-R6）：返回整段文本，不做节点转换。 */
function imageAsText(content: string): string {
  return content;
}

/** 单个行内语法的一次匹配：node 为产出节点，length 为消耗字符数，keyed 表示占用 key 序号。 */
interface InlineMatch {
  node: InlineNode;
  length: number;
  keyed: boolean;
}

/** 行内代码：优先级最高，内容原样。 */
function matchCode(rest: string, key: string): InlineMatch | null {
  if (!rest.startsWith('`')) return null;
  const close = rest.indexOf('`', 1);
  if (close <= 0) return null;
  return {
    node: (
      <code key={key} className="rounded-sm bg-code-bg px-1 py-0.5 font-mono text-code">
        {rest.slice(1, close)}
      </code>
    ),
    length: close + 1,
    keyed: true,
  };
}

/** 图片语法：整段可见文本保留（M-R6 / T17-04），不占用 key 序号。 */
function matchImage(rest: string): InlineMatch | null {
  if (!rest.startsWith('![')) return null;
  const closeAlt = rest.indexOf('](', 2);
  if (closeAlt <= 0) return null;
  const closeUrl = rest.indexOf(')', closeAlt + 2);
  if (closeUrl <= 0) return null;
  return { node: imageAsText(rest.slice(0, closeUrl + 1)), length: closeUrl + 1, keyed: false };
}

/** 链接 [text](url)；伪协议/相对地址降级为纯文本（M-R4 / AC-09-2），仍占 key 序号。 */
function matchLink(rest: string, key: string): InlineMatch | null {
  if (!rest.startsWith('[')) return null;
  const closeText = rest.indexOf('](', 1);
  if (closeText <= 0) return null;
  const closeUrl = rest.indexOf(')', closeText + 2);
  if (closeUrl <= 0) return null;
  const label = rest.slice(1, closeText);
  const target = resolveLinkTarget(rest.slice(closeText + 2, closeUrl));
  return {
    node: target
      ? renderLink(label, target, key)
      : `${label}（${rest.slice(closeText + 2, closeUrl)}）`,
    length: closeUrl + 1,
    keyed: true,
  };
}

/** 粗体 **text**。 */
function matchBold(rest: string, key: string): InlineMatch | null {
  if (!rest.startsWith('**')) return null;
  const close = rest.indexOf('**', 2);
  if (close <= 1) return null;
  return {
    node: <strong key={key}>{rest.slice(2, close)}</strong>,
    length: close + 2,
    keyed: true,
  };
}

/** 斜体 *text*（不与粗体冲突：走到这里说明非 ** 开头）。 */
function matchItalic(rest: string, key: string): InlineMatch | null {
  if (!rest.startsWith('*')) return null;
  const close = rest.indexOf('*', 1);
  if (close <= 0) return null;
  return { node: <em key={key}>{rest.slice(1, close)}</em>, length: close + 1, keyed: true };
}

/** 节点预算（M-R7 返工：显式节点数上限，不只依赖 20k 输入长度的隐式上界）。 */
export interface NodeBudget {
  nodes: number;
}

/** 行内分词：索引推进扫描代码/强调/链接/图片，无回溯（M-R10）；节点逐次计入预算。 */
export function parseInline(text: string, keyPrefix: string, budget?: NodeBudget): InlineNode[] {
  const nodes: InlineNode[] = [];
  let plain = '';
  let index = 0;
  let seq = 0;
  const flush = (): void => {
    if (plain !== '') {
      nodes.push(plain);
      plain = '';
    }
  };
  while (index < text.length) {
    const rest = text.slice(index);
    const matched =
      matchCode(rest, `${keyPrefix}-c${seq}`) ??
      matchImage(rest) ??
      matchLink(rest, `${keyPrefix}-a${seq}`) ??
      matchBold(rest, `${keyPrefix}-b${seq}`) ??
      matchItalic(rest, `${keyPrefix}-i${seq}`);
    if (matched === null) {
      plain += text[index];
      index += 1;
      continue;
    }
    flush();
    nodes.push(matched.node);
    if (budget) budget.nodes += 1;
    if (matched.keyed) seq += 1;
    index += matched.length;
  }
  flush();
  return nodes;
}
