// 关键规则禁用注释拦截（coding-standards 2.2/第 5 章/第 10 章）：src/** 全量扫描，不受变更集限制。
// 拦截：任何 eslint-disable / eslint-disable-line / eslint-disable-next-line（行注释或块注释）
// 涉及受保护规则，或不带规则名（整体关闭会连带关掉受保护规则）；以及块注释行内配置
// `/* eslint <受保护规则>: … */`。其他规则（如 no-control-regex）的带名 disable 不受影响。
import fs from 'node:fs';
import path from 'node:path';
import { toPosix } from './gate-common.js';
import { listSourceFiles } from './import-cycles.js';

export const PROTECTED_RULES = Object.freeze(['max-statements-per-line', 'no-console']);
export const DISABLE_SCAN_ROOTS = ['src'];

const LINE_DIRECTIVE = /\/\/[ \t]*(eslint-disable(?:-next-line|-line)?)(?=[\s]|$)([^\n]*)/g;
const BLOCK_DIRECTIVE =
  /\/\*\s*(eslint-disable(?:-next-line|-line)?|eslint)(?=\s|\*\/)([\s\S]*?)\*\//g;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isProtected(rule) {
  return PROTECTED_RULES.some((name) => rule === name || rule.endsWith(`/${name}`));
}

function lineAt(source, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (source.charCodeAt(i) === 10) line += 1;
  return line;
}

// 返回该注释的违规原因；null 表示放行。
export function judgeDirective(directive, body) {
  const text = body.split(/\s--\s|\s--$/)[0].trim();
  if (directive === 'eslint') {
    const hits = PROTECTED_RULES.filter((rule) =>
      new RegExp(`(^|[\\s,{])["']?${escapeRegExp(rule)}["']?\\s*:`).test(text),
    );
    return hits.length ? `行内配置改写了 ${hits.join('、')}` : null;
  }
  const rules = text
    .split(',')
    .map((rule) => rule.trim())
    .filter(Boolean);
  if (!rules.length) return `${directive} 未写规则名（会连带关闭 ${PROTECTED_RULES.join('、')}）`;
  const hits = rules.filter(isProtected);
  return hits.length ? `${directive} 关闭了 ${hits.join('、')}` : null;
}

export function scanDisableComments(source) {
  const findings = [];
  for (const pattern of [LINE_DIRECTIVE, BLOCK_DIRECTIVE]) {
    for (const match of source.matchAll(pattern)) {
      const reason = judgeDirective(match[1], match[2]);
      if (reason) findings.push({ line: lineAt(source, match.index), reason });
    }
  }
  return findings.sort((a, b) => a.line - b.line);
}

export function findDisableViolations(cwd, roots = DISABLE_SCAN_ROOTS) {
  const violations = [];
  const files = listSourceFiles(cwd, roots);
  for (const file of files) {
    const rel = toPosix(path.relative(cwd, file));
    for (const finding of scanDisableComments(fs.readFileSync(file, 'utf8'))) {
      violations.push({ rel, ...finding });
    }
  }
  return { fileCount: files.length, violations };
}

export function formatDisableReport({ fileCount, violations }) {
  if (!violations.length) {
    return { ok: true, text: `禁用注释检查通过：扫描 ${fileCount} 个文件，无关键规则禁用注释。` };
  }
  const lines = [
    `禁用注释检查未通过：${violations.length} 处用注释关闭关键规则（${PROTECTED_RULES.join('、')}），不得绕过。`,
  ];
  for (const item of violations) lines.push(`  ${item.rel}:${item.line} ${item.reason}`);
  return { ok: false, text: lines.join('\n') };
}
