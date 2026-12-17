// 仓库 skip 基线扫描与比对（W3-5 AC-08）。
// 源码静态扫描 test/e2e/web 测试中的 skip（含空参）/ skipIf / fixme / t.skip / test 选项与 .only；
// 默认门禁只比源码文本（不核对运行时 skipped；受控 --suite 走 TAP 0-skip）；未登记/计数变化/过期/.only 失败。
import fs from 'node:fs';
import path from 'node:path';
import { toPosix } from './gate-common.ts';

export const SKIP_BASELINE_FILE = '.quality/skip-baseline.json';

export interface SkipEntry {
  file: string;
  kind: 'test-option' | 't-skip' | 'test-skip' | 'test-fixme' | 'test-skipif';
  subject: string;
  condition: string;
  count: number;
  reason: string;
  category: 'controlled' | 'optional';
}
export interface SkipBaseline {
  version: number;
  entries: SkipEntry[];
}
export interface ScanResult {
  entries: SkipEntry[];
  onlyViolations: string[];
  filesScanned: number;
}

const CONTROLLED_FILES = new Set([
  'test/ai-gateway-p5-realdata.test.ts',
  'test/handler-modules-p2cd-realdata.test.ts',
  'test/mcp-p4-realdata.test.ts',
  'test/subscriptions-realdata.test.ts',
  'test/fixture-perf.test.ts',
  'test/w1-1-bench.test.ts',
  'e2e/monitor/monitor-history-real-vm.spec.ts',
]);

function normalize(text: string): string {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/,$/, '');
}
function literalText(arg: string): string {
  const trimmed = arg.trim();
  const match = /^(['"`])([\s\S]*)\1$/.exec(trimmed);
  if (!match) return '';
  if (match[1] === '`' && match[2].includes('${'))
    return match[2].replace(/\$\{[^}]*\}/g, '<expr>');
  return match[2];
}
function defaultReason(entry: Omit<SkipEntry, 'reason' | 'category' | 'count'>): string {
  const base = path.basename(entry.file);
  const cond = entry.condition;
  const subject = entry.subject;
  if (entry.kind === 't-skip') {
    const literal = literalText(subject);
    if (literal) return literal;
    if (subject === 'blocked') return '宿主环境或前置条件不满足（blocked 条件跳过）';
    return `前置条件不满足时跳过（${subject}）`;
  }
  if (entry.kind === 'test-skip') {
    if (base === 'monitor-history-real-vm.spec.ts') {
      return '未设置 E2E_VM_URL/E2E_VM_ENABLED=1，跳过真实 VM 用例';
    }
    return `条件跳过（${subject || 'test.skip'}）`;
  }
  if (entry.kind === 'test-fixme') {
    return `fixme 标记跳过（${subject || 'test.fixme'}）`;
  }
  if (entry.kind === 'test-skipif') {
    return `skipIf 条件跳过（${entry.condition || 'skipIf'}）`;
  }
  if (base.endsWith('-realdata.test.ts') && cond === 'skip') {
    return 'SUBDECK_REALTEST_DIR 未设置（受控真库套件条件跳过）';
  }
  if (base === 'fixture-perf.test.ts')
    return '真实规模性能测试默认跳过；运行 FIXTURE_PERF=1 npm test';
  if (base === 'w1-1-bench.test.ts') return 'W1_BENCH=1 时运行基准，默认跳过';
  if (cond.includes('PRIVATE_IP')) return '本机没有可绑定的非 loopback IPv4 时跳过（私网探测用例）';
  if (cond.includes('HAS_OPENSSL')) return '缺少 openssl 工具时跳过（TLS/证书用例）';
  if (cond.includes('getuid')) return '非 root 用户时跳过（需要 root 权限的用例）';
  if (cond.includes('skipTls')) return 'TLS 环境条件不满足时跳过（SMTP STARTTLS 用例）';
  return `条件跳过（${cond || 'unknown'}）`;
}
function categoryFor(file: string): 'controlled' | 'optional' {
  return CONTROLLED_FILES.has(file) ? 'controlled' : 'optional';
}
function stripBlockComments(source: string): string {
  let out = '';
  let i = 0;
  let quote = '';
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i + 2);
      const stop = end === -1 ? source.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}
function pushEntry(
  map: Map<string, SkipEntry>,
  file: string,
  kind: SkipEntry['kind'],
  subject: string,
  condition: string,
  reasonOverride = '',
): void {
  const key = `${file}\0${kind}\0${subject}\0${condition}`;
  const existing = map.get(key);
  if (existing) {
    existing.count += 1;
    return;
  }
  const base = { file, kind, subject, condition };
  map.set(key, {
    ...base,
    count: 1,
    reason: reasonOverride || defaultReason(base),
    category: categoryFor(file),
  });
}
function readCall(source: string, openIndex: number): { args: string[]; end: number } | null {
  const args: string[] = [];
  let depth = 0;
  let quote = '';
  let start = openIndex + 1;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth !== 0) continue;
      if (ch !== ')') return null;
      const raw = source.slice(start, i);
      if (raw.trim()) args.push(raw);
      return { args, end: i };
    } else if (ch === ',' && depth === 1) {
      args.push(source.slice(start, i));
      start = i + 1;
    }
  }
  return null;
}
function argValue(arg: string, keepCode = true): string {
  const trimmed = (arg || '').trim();
  if (!trimmed) return '';
  return literalText(trimmed) || (keepCode ? normalize(trimmed) : '');
}

/** 扫描单份源码文本，返回 skip 条目与 .only 违规。 */
export function scanSkipText(
  file: string,
  source: string,
  into?: Map<string, SkipEntry>,
): { entries: SkipEntry[]; only: string[] } {
  const cleaned = stripBlockComments(source);
  const map = into || new Map<string, SkipEntry>();
  const only: string[] = [];
  for (const match of cleaned.matchAll(/\b(?:test|it|describe)\.only\s*\(/g)) {
    const line = cleaned.slice(0, match.index).split('\n').length;
    only.push(`${file}:${line}`);
  }
  const optionRe =
    /\b(?:test|it)\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1\s*,\s*\{\s*skip\s*:\s*([^{}]*?)\s*\}/g;
  for (const match of cleaned.matchAll(optionRe)) {
    pushEntry(map, file, 'test-option', normalize(match[2]), normalize(match[3]));
  }
  const shorthandRe =
    /\b(?:test|it)\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1\s*,\s*\{\s*skip\s*,?\s*\}/g;
  for (const match of cleaned.matchAll(shorthandRe)) {
    pushEntry(map, file, 'test-option', normalize(match[2]), 'skip');
  }
  const callRe = /\b(?:test|it|describe)\.(skip|fixme|skipIf)\s*\(/g;
  for (const match of cleaned.matchAll(callRe)) {
    const openIndex = (match.index ?? 0) + match[0].length - 1;
    const first = readCall(cleaned, openIndex);
    if (!first) continue;
    const kind = match[1];
    if (kind === 'skipIf') {
      let cursor = first.end + 1;
      while (cursor < cleaned.length && /\s/.test(cleaned[cursor])) cursor += 1;
      const second = cleaned[cursor] === '(' ? readCall(cleaned, cursor) : null;
      const subject = (second && argValue(second.args[0] || '')) || '(无参数)';
      const reason = second ? argValue(second.args[1] || '', false) : '';
      pushEntry(map, file, 'test-skipif', subject, normalize(first.args.join(',')), reason);
      continue;
    }
    const subject = argValue(first.args[0] || '');
    const skipKind = kind === 'fixme' ? 'test-fixme' : 'test-skip';
    const reason = subject ? argValue(first.args[1] || '', false) : '';
    const emptyReason = kind === 'fixme' ? '无参数 fixme 跳过' : '无参数跳过';
    pushEntry(
      map,
      file,
      skipKind,
      subject || '(无参数)',
      '',
      reason || (subject ? '' : emptyReason),
    );
  }
  for (const match of cleaned.matchAll(/\bt\.skip\s*\(\s*([^)]*?)\s*\)/g)) {
    const subject = normalize(match[1]) || '(无参数)';
    pushEntry(map, file, 't-skip', subject, '');
  }
  return { entries: [...map.values()], only };
}
function listSourceFiles(root: string): string[] {
  const files = new Set<string>();
  const walk = (
    dir: string,
    accept: (name: string) => boolean,
    skipDirs: ReadonlySet<string> = new Set(),
  ) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) walk(full, accept, skipDirs);
      } else if (accept(entry.name)) {
        files.add(toPosix(path.relative(root, full)));
      }
    }
  };
  walk(path.join(root, 'test'), (name) => name.endsWith('.test.ts'));
  walk(path.join(root, 'e2e'), (name) => name.endsWith('.spec.ts'));
  walk(
    path.join(root, 'web', 'src'),
    (name) => name.endsWith('.test.ts') || name.endsWith('.test.tsx'),
    new Set(['node_modules']),
  );
  return [...files].sort();
}
export function scanSkipSources(root: string, fileList?: readonly string[]): ScanResult {
  const files = fileList ? [...fileList] : listSourceFiles(root);
  const map = new Map<string, SkipEntry>();
  const onlyViolations: string[] = [];
  for (const rel of files) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) continue;
    const result = scanSkipText(rel, fs.readFileSync(full, 'utf8'), map);
    onlyViolations.push(...result.only);
  }
  const entries = [...map.values()].sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.kind.localeCompare(b.kind) ||
      a.subject.localeCompare(b.subject) ||
      a.condition.localeCompare(b.condition),
  );
  return { entries, onlyViolations, filesScanned: files.length };
}
export function readSkipBaseline(
  file: string,
): { ok: true; baseline: SkipBaseline } | { ok: false; error: string } {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: false, error: '无法读取 skip 基线文件' };
  }
  try {
    const data = JSON.parse(text) as Partial<SkipBaseline>;
    if (!data || data.version !== 1 || !Array.isArray(data.entries)) {
      return { ok: false, error: 'skip 基线格式不正确（需要 version 1 + entries）' };
    }
    return {
      ok: true,
      baseline: { version: 1, entries: data.entries as SkipEntry[] },
    };
  } catch {
    return { ok: false, error: 'skip 基线不是合法 JSON' };
  }
}
export function writeSkipBaseline(file: string, entries: readonly SkipEntry[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
}
function entryKey(entry: SkipEntry): string {
  return `${entry.file}\0${entry.kind}\0${entry.subject}\0${entry.condition}`;
}
export function compareSkipBaseline(
  scanned: readonly SkipEntry[],
  baseline: readonly SkipEntry[],
): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const scannedMap = new Map<string, SkipEntry>();
  for (const item of scanned) {
    const key = entryKey(item);
    const existing = scannedMap.get(key);
    if (existing) existing.count += item.count || 1;
    else scannedMap.set(key, { ...item, count: item.count || 1 });
  }
  const baselineMap = new Map<string, SkipEntry>();
  for (const item of baseline) {
    if (!item || typeof item !== 'object' || !item.file || !item.kind || !item.subject) {
      problems.push('基线存在格式无效条目');
      continue;
    }
    if (!item.reason || typeof item.reason !== 'string') {
      problems.push(`基线条目缺少 reason：${item.file}`);
    }
    const key = entryKey(item);
    const existing = baselineMap.get(key);
    if (existing) existing.count += item.count || 1;
    else baselineMap.set(key, { ...item, count: item.count || 1 });
  }
  for (const [key, item] of scannedMap) {
    const registered = baselineMap.get(key);
    if (!registered) {
      problems.push(
        `未登记跳过：${item.file} [${item.kind}] ${item.subject}（${item.condition || '-'}）`,
      );
      continue;
    }
    if (registered.count !== item.count) {
      problems.push(
        `跳过计数与基线不一致：${item.file} [${item.kind}] ${item.subject}（源码 ${item.count}，基线 ${registered.count}）`,
      );
    }
  }
  for (const [key, item] of baselineMap) {
    if (!scannedMap.has(key)) {
      problems.push(
        `基线登记但源码已无对应跳过：${item.file} [${item.kind}] ${item.subject}（请显式更新基线）`,
      );
    }
  }
  return { ok: problems.length === 0, problems };
}
export function mergeBaselineMetadata(
  scanned: readonly SkipEntry[],
  previous: readonly SkipEntry[],
): SkipEntry[] {
  const prev = new Map<string, SkipEntry>();
  for (const item of previous) prev.set(entryKey(item), item);
  return scanned.map((item) => {
    const old = prev.get(entryKey(item));
    return {
      ...item,
      reason: old?.reason || item.reason,
      category: old?.category || item.category,
      count: item.count,
    };
  });
}
