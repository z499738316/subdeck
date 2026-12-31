/**
 * 产出前端静态断言（Phase 3 批 3，02-ui §4.7 / AC-02-6 / AC-04-6 / AC-06-4 / R10）：
 * API 封装恰三处只读 GET（各封装体内无 method）、产出新文件无 mutation / 写方法 /
 * fetch / 浏览器持久存储 / 原生 HTML 注入、开关回调只 setPending、不直接 import
 * safe-markdown（经 timeline-messages 的 ModelText）、无 node:sqlite 前端引入。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

const WEB_SRC = join(import.meta.dirname, '..', '..');
const DIR = import.meta.dirname;
const read = (file: string): string => readFileSync(file, 'utf8');
const rel = (file: string): string => posix.relative(WEB_SRC, file);

function walk(dir: string, into: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, into);
      continue;
    }
    if (
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      !entry.name.includes('.test.')
    ) {
      into.push(full);
    }
  }
  return into;
}

const OUTPUT_FILES = [
  ...readdirSync(DIR)
    .filter(
      (name) =>
        (name.startsWith('output-') || name.startsWith('use-output')) &&
        (name.endsWith('.ts') || name.endsWith('.tsx')) &&
        !name.includes('.test.'),
    )
    .map((name) => join(DIR, name)),
  join(DIR, 'workbench-output-drawers.tsx'),
];

/** 逐字符扫描器：跳过字符串 / 模板 / 注释，返回括号深度变化（m6 切片自证用）。 */
function scanDepth(
  line: string,
  depth: { brace: number; paren: number },
  state: { block: boolean; quote: string | null },
): void {
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    const next = line[index + 1];
    if (state.quote !== null) {
      if (ch === '\\') index += 1;
      else if (ch === state.quote) state.quote = null;
      continue;
    }
    if (state.block) {
      if (ch === '*' && next === '/') {
        state.block = false;
        index += 1;
      }
      continue;
    }
    if (ch === '/' && next === '/') return;
    if (ch === '/' && next === '*') {
      state.block = true;
      index += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      state.quote = ch;
      continue;
    }
    if (ch === '{') depth.brace += 1;
    else if (ch === '}') depth.brace -= 1;
    else if (ch === '(') depth.paren += 1;
    else if (ch === ')') depth.paren -= 1;
  }
}

/** 按成员整体切片 `export const aiWorkbenchApi = { ... }`（m6：不依赖 `\n  },` 推断边界）。 */
function apiMembers(source: string): Map<string, string> {
  const members = new Map<string, string>();
  const header = 'export const aiWorkbenchApi = {';
  const headerAt = source.indexOf(header);
  if (headerAt === -1) return members;
  const startLine = source.slice(0, headerAt).split('\n').length;
  const lines = source.split('\n');
  const depth = { brace: 0, paren: 0 };
  const scan = { block: false, quote: null as string | null };
  // 先进入对象体（header 行尾部 `{` 使 brace=1）。
  scanDepth(
    lines[startLine - 1].slice(headerAt - source.lastIndexOf('\n', headerAt) - 1),
    depth,
    scan,
  );
  let current: string | null = null;
  let buffer: string[] = [];
  const flush = (): void => {
    if (current !== null) members.set(current, buffer.join('\n'));
    current = null;
    buffer = [];
  };
  for (let index = startLine; index < lines.length; index += 1) {
    const line = lines[index];
    if (depth.brace === 1 && /^ {2}(?:async\s+)?[A-Za-z_$][\w$]*\s*[(:]/.test(line)) {
      flush();
      const name = /^ {2}(?:async\s+)?([A-Za-z_$][\w$]*)/.exec(line)?.[1] ?? '';
      current = name;
    }
    if (current !== null) buffer.push(line);
    scanDepth(line, depth, scan);
    if (depth.brace <= 0 && current !== null) {
      flush();
      break;
    }
  }
  flush();
  return members;
}

describe('AI 工作台 API 封装：产出恰三处只读封装', () => {
  const apiText = read(join(WEB_SRC, 'lib', 'api', 'ai-workbench.ts'));
  const members = apiMembers(apiText);

  it('m6 自证：含同缩进 `},`、method 在 operationId 之前与类型注解中的 operationId 均正确切片', () => {
    const sample = [
      'export const aiWorkbenchApi = {',
      '  outputList(): Promise<X> {',
      '    const inner = {',
      "      op: 'aiWorkbenchOutputList',",
      '    },',
      "    const opts = { method: 'DELETE' };",
      "    return request('aiWorkbenchOutputList', { ...opts, inner });",
      '  },',
      '  outputGet(): Promise<Y> {',
      "    return request('aiWorkbenchOutputGet', {});",
      '  },',
      '};',
    ].join('\n');
    const parsed = apiMembers(sample);
    expect([...parsed.keys()]).toEqual(['outputList', 'outputGet']);
    expect(parsed.get('outputList')).toContain("method: 'DELETE'");
    expect(parsed.get('outputList')).toContain('return request(');
    expect(parsed.get('outputList')).not.toContain('outputGet');
    expect(parsed.get('outputGet')).toContain('aiWorkbenchOutputGet');
  });

  it('三个 operationId 各恰一处且封装体内无 method:', () => {
    const entries: Array<[string, string]> = [
      ['outputList', 'aiWorkbenchOutputList'],
      ['outputGet', 'aiWorkbenchOutputGet'],
      ['outputReadings', 'aiWorkbenchOutputReadings'],
    ];
    for (const [memberName, operationId] of entries) {
      const occurrences = apiText.split(operationId).length - 1;
      expect(occurrences, operationId).toBe(1);
      const body = members.get(memberName);
      expect(body, `${operationId} 封装成员`).toBeTruthy();
      expect(body).toMatch(new RegExp(`request\\(\\s*'${operationId}'`));
      expect(body).not.toMatch(/\bmethod\s*:/);
    }
  });
});

describe('产出前端新文件扫描集合', () => {
  it('扫描集合覆盖预期的产出新文件', () => {
    const names = OUTPUT_FILES.map(rel).sort();
    expect(names).toEqual(
      expect.arrayContaining(
        [
          'pages/ai-workbench/output-content-section.tsx',
          'pages/ai-workbench/output-content-text.tsx',
          'pages/ai-workbench/output-detail-drawer.tsx',
          'pages/ai-workbench/output-detail-fields.tsx',
          'pages/ai-workbench/output-export.ts',
          'pages/ai-workbench/output-item.tsx',
          'pages/ai-workbench/output-list-body.tsx',
          'pages/ai-workbench/output-readings-chart.tsx',
          'pages/ai-workbench/output-readings-model.ts',
          'pages/ai-workbench/output-readings-table.tsx',
          'pages/ai-workbench/output-readings.tsx',
          'pages/ai-workbench/output-section.tsx',
          'pages/ai-workbench/use-output-views.ts',
          'pages/ai-workbench/use-outputs.ts',
          'pages/ai-workbench/workbench-output-drawers.tsx',
        ].sort(),
      ),
    );
  });
});

describe('产出前端新文件负面断言', () => {
  it('不含 useMutation / 写方法 / fetch / 持久存储 / 原生 HTML 注入', () => {
    const patterns: Array<[string, RegExp]> = [
      ['useMutation', /\buseMutation\b/],
      ['写方法', /\bmethod\s*:\s*['"](POST|PUT|PATCH|DELETE)['"]/i],
      ['fetch(', /\bfetch\s*\(/],
      ['浏览器持久存储', /localStorage|sessionStorage|indexedDB/],
      ['原生 HTML 注入', /dangerouslySetInnerHTML|innerHTML/],
    ];
    const hits: string[] = [];
    for (const file of OUTPUT_FILES) {
      const text = read(file);
      for (const [label, pattern] of patterns) {
        if (pattern.test(text)) hits.push(`${rel(file)}: ${label}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('不直接 import safe-markdown，正文经 timeline-messages 的 ModelText', () => {
    // m2：与 hardening.test.ts 同一匹配模式（覆盖静态 / 导出 / 动态 import、子路径与扩展名）。
    const SAFE_MARKDOWN_IMPORT =
      /(?:\bfrom\s*|\bimport\s*\(\s*(?:\/\*[\s\S]*?\*\/\s*)?|\bimport\s+)['"]([^'"]*?)\/?safe-markdown(?:\.(?:tsx?|jsx?))?(?:\/[^'"]*)?['"]/;
    const hits = OUTPUT_FILES.filter((file) => SAFE_MARKDOWN_IMPORT.test(read(file)));
    expect(hits.map(rel)).toEqual([]);
    const contentText = read(join(DIR, 'output-content-text.tsx'));
    expect(contentText).toContain("from './timeline-messages'");
    expect(contentText).toContain('ModelText');
  });

  it('开关回调不写库：output-item onCheckedChange 只转 onToggleRequest，output-section handleToggle 只 setPending', () => {
    const itemText = read(join(DIR, 'output-item.tsx'));
    const start = itemText.indexOf('onCheckedChange');
    expect(start).toBeGreaterThan(-1);
    const callback = itemText.slice(start, itemText.indexOf('\n', start));
    expect(callback).toContain('onToggleRequest');
    expect(callback).not.toMatch(/fetch|request\(|invalidateQueries|method\s*:/);
    const sectionText = read(join(DIR, 'output-section.tsx'));
    const toggleStart = sectionText.indexOf('const handleToggle');
    const toggleEnd = sectionText.indexOf('[setPending]', toggleStart);
    expect(toggleStart).toBeGreaterThan(-1);
    expect(toggleEnd).toBeGreaterThan(toggleStart);
    const toggleBody = sectionText.slice(toggleStart, toggleEnd);
    expect(toggleBody).toContain('setPending({ item, next })');
    expect(toggleBody).not.toMatch(/fetch\s*\(|request\(|onPrefill|invalidateQueries|method\s*:/);
    expect(sectionText).not.toMatch(/\bmethod\s*:\s*['"](POST|PUT|PATCH|DELETE)['"]/i);
  });
});

describe('前端不引入 node:sqlite', () => {
  it('web/src 非测试文件无 node:sqlite / DatabaseSync（产出新增文件含在内）', () => {
    const hits = walk(WEB_SRC).filter((file) => /node:sqlite|DatabaseSync/.test(read(file)));
    expect(hits.map(rel)).toEqual([]);
  });
});

describe('回滚前端新文件负面断言（Phase 4 批 1）', () => {
  const ROLLBACK_FILES = ['proposal-rollback-model.ts', 'proposal-rollback-content.tsx'].map(
    (name) => join(DIR, name),
  );
  it('不含原生 HTML 注入 / fetch / 浏览器持久存储 / safe-markdown / 可点链接构造', () => {
    const patterns: Array<[string, RegExp]> = [
      ['原生 HTML 注入', /dangerouslySetInnerHTML|innerHTML/],
      ['fetch(', /\bfetch\s*\(/],
      ['浏览器持久存储', /localStorage|sessionStorage|indexedDB/],
      ['safe-markdown', /safe-markdown/],
      ['链接构造', /href\s*=|window\.open\s*\(/],
    ];
    const hits: string[] = [];
    for (const file of ROLLBACK_FILES) {
      const text = read(file);
      for (const [label, pattern] of patterns) {
        if (pattern.test(text)) hits.push(`${rel(file)}: ${label}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
