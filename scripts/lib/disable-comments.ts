// 关键规则禁用注释拦截（coding-standards 2.2/第 5 章/第 10/24 章）：src + web/src 全量扫描，不受变更集限制。
// 受保护规则：no-console、max-statements-per-line、所有 jsx-a11y/*（ESLint 规则名大小写敏感）。
// 解析与 ESLint 对齐：先按理由分隔符 `\s-{2,}\s`（至少两个短横、前后空白）剥离理由，再按逗号拆规则、
// trim、剥成对引号后比较（node_modules/@eslint/plugin-kit 的 parseListConfig/#extractDirectiveComment 同口径）。
// 拦截：任何 eslint-disable / eslint-disable-line / eslint-disable-next-line（行注释或块注释）关闭受保护规则，
// 或不带规则名（整体关闭会连带关掉受保护规则）；以及块注释行内配置 `/* eslint <受保护规则>: … */`。
// 例外仅 jsx-a11y/no-autofocus、jsx-a11y/media-has-caption、jsx-a11y/no-noninteractive-tabindex 的
// `eslint-disable-next-line` 形式（行注释与 JSX 块注释都算）+ 非空理由。
// 其他规则（如 no-control-regex、react-hooks/exhaustive-deps）的带名 disable 不受影响。
import fs from 'node:fs';
import path from 'node:path';
import { toPosix } from './gate-common.ts';
import { listSourceFiles } from './import-cycles.ts';

export const PROTECTED_RULES = Object.freeze(['max-statements-per-line', 'no-console']);
export const JSX_A11Y_PREFIX = 'jsx-a11y/';
export const JSX_A11Y_EXCEPTION_RULES = Object.freeze([
  'jsx-a11y/media-has-caption',
  'jsx-a11y/no-autofocus',
  'jsx-a11y/no-noninteractive-tabindex',
]);
export const DISABLE_SCAN_ROOTS = ['src', 'web/src'];

export interface DisableFinding {
  line: number;
  reason: string;
}

export interface DisableViolation extends DisableFinding {
  rel: string;
}

interface DisableReportSource {
  fileCount: number;
  violations: DisableViolation[];
}

const PROTECTED_LABEL = `${PROTECTED_RULES.join('、')}、jsx-a11y/*`;

const LINE_DIRECTIVE = /\/\/[ \t]*(eslint-disable(?:-next-line|-line)?)(?=[\s]|$)([^\n]*)/g;
const BLOCK_DIRECTIVE =
  /\/\*\s*(eslint-disable(?:-next-line|-line)?|eslint)(?=\s|\*\/)([\s\S]*?)\*\//g;
// 与 ESLint 的 `/\s-{2,}\s/u` 一致：只认两侧带空白、至少两个短横的理由分隔。
const JUSTIFICATION = /\s-{2,}\s/u;
// 与 ESLint parseListConfig 的剥引号正则一致：只剥成对引号。
const QUOTED_RULE_NAME = /^(?<quote>['"]?)(?<ruleId>.*)\k<quote>$/su;
// 行内配置键；兼容 `no-console: off`、`"no-console": "warn"`、`jsx-a11y/no-autofocus: off`；
// ESLint 按 JSON 解析行内配置，因此用 JSON 转义写出的受保护规则名同样生效，需解码后比较。
const CONFIG_KEY = /(?:^|[\s,{])["']?([@A-Za-z0-9_./\\-]+)["']?\s*:/g;

function normalizeRuleName(raw: string): string {
  const trimmed = raw.trim();
  const match = QUOTED_RULE_NAME.exec(trimmed);
  return match ? (match.groups?.ruleId ?? trimmed) : trimmed;
}

// 受保护：两条核心规则（含带插件前缀的写法）+ 全部 jsx-a11y/*；大小写敏感。
function isProtectedRule(rule: string): boolean {
  return (
    PROTECTED_RULES.some((name) => rule === name || rule.endsWith(`/${name}`)) ||
    rule.startsWith(JSX_A11Y_PREFIX)
  );
}

function isExceptionRule(rule: string): boolean {
  return JSX_A11Y_EXCEPTION_RULES.includes(rule);
}

function splitJustification(body: string): { directivePart: string; justification: string } {
  const match = JUSTIFICATION.exec(body);
  if (!match) return { directivePart: body.trim(), justification: '' };
  return {
    directivePart: body.slice(0, match.index).trim(),
    justification: body.slice(match.index + match[0].length).trim(),
  };
}

function parseRuleList(text: string): string[] {
  return text.split(',').map(normalizeRuleName).filter(Boolean);
}

// 行内配置按 JSON 解析：把 JSON 的 Unicode 转义与转义斜杠还原成实际规则名后再比较。
function decodeConfigRuleName(raw: string): string {
  if (!raw.includes('\\')) return raw;
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw;
  }
}

function findInlineConfigHits(text: string): string[] {
  const hits: string[] = [];
  for (const match of text.matchAll(CONFIG_KEY)) {
    const rule = decodeConfigRuleName(normalizeRuleName(match[1]));
    if (isProtectedRule(rule) && !hits.includes(rule)) hits.push(rule);
  }
  return hits;
}

function lineAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (source.charCodeAt(i) === 10) line += 1;
  return line;
}

// 返回该注释的违规原因；null 表示放行。
export function judgeDirective(directive: string, body: string): string | null {
  const { directivePart, justification } = splitJustification(body);
  if (directive === 'eslint') {
    const hits = findInlineConfigHits(directivePart);
    return hits.length ? `行内配置改写了 ${hits.join('、')}` : null;
  }
  const rules = parseRuleList(directivePart);
  if (!rules.length) return `${directive} 未写规则名（会连带关闭 ${PROTECTED_LABEL}）`;
  const hits = rules.filter(isProtectedRule);
  if (!hits.length) return null;
  const isAllowedException =
    directive === 'eslint-disable-next-line' &&
    Boolean(justification) &&
    hits.every(isExceptionRule);
  return isAllowedException ? null : `${directive} 关闭了 ${hits.join('、')}`;
}

export function scanDisableComments(source: string): DisableFinding[] {
  const findings: DisableFinding[] = [];
  for (const pattern of [LINE_DIRECTIVE, BLOCK_DIRECTIVE]) {
    for (const match of source.matchAll(pattern)) {
      const reason = judgeDirective(match[1], match[2]);
      if (reason) findings.push({ line: lineAt(source, match.index), reason });
    }
  }
  return findings.sort((a, b) => a.line - b.line);
}

export function findDisableViolations(
  cwd: string,
  roots: readonly string[] = DISABLE_SCAN_ROOTS,
): { fileCount: number; violations: DisableViolation[] } {
  const violations: DisableViolation[] = [];
  const files = listSourceFiles(cwd, roots);
  for (const file of files) {
    const rel = toPosix(path.relative(cwd, file));
    for (const finding of scanDisableComments(fs.readFileSync(file, 'utf8'))) {
      violations.push({ rel, ...finding });
    }
  }
  return { fileCount: files.length, violations };
}

export function formatDisableReport({ fileCount, violations }: DisableReportSource): {
  ok: boolean;
  text: string;
} {
  if (!violations.length) {
    return { ok: true, text: `禁用注释检查通过：扫描 ${fileCount} 个文件，无关键规则禁用注释。` };
  }
  const lines = [
    `禁用注释检查未通过：${violations.length} 处用注释关闭关键规则（${PROTECTED_LABEL}），不得绕过。`,
  ];
  for (const item of violations) lines.push(`  ${item.rel}:${item.line} ${item.reason}`);
  return { ok: false, text: lines.join('\n') };
}
