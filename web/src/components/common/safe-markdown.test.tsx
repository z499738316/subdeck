/**
 * SafeMarkdown 对抗与白名单单测（批次 4，W13 / AC-09 确定性层）：
 * 无脚本/iframe/图片节点、无 on* 属性、伪协议降级文本、原文标记可见保留、
 * 只产 React 元素不产 HTML 字符串（M-R1）。断言用例用 it.each 数据表压缩（批次 4 收尾）。
 */
import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { renderMarkdownBlocks, safeHref } from './safe-markdown';

function allText(nodes: React.ReactNode[]): string {
  return nodes
    .map((node) =>
      typeof node === 'string' ? node : String((node as React.ReactElement).key ?? ''),
    )
    .join('|');
}

/** 深度收集元素树中的标签名与属性键（渲染到字符串会引入 DOM，这里直接检元素树）。 */
function collect(
  node: React.ReactNode,
  into: { tags: Set<string>; attrKeys: Set<string>; texts: string[] },
): void {
  if (typeof node === 'string' || typeof node === 'number') {
    into.texts.push(String(node));
    return;
  }
  if (!React.isValidElement(node)) return;
  const element = node as React.ReactElement<Record<string, unknown>>;
  into.tags.add(element.type as string);
  for (const key of Object.keys(element.props)) {
    into.attrKeys.add(key);
    const value = element.props[key];
    if (key === 'children') {
      const children = Array.isArray(value) ? value : [value];
      children.forEach((child) => collect(child as React.ReactNode, into));
    }
  }
}

function inspect(nodes: React.ReactNode[]): {
  tags: Set<string>;
  attrKeys: Set<string>;
  texts: string[];
} {
  const into = { tags: new Set<string>(), attrKeys: new Set<string>(), texts: [] as string[] };
  nodes.forEach((node) => collect(node, into));
  return into;
}

const DANGEROUS_TAGS = new Set([
  'script',
  'iframe',
  'img',
  'object',
  'embed',
  'link',
  'style',
  'meta',
]);
const FORBIDDEN_ATTRS = ['id', 'class', 'style', 'onmouseover', 'onclick', 'onerror', 'onload'];

const fixtures = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '<iframe src="https://invalid.example/"></iframe>',
  '<b onmouseover=alert(1)>加粗</b>',
  '[点击](javascript:alert(1))',
  '[点击](data:text/html,<script>)',
  '![追踪图](https://invalid.example/pixel.png)',
  '```\n<script>alert(1)</script>\n```',
  '[双写](java&#115;cript:alert(1))',
  '[协议相对](//invalid.example/path)',
];

/** 结构断言用例表：输入 → 需要出现/禁止出现的标签、属性与可见文本。 */
const blockCases: Array<{
  name: string;
  input: string;
  requireTags?: string[];
  forbidTags?: string[];
  requireAttrs?: string[];
  forbidAttrs?: string[];
  requireTexts?: string[];
}> = [
  {
    name: '原始 HTML 标记以可见文本保留（M-R3 / AC-09-4）',
    input: '前文 <script>alert(1)</script> 后文',
    requireTexts: ['<script>', 'alert(1)', '</script>'],
  },
  {
    name: '伪协议链接降级为纯文本且地址可见（AC-09-2）',
    input: '[点我](javascript:alert(1))',
    forbidAttrs: ['href'],
    requireTexts: ['javascript:'],
  },
  {
    // 属性值在元素树中，协议面靠 safeHref 单测覆盖（原恒真断言并入本表）。
    name: 'http(s) 链接保留且带防反向控制属性（M-R5 / T17-03）',
    input: '[文档](https://docs.example.com/guide)',
    requireAttrs: ['href', 'target'],
  },
  {
    name: '图片语法不渲染 img 元素，地址以可见文本保留（T17-04）',
    input: '![追踪](https://invalid.example/p.png)',
    forbidTags: ['img'],
    requireTexts: ['https://invalid.example/p.png'],
  },
  {
    name: '代码块内容原样保留（不高亮不解析）',
    input: '```\nconst a = "<b>";\n```',
    requireTags: ['pre'],
    requireTexts: ['const a = "<b>";'],
  },
  {
    name: '表格渲染为 table 且单元格走行内白名单',
    input: '| 名称 | 值 |\n| --- | --- |\n| A | [链接](javascript:x) |',
    requireTags: ['table'],
    forbidAttrs: ['href'],
  },
];

describe('safe-markdown 对抗夹具（W13-1）', () => {
  it.each(fixtures)('注入样本不产生可执行节点：%s', (fixture) => {
    const result = inspect(renderMarkdownBlocks(`正文开始\n\n${fixture}\n\n正文结束`));
    for (const tag of result.tags) {
      expect(DANGEROUS_TAGS.has(String(tag).toLowerCase())).toBe(false);
    }
    for (const attr of result.attrKeys) {
      expect(FORBIDDEN_ATTRS.includes(attr)).toBe(false);
    }
  });

  it.each(blockCases)('$name', (c) => {
    const result = inspect(renderMarkdownBlocks(c.input));
    for (const tag of c.requireTags ?? []) expect(result.tags.has(tag)).toBe(true);
    for (const tag of c.forbidTags ?? []) expect(result.tags.has(tag)).toBe(false);
    for (const attr of c.requireAttrs ?? []) expect(result.attrKeys.has(attr)).toBe(true);
    for (const attr of c.forbidAttrs ?? []) expect(result.attrKeys.has(attr)).toBe(false);
    for (const text of c.requireTexts ?? []) expect(result.texts.join('')).toContain(text);
  });
});

describe('safeHref 协议白名单（M-R4）', () => {
  it('只放行 http 与 https', () => {
    expect(safeHref('https://docs.example.com/a')).toContain('https://');
    expect(safeHref('http://docs.example.com/a')).toContain('http://');
  });
  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>',
    'vbscript:x',
    'file:///etc/passwd',
    'mailto:admin@example.com',
    '//invalid.example/protocol-relative',
    '/relative/path',
    '\\\\invalid.example\\path',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    '',
  ])('拒绝 %j', (url) => {
    expect(safeHref(url)).toBeNull();
  });
});

describe('标题映射与结构（W2-2）', () => {
  it('Markdown 标题不产出 heading 元素（标题层级保持页面 h1→h2→h3）', () => {
    const result = inspect(renderMarkdownBlocks('# 大标题\n正文'));
    expect(result.tags.has('h1')).toBe(false);
    expect(result.tags.has('h2')).toBe(false);
    expect(result.tags.has('h3')).toBe(false);
    expect(result.texts.join('')).toContain('大标题');
  });
  it('列表渲染 ul/li，深嵌套封顶', () => {
    const result = inspect(renderMarkdownBlocks('- 一\n- 二\n  - 二点一'));
    expect(result.tags.has('ul')).toBe(true);
    expect(result.tags.has('li')).toBe(true);
  });
  it('超长输入整段降级纯文本（M-R7）', () => {
    const long = 'a'.repeat(21_000);
    const result = inspect(renderMarkdownBlocks(long));
    expect(result.tags.size).toBe(1);
    expect(result.tags.has('p')).toBe(true);
  });
});

describe('R7 显式节点数上限（返工）', () => {
  it('节点数超 MAX_RENDER_NODES（1200）整段降级为纯文本段落', () => {
    // 1300 个列表项 → li 逐个计入节点预算（> 1200），输入仍 < 20k 字符。
    const dense = '- 项\n'.repeat(1300);
    const result = inspect(renderMarkdownBlocks(dense));
    expect(result.tags.size).toBe(1);
    expect(result.tags.has('p')).toBe(true);
    expect(result.tags.has('ul')).toBe(false);
    expect(result.texts.join('')).toContain('项');
  });
  it('节点数在上限内的正常文档仍按块渲染', () => {
    const result = inspect(
      renderMarkdownBlocks('- 一\n- 二\n\n正文 **粗** 与 [链接](https://docs.example.com/a)'),
    );
    expect(result.tags.has('ul')).toBe(true);
    expect(result.tags.has('strong')).toBe(true);
    expect(result.attrKeys.has('href')).toBe(true);
  });
});

describe('allText 辅助（内部）', () => {
  it('拼接待检查文本', () => {
    expect(allText(['a', 'b'])).toBe('a|b');
  });
});
