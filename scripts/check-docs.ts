#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
export const REQUIRED_FILES =
  'AGENTS.md,CLAUDE.md,DESIGN.md,README.md,CHANGELOG.md,docs/README.md,docs/architecture.md,docs/coding-standards.md,docs/usage.md,docs/ai-workbench-mcp.md,docs/ai-model-types.md,docs/test-data-fixture.md,docs/pipeline-artifacts.md'.split(
    ',',
  );
const SKIP = new Set(['docs/pipeline-artifacts.md']);
export const LINE_LIMITS: [string, number][] =
  'AGENTS.md:120;CLAUDE.md:50;README.md:320;DESIGN.md:320;docs/README.md:100;docs/architecture.md:220'
    .split(';')
    .map((s) => [s.split(':')[0], Number(s.split(':')[1])]);
const FORBIDDEN = [
  ['E:', 'myproject', 'yml'].join('\\'),
  'public/css/app.css,public/js/ui.js,src/ai-gateway.js,src/ai-protocol.js,src/ai-tools.js,src/substore/',
]
  .join(',')
  .split(',');
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9]{10,}/,
  /hk_[A-Za-z0-9]{32,}/,
  /spt_[A-Za-z0-9]{32,}/,
  /ghp_[A-Za-z0-9]{10,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /\bpat_[A-Za-z0-9]{48}\b/,
  /AKIA[0-9A-Z]{16}/,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
  /sdk_[A-Za-z0-9]{8}_[A-Za-z0-9]{16,}/,
  /AIza[0-9A-Za-z_-]{20,}/,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/,
  /Bearer\s+[A-Za-z0-9._-]{12,}/,
  /(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9_./+-]{12,}/i,
];
const PLACEHOLDER = /^(?:x{6,}|<[^>]+>|your[-_].*|example.*|change[-_]?me|placeholder|请替换.*)$/i;
const STALE_VALUES = ['1.32.0', '92 个测试', '16 个测试', '16 个并行', '最多 16'];
// 3.0 已删除/迁移的模块路径：current 文档不得作为现状描述；历史/旧→新说明行用
// `<!-- stale-path-ok -->` 逐条豁免（docs/archive/ 与 archived/deprecated 文档整文件跳过）。
export const STALE_PATHS = [
  'src/modules/ai-admin/handlers.js',
  'src/modules/ai-assistant/upstream.js',
  'src/modules/ai-assistant/chat.ts',
  'src/modules/ai-assistant/budgets.ts',
  'src/modules/b5a/ai-chat/service.ts',
  'src/http/fastify/routes/b5a-ai-chat-routes.ts',
  'src/modules/ai-gateway/usage/counters.js',
  'src/modules/mcp/patrol.js',
  'src/modules/versions/redact/index.js',
  'src/db.js',
  'src/http/server.js',
  'src/http/static.js',
  'src/aggregate-versions.js',
  'src/resources.js',
  'src/aggregates.js',
  'src/logs.js',
  'src/tvbox.js',
  'src/substore.js',
  'src/versions.js',
  'src/notifications.js',
  'src/audit-detail.js',
  'src/book-source-checks.js',
  'src/mcp.js',
  'src/family.js',
  'src/profile.js',
  'src/mcp-gateway.js',
  'src/subscription-checks.js',
  'src/tvbox-checks.js',
  'src/mcp-upstream.js',
  'src/holiday-fetch.js',
  // 2.10.2→3.0 迁移文档已归档至 docs/archive/migrations/，迁移 CLI 已删除；
  // current 文档不得再引用旧位置（历史行用 <!-- stale-path-ok --> 豁免）。
  'docs/migrations/3.0-upgrade.md',
  'docs/migrations/3.0-deploy.md',
];
const STALE_ALLOW = '<!-- stale-path-ok -->';

interface Finding {
  level: string;
  rule: string;
  file: string;
  line: number;
  message: string;
}

type AddFinding = (
  level: string,
  rule: string,
  file: string,
  line: number,
  message: string,
) => void;

interface Frontmatter {
  status?: string;
  owner?: string;
  updated?: string;
  canonical_for?: string | string[];
  [key: string]: string | string[] | undefined;
}

interface ThemeEntry {
  dark: string;
  light: string;
}

interface DesignSections {
  colors: Record<string, string>;
  typography: Record<string, Record<string, string>>;
  rounded: Record<string, string>;
  spacing: Record<string, string>;
  [key: string]: Record<string, string> | Record<string, Record<string, string>>;
}

interface DesignData {
  colors: Record<string, string>;
  typography: Record<string, Record<string, string>>;
  rounded: Record<string, string>;
  spacing: Record<string, string>;
}

type DesignWithText = DesignData & { text: string };

const pairs = (s: string): string[][] => s.split(';').map((x) => x.split(':'));
const ROLE_NAMES = 'product,ui,dev,test,deploy,assistant'.split(',');
// 内部角色/技能文档（隐藏工具目录）不随公开仓库发布；目录名由发现得到，公开脚本不写死。
function internalDocsRoot(base: string): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !entry.name.startsWith('.') || entry.name === '.git') continue;
    if (fs.existsSync(path.join(base, entry.name, 'agents'))) return entry.name;
  }
  return null;
}
const escapeRegExp = (value: string): string =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const roleFiles = (root: string) =>
  ROLE_NAMES.map((role) => [
    `${root}/agents/${role === 'assistant' ? 'context/assistant' : role}.md`,
    role,
  ]);
const COLOR_MAP = pairs(
  'primary:--color-accent;primary-strong:--color-accent-strong;on-primary:--color-on-accent;on-danger:--color-on-danger;bg:--color-bg;surface:--color-surface;surface-raised:--color-surface-raised;surface-sunken:--color-surface-sunken;text:--color-text;text-soft:--color-text-soft;muted:--color-muted;border-soft:--color-border:--sd-border-soft;border-control:--color-border-control;info:--color-info;success:--color-success;warn:--color-warn;danger:--color-danger;danger-strong:--color-danger-strong;focus:--color-focus;particle:--sd-particle;spotlight:--sd-spotlight',
);
const TYPE_MAP = pairs(
  'body:--text-body:--text-body-line:--weight-regular:--font-sans;body-lg:--text-body-lg:--text-body-lg-line:--weight-regular:--font-sans;title-sm:--text-title-sm:--text-title-sm-line:--weight-semibold:--font-sans;meta:--text-meta:--text-meta-line:--weight-regular:--font-mono',
);
const SPACE_MAP: [string, string, number][] = pairs(
  'space-1:--space-1:0;space-2:--space-2:0;space-3:--space-3:0;space-4:--space-4:0;control-sm:--control-sm:0;control-md:--control-md:0;control-lg:--control-lg:0;control-mobile:--control-mobile:0;card-min-h:--sd-card-min-h:0;card-min-h-md:--sd-card-min-h:720;card-pad:--sd-card-pad:0;card-pad-md:--sd-card-pad:720;card-actions-h:--sd-card-actions-h:0;layout-sidebar:--layout-sidebar:0;layout-rail:--layout-rail:0',
).map(([a, b, c]) => [a, b, Number(c)]);
// 50 个语义 token（02-ui.md §2.2）：21 colors + 4 typography + 15 spacing + 3 radius
// + 2 shadow + 1 z + 4 breakpoint；z-dialog 不在映射内，仅保留在 DESIGN 正文。
export const DESIGN_TOKEN_MAP = [
  ...COLOR_MAP.map(([n]) => n),
  ...TYPE_MAP.map(([n]) => n),
  ...SPACE_MAP.map(([n]) => n),
  ...['radius-sm', 'radius-lg', 'radius-xl', 'shadow-panel', 'shadow-modal', 'z-sticky'],
  ...['breakpoint-sm', 'breakpoint-md', 'breakpoint-lg', 'breakpoint-xl'],
];
const SKIP_DIRS = new Set(
  'node_modules,.git,pipeline,screenshots,coverage,dist,data,public,test-results'.split(','),
);
const walk = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        if (SKIP_DIRS.has(e.name) || e.isSymbolicLink()) return [];
        const full = path.join(dir, e.name);
        return e.isDirectory() ? walk(full) : [full];
      })
    : [];
const rel = (root: string, file: string): string =>
  path.relative(root, file).split(path.sep).join('/');
const lineOf = (text: string, index: number): number => text.slice(0, index).split('\n').length;
const lineCount = (text: string): number =>
  text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
const stripCode = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
const isLink = (target: string) =>
  target && !/^(https?:|mailto:|#)/.test(target) && !/[[\]{}*]/.test(target);
const isExternal = (target: string): boolean => /^https?:\/\//i.test(target);
const isExternalValid = (target: string): boolean => {
  try {
    const { protocol, hostname } = new URL(target);
    return /^https?:$/.test(protocol) && hostname.length > 0;
  } catch {
    return false;
  }
};
function frontmatter(text: string): Frontmatter | null {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  return Object.fromEntries(
    m[1].split('\n').flatMap((raw): [string, string | string[]][] => {
      const kv = raw.match(/^([\w-]+):\s*(.*)$/);
      if (!kv) return [];
      const v = kv[2].trim();
      if (!v.startsWith('[')) return [[kv[1], v.replace(/["']/g, '')]];
      const list = v
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/["']/g, ''));
      return [[kv[1], list.filter(Boolean)]];
    }),
  );
}
function section(block: string, name: string): string[] {
  const m = block.match(new RegExp(`^${name}:\\s*\\n((?:[ \\t]+.*\\n?)*)`, 'm'));
  return m ? m[1].split('\n').filter(Boolean) : [];
}
function parseDesign(block: string): DesignData {
  const d: DesignSections = { colors: {}, typography: {}, rounded: {}, spacing: {} };
  for (const key of ['colors', 'rounded', 'spacing'])
    for (const line of section(block, key)) {
      const m = line.match(/^\s{2}([\w-]+):\s*(.+)$/);
      if (m) d[key][m[1]] = m[2].trim().replace(/["']/g, '');
    }
  for (const line of section(block, 'typography')) {
    const m = line.match(/^\s{2}([\w-]+):\s*\{(.*)\}\s*$/);
    if (!m) continue;
    d.typography[m[1]] = Object.fromEntries(
      [...m[2].matchAll(/([\w-]+):\s*("[^"]*"|'[^']*'|[^,]+)/g)].map((p) => [
        p[1],
        p[2].trim().replace(/["']/g, ''),
      ]),
    );
  }
  return d;
}
function cssBlock(text: string, selector: string, from = 0): string | null {
  const idx = text.indexOf(selector, from);
  const start = idx < 0 ? -1 : text.indexOf('{', idx);
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}' && --depth === 0) return text.slice(start + 1, i);
  }
  return null;
}
const decls = (block: string | null | undefined): Record<string, string> =>
  block
    ? Object.fromEntries(
        [...block.matchAll(/(--[\w-]+)\s*:\s*([\s\S]*?);/g)].map((m) => [m[1], m[2].trim()]),
      )
    : {};
const norm = (v: string | null) =>
  String(v).replace(/\s+/g, '').replace(/["']/g, '').replace(/0\./g, '.').replace(/px/g, '');
function themeMap(text: string): Record<string, ThemeEntry> {
  const out: Record<string, ThemeEntry> = {};
  const body = text.split('### Theme Mapping')[1]?.split('\n## ')[0] ?? '';
  for (const m of body.matchAll(/^\|\s*([\w-]+)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*$/gm))
    if (m[1] !== 'token') out[m[1]] = { dark: m[2].trim(), light: m[3].trim() };
  return out;
}
const expect = (
  add: AddFinding,
  token: string,
  actual: string | null | undefined,
  expected: string | null | undefined,
  label: string,
): void => {
  if (actual === undefined) add('error', 'D015', 'DESIGN.md', 1, `${label} 缺少 ${token}`);
  else if (expected !== undefined && norm(actual) !== norm(expected))
    add('error', 'D015', 'DESIGN.md', 1, `${label} ${token} ${actual} != ${expected}`);
};
function checkColors(
  d: DesignData,
  map: Record<string, ThemeEntry>,
  root: Record<string, string>,
  light: Record<string, string>,
  add: AddFinding,
): void {
  for (const [token, darkVar, lightVar = darkVar] of COLOR_MAP) {
    expect(add, token, d.colors[token], root[darkVar], 'colors');
    if (!map[token]) add('error', 'D015', 'DESIGN.md', 1, `Theme Mapping 缺少 ${token}`);
    else expect(add, token, map[token].dark, root[darkVar], 'Theme Mapping dark');
    if (light[lightVar] !== undefined)
      expect(add, token, map[token]?.light, light[lightVar], 'Theme Mapping light');
  }
}
function checkType(d: DesignData, root: Record<string, string>, add: AddFinding): void {
  for (const [name, size, leading, weight, font] of TYPE_MAP) {
    const e = d.typography[name];
    if (!e) {
      add('error', 'D015', 'DESIGN.md', 1, `typography 缺少 ${name}`);
    } else
      for (const [prop, actual, expected] of [
        ['fontSize', e.fontSize, root[size]],
        ['lineHeight', e.lineHeight, root[leading]],
        ['fontWeight', e.fontWeight, root[weight]],
        ['fontFamily', e.fontFamily, root[font]],
      ])
        if (expected !== undefined && norm(actual) !== norm(expected))
          add('error', 'D015', 'DESIGN.md', 1, `${name}.${prop} ${actual} != ${expected}`);
  }
}
function checkGeometry(
  d: DesignWithText,
  css: string,
  root: Record<string, string>,
  media720: Record<string, string>,
  media900: Record<string, string>,
  add: AddFinding,
): void {
  for (const n of ['sm', 'lg', 'xl'])
    expect(add, n, d.rounded[n], root[`--radius-${n}`], 'rounded');
  for (const [n, v, media] of SPACE_MAP) {
    const scope = media === 720 ? media720 : media === 900 ? media900 : root;
    expect(add, n, d.spacing[n], scope[v], 'spacing');
  }
  for (const n of ['breakpoint-sm', 'breakpoint-md', 'breakpoint-lg', 'breakpoint-xl'])
    expect(add, n, d.spacing[n], css.match(new RegExp(`--${n}:\\s*([^;]+);`))?.[1], 'spacing');
  const light = decls(cssBlock(css, ":root[data-theme='light']"));
  for (const n of ['panel', 'modal']) {
    const dark = d.text.match(new RegExp(`^shadow-${n}:\\s*(.+)$`, 'm'))?.[1];
    const lite = d.text.match(
      new RegExp(`\\x60shadow-${n}\\x60\\s*=\\s*\\x60([^\\x60]+)\\x60`),
    )?.[1];
    if (!dark) add('error', 'D015', 'DESIGN.md', 1, `缺少 shadow-${n}`);
    else expect(add, `shadow-${n}`, dark, root[`--shadow-${n}`], 'shadow dark');
    if (lite) expect(add, `shadow-${n}`, lite, light[`--shadow-${n}`], 'shadow light');
  }
  const z = d.text.match(/`?z-sticky:\s*(\d+)/)?.[1];
  expect(add, 'z-sticky', z, root['--z-sticky'], 'z-index');
}
function checkDesign(root: string, add: AddFinding): void {
  const files = ['DESIGN.md', 'web/src/styles/tokens.css'].map((f) => path.join(root, f));
  if (files.some((f) => !fs.existsSync(f))) return;
  if (DESIGN_TOKEN_MAP.length !== 50 || new Set(DESIGN_TOKEN_MAP).size !== 50)
    add('error', 'D015', 'scripts/check-docs.ts', 1, 'DESIGN_TOKEN_MAP 应为 50 个唯一 token');
  const [designFile, tokensFile] = files;
  const text = fs.readFileSync(designFile, 'utf8');
  const end = text.indexOf('\n---', 4);
  if (end < 0) return add('error', 'D015', 'DESIGN.md', 1, '缺少 YAML frontmatter');
  const css = fs.readFileSync(tokensFile, 'utf8');
  const d = { ...parseDesign(text.slice(4, end)), text };
  const rootBlock = decls(cssBlock(css, ':root {'));
  checkColors(d, themeMap(text), rootBlock, decls(cssBlock(css, ":root[data-theme='light']")), add);
  checkType(d, rootBlock, add);
  const media720 = decls(cssBlock(css, '@media (width >= 720px)'));
  const media900 = decls(cssBlock(css, '@media (width >= 900px)'));
  checkGeometry(d, css, rootBlock, media720, media900, add);
}
function checkFrontmatter(files: string[], base: string, add: AddFinding): void {
  const topics = new Map<string | string[], string>();
  for (const file of files) {
    const r = rel(base, file);
    if (r.startsWith('docs/archive/') || SKIP.has(r)) continue;
    const data = frontmatter(fs.readFileSync(file, 'utf8'));
    if (!data) add('error', 'D002', r, 1, '缺少 frontmatter（status/owner/updated/canonical_for）');
    if (!data) continue;
    for (const key of ['status', 'owner', 'updated'])
      if (!data[key]) add('error', 'D002', r, 1, `frontmatter 缺少 ${key}`);
    if (data.updated && !/^\d{4}-\d{2}-\d{2}$/.test(data.updated))
      add('error', 'D002', r, 1, `updated 不是 ISO 日期：${data.updated}`);
    if (!['current', 'draft', 'archived', 'deprecated'].includes(data.status ?? ''))
      add('error', 'D002', r, 1, `status 非法：${data.status}`);
    if (data.status !== 'current') continue;
    const list = [data.canonical_for]
      .flat()
      .filter((topic): topic is string => typeof topic === 'string' && topic !== '');
    if (!list.length) add('error', 'D002', r, 1, 'current 文档缺少 canonical_for');
    for (const topic of list)
      if (topics.has(topic))
        add('error', 'D003', r, 1, `canonical_for "${topic}" 已有 current：${topics.get(topic)}`);
      else topics.set(topic, r);
  }
}
const agentLineLimit = (r: string, root: string): number => {
  const rolePattern = new RegExp(
    `^${escapeRegExp(root)}/agents/(?:product|ui|dev|test|deploy)\\.md$`,
  );
  if (rolePattern.test(r) || r.endsWith('/shared.md')) return 60;
  return r.includes('/context/') ? 100 : r.startsWith(`${root}/skills/`) ? 200 : 80;
};
function checkLimits(files: string[], base: string, add: AddFinding): void {
  for (const [file, max] of LINE_LIMITS) {
    const target = path.join(base, file);
    if (!fs.existsSync(target)) continue;
    const n = lineCount(fs.readFileSync(target, 'utf8'));
    if (n > max) add('error', 'D008', file, 1, `${n} 行 > 上限 ${max}`);
  }
  const internalRoot = internalDocsRoot(base);
  if (!internalRoot) return;
  for (const file of files) {
    const r = rel(base, file);
    if (!r.startsWith(`${internalRoot}/agents/`) && !r.startsWith(`${internalRoot}/skills/`))
      continue;
    const max = agentLineLimit(r, internalRoot);
    const n = lineCount(fs.readFileSync(file, 'utf8'));
    if (n > max) add('error', 'D008', r, 1, `${n} 行 > 上限 ${max}`);
  }
}
function checkLinks(files: string[], base: string, add: AddFinding): void {
  for (const file of files) {
    const r = rel(base, file);
    if (r.startsWith('docs/archive/') || SKIP.has(r)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const data = frontmatter(text);
    const current =
      r.startsWith('docs/') && data && !['archived', 'deprecated'].includes(data.status ?? '');
    // 链接匹配限制在单行：跨行的 `[`…`](…)` 巨吞匹配会把 `[`/`]` 混入捕获组、
    // 被 isLink 过滤后整段跳过，遮蔽同段真实链接（曾致 usage.md 失效链接漏检）。
    for (const m of stripCode(text).matchAll(/!?\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
      const raw = m[1].trim();
      if (isExternal(raw)) {
        // D016：外链只做格式校验（不联网）；错误不回显完整 URL。
        if (!isExternalValid(raw))
          add('error', 'D016', r, lineOf(text, m.index), '外部链接格式非法');
        continue;
      }
      if (raw.startsWith('mailto:') || raw.startsWith('#')) continue;
      const target = raw.split('#')[0].trim();
      if (!isLink(target)) continue;
      const resolved = path.resolve(path.dirname(file), target);
      const archived = rel(base, resolved).startsWith('docs/archive/');
      if (archived && current)
        add('error', 'D004', r, lineOf(text, m.index), `current 文档链接到 archived：${target}`);
      else if (!archived && !fs.existsSync(resolved))
        add('error', 'D007', r, lineOf(text, m.index), `链接目标不存在：${target}`);
    }
    if (r === 'CHANGELOG.md' || r === 'docs/usage.md') continue;
    for (const value of [...FORBIDDEN, ...STALE_VALUES]) {
      const at = text.indexOf(value);
      if (at >= 0) add('error', 'D009', r, lineOf(text, at), `过期路径/版本/数量：${value}`);
    }
  }
}
function checkStalePaths(files: string[], base: string, add: AddFinding): void {
  for (const file of files) {
    const r = rel(base, file);
    if (r.startsWith('docs/archive/')) continue;
    if (r === 'CHANGELOG.md' || SKIP.has(r)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const data = frontmatter(text);
    if (data && ['archived', 'deprecated'].includes(data.status ?? '')) continue;
    for (const line of text.split('\n')) {
      if (line.includes(STALE_ALLOW)) continue;
      for (const stale of STALE_PATHS) {
        if (!line.includes(stale)) continue;
        add(
          'error',
          'D017',
          r,
          lineOf(text, text.indexOf(line)),
          `current 文档仍引用已删除路径：${stale}`,
        );
        break;
      }
    }
  }
}
function checkPolicy(files: string[], base: string, add: AddFinding): void {
  for (const file of files) {
    const r = rel(base, file);
    const text = fs.readFileSync(file, 'utf8');
    for (const re of SECRET_PATTERNS) {
      const m = re.exec(text);
      if (!m) continue;
      const value = m[0].replace(/^.*?[:=]\s*|^Bearer\s+/i, '').replace(/^['"]|['"]$/g, '');
      if (!PLACEHOLDER.test(value)) add('error', 'D010', r, lineOf(text, m.index), '疑似密钥/凭据');
    }
  }
}
function checkAgents(files: string[], base: string, add: AddFinding): void {
  const internalRoot = internalDocsRoot(base);
  if (!internalRoot) return;
  const agentsPrefix = `${internalRoot}/agents/`;
  const internalRef = new RegExp(`^(?:${escapeRegExp(internalRoot)}/agents/|context/)[^\\x60]+$`);
  for (const file of files.filter((f) => rel(base, f).startsWith(agentsPrefix))) {
    const r = rel(base, file);
    const text = fs.readFileSync(file, 'utf8');
    // 所有 agent（含 worker/prep/ai-gateway/context）开工前必须先读入口与索引。
    for (const ref of ['AGENTS.md', 'docs/README.md'])
      if (!text.includes(ref)) add('error', 'D011', r, 1, `缺少必读引用：${ref}`);
    for (const m of text.matchAll(
      /`((?:AGENTS|CLAUDE|DESIGN|README|CHANGELOG)\.md|docs\/[^`]+|[^`]+\/agents\/[^`]+|context\/[^`]+)`/g,
    )) {
      const raw = m[1];
      if (/[*<>{}$]/.test(raw)) continue;
      if (!internalRef.test(raw) && !raw.startsWith('docs/') && !/^[A-Z]+\.md$/.test(raw)) continue;
      const target = raw.startsWith('context/') ? `${agentsPrefix}${raw}` : raw;
      if (target.startsWith('docs/archive/'))
        add('error', 'D011', r, lineOf(text, m.index), `agent 必读指向 archived：${raw}`);
      else if (!fs.existsSync(path.join(base, target)))
        add('error', 'D011', r, lineOf(text, m.index), `agent 必读路径不存在：${raw}`);
      else if (target.endsWith('.md')) {
        const data = frontmatter(fs.readFileSync(path.join(base, target), 'utf8'));
        if (data && data.status !== 'current')
          add('error', 'D011', r, lineOf(text, m.index), `agent 必读指向 ${data.status}：${raw}`);
      }
    }
  }
  for (const [file, role] of roleFiles(internalRoot)) {
    if (!fs.existsSync(path.join(base, file))) continue;
    const text = fs.readFileSync(path.join(base, file), 'utf8');
    const third = file.includes('/context/')
      ? text.indexOf('本文件')
      : text.indexOf(`${agentsPrefix}context/${role}.md`);
    const ok =
      text.indexOf('AGENTS.md') >= 0 &&
      text.indexOf('AGENTS.md') < text.indexOf('docs/README.md') &&
      text.indexOf('docs/README.md') < third;
    if (!ok) {
      const msg = `入口顺序应为 AGENTS.md → docs/README.md → 角色 context/${role}.md`;
      add('error', 'D012', file, 1, msg);
    }
  }
}
function checkVersion(base: string, add: AddFinding): void {
  const pkgFile = path.join(base, 'package.json');
  const readmeFile = path.join(base, 'README.md');
  if (!fs.existsSync(pkgFile) || !fs.existsSync(readmeFile)) return;
  const pkg: { version?: string } = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  const text = fs.readFileSync(readmeFile, 'utf8');
  const m = text.match(
    /当前版本[：:]\s*\**\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/,
  );
  if (!m) return add('error', 'D013', 'README.md', 1, '未找到“当前版本”');
  const msg = `README 版本 ${m[1]} != package.json ${pkg.version}`;
  if (m[1] !== pkg.version) add('error', 'D013', 'README.md', lineOf(text, m.index ?? 0), msg);
}
function checkEnglishVersion(base: string, add: AddFinding): void {
  const pkgFile = path.join(base, 'package.json');
  const readmeFile = path.join(base, 'README.en.md');
  if (!fs.existsSync(pkgFile) || !fs.existsSync(readmeFile)) return;
  const pkg: { version?: string } = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  const text = fs.readFileSync(readmeFile, 'utf8');
  const m = text.match(
    /Current version:\s*\**\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/,
  );
  if (!m) return add('error', 'D018', 'README.en.md', 1, '未找到 “Current version”');
  const msg = `README.en 版本 ${m[1]} != package.json ${pkg.version}`;
  if (m[1] !== pkg.version) add('error', 'D018', 'README.en.md', lineOf(text, m.index ?? 0), msg);
}
export function checkDocs(root = process.cwd(), options: { designTokens?: boolean } = {}) {
  const findings: Finding[] = [];
  const base = path.resolve(root);
  const add: AddFinding = (level, rule, file, line, message) =>
    findings.push({ level, rule, file, line, message });
  for (const file of REQUIRED_FILES)
    if (!fs.existsSync(path.join(base, file))) add('error', 'D001', file, 1, '必需文件不存在');
  const md = walk(base).filter((f) => f.endsWith('.md'));
  const docs = md.filter((f) => rel(base, f).startsWith('docs/'));
  checkFrontmatter(docs, base, add);
  checkLimits(md, base, add);
  checkLinks(md, base, add);
  checkPolicy(md, base, add);
  checkStalePaths(md, base, add);
  checkAgents(md, base, add);
  checkVersion(base, add);
  checkEnglishVersion(base, add);
  if (options.designTokens !== false) checkDesign(base, add);
  const errors = findings.filter((f) => f.level === 'error').length;
  const warnings = findings.filter((f) => f.level === 'warning').length;
  return {
    findings,
    stats: { root: base, files: md.length, docs: docs.length, errors, warnings },
  };
}
const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const started = Date.now();
  const { findings, stats } = checkDocs(process.argv[2] || process.cwd());
  for (const f of findings)
    console.log(`${f.level === 'error' ? 'E' : 'W'} ${f.rule} ${f.file}:${f.line} ${f.message}`);
  console.log(
    `\ndocs:check — ${stats.files} md files, ${stats.errors} errors, ${stats.warnings} warnings (${Date.now() - started}ms)`,
  );
  process.exit(stats.errors ? 1 : 0);
}
