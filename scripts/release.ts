#!/usr/bin/env node
// 发版版本号同步：把“应用当前版本”的白名单位点从 package.json 当前版本改为目标版本，
// 并在 CHANGELOG.md 顶部插入新版本段模板。
//
// 用法：
//   node scripts/release.ts <X.Y.Z[-prerelease]> [--strict] [--dry-run|--write] [--date YYYY-MM-DD] [--root <目录>]
//
// - 默认与 --dry-run 都只预览，不写任何文件；只有显式 --write 才写盘。
// - 默认接受 SemVer 的 X.Y.Z 与 X.Y.Z-<prerelease>；--strict 只接受 X.Y.Z。
// - 目标版本必须按 SemVer 大于 package.json 当前版本（终版高于任意预发布；rc 高于 beta 高于 alpha；alpha.2 高于 alpha.1）。
// - 每个白名单位点必须恰好匹配 1 处；任何位点失败整体报错，不做部分写入。
// - --date 覆盖 CHANGELOG 标题日期（默认本地当天）；--root 指定仓库根（默认 cwd，主要供测试夹具使用）。
// - 不执行 git commit/tag/push、npm install，也不启动任何子进程；写入后请手工检查、commit、打 tag。
//
// 不在白名单的说明：src/infra/config.js 的 VERSION 直接读取 package.json，无需同步；
// 源码/文档中“（2.5.0）/2.5.0 起”等历史注释与 CHANGELOG 已有段一律不碰。

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface Versions {
  current: string;
  next: string;
}

interface BlockSpec {
  start: RegExp;
  end: RegExp;
}

export interface Site {
  id: string;
  file: string;
  block?: BlockSpec;
  pattern: (cur: string) => RegExp;
  transform?: (line: string, versions: Versions) => string;
}

interface ParsedVersion {
  parts: number[];
  prerelease: string[];
}

interface PlannedEdit {
  file: string;
  line: number;
  index: number;
  before: string;
  after: string;
}

interface ChangelogPlan {
  file: string;
  line: number;
  index: number;
  removeEnd?: number;
  insert: string[];
}

interface ReleaseOptions {
  root: string;
  version: string;
  date?: string;
  strict?: boolean;
}

interface ReleasePlan {
  root: string;
  current: string;
  version: string;
  date: string;
  edits: PlannedEdit[];
  changelog: ChangelogPlan;
  files: Map<string, string>;
}

interface ArgOptions {
  mode: string;
  positional: string[];
  strict?: boolean;
  date?: string;
  root?: string;
}

interface ParsedArgs extends ArgOptions {
  version: string;
}

const VERSION_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const USAGE = [
  '用法：node scripts/release.ts <X.Y.Z[-prerelease]> [--strict] [--dry-run|--write] [--date YYYY-MM-DD] [--root <目录>]',
  '  默认/--dry-run：只预览不写盘；--write：写入白名单文件；',
  '  --strict：只接受 X.Y.Z（拒绝预发布）；--date：CHANGELOG 标题日期（默认本地当天）；',
  '  --root：仓库根目录（默认当前目录，供测试夹具使用）。',
].join('\n');

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 白名单：每项只改一行，且必须恰好匹配 1 处。
export const SITES: Site[] = [
  {
    // 版本唯一事实来源；config.js 的 VERSION 与 mcp-server 都从这里读取。
    id: 'package.json version',
    file: 'package.json',
    pattern: (cur) => new RegExp(`^  "version": "${escapeRe(cur)}",?$`),
  },
  {
    // lock 根 version 需与 package.json 一致（npm ci 校验）；缩进 2 空格只有根级一处。
    id: 'package-lock.json 根 version',
    file: 'package-lock.json',
    pattern: (cur) => new RegExp(`^  "version": "${escapeRe(cur)}",?$`),
  },
  {
    // lock packages[""] 描述根包自身；只在该块内查找，避免误改同版本号的依赖。
    id: 'package-lock.json packages[""].version',
    file: 'package-lock.json',
    block: { start: /^ {4}"": \{$/, end: /^ {4}\},?$/ },
    pattern: (cur) => new RegExp(`^ {6}"version": "${escapeRe(cur)}",?$`),
  },
  {
    // README 只保留一行“当前版本”，面向读者展示。
    id: 'README.md 当前版本',
    file: 'README.md',
    pattern: (cur) => new RegExp(`当前版本：\\*\\*${escapeRe(cur)}\\*\\*`),
  },
  {
    // 英文 README 的当前版本行必须与 package.json 一致（test/english-docs.test.js 断言）。
    id: 'README.en.md current version',
    file: 'README.en.md',
    pattern: (cur) => new RegExp(`Current version: \\*\\*${escapeRe(cur)}\\*\\*`),
  },
  {
    // package.json 读取失败时 MCP serverInfo.version 的兜底值，须与当前版本一致。
    // S6-6b-1 起常量位于 mcp-server 私有 core 模块。
    id: 'src/modules/mcp-server/core/constants.ts 兜底版本',
    file: 'src/modules/mcp-server/core/constants.ts',
    pattern: (cur) => new RegExp(`packageInfo\\.version \\|\\| '${escapeRe(cur)}'`),
  },
];

// 采集器版本跟随正式应用版本；预发布（--strict 关闭）不更新，保持最近正式版。
export const AGENT_SITE: Site = {
  id: 'src/shared/agent-version.ts AGENT_VERSION',
  file: 'src/shared/agent-version.ts',
  pattern: () => /^export const AGENT_VERSION = '\d+\.\d+\.\d+';$/,
  transform: (line, versions) => line.replace(/'\d+\.\d+\.\d+'/, `'${versions.next}'`),
};

export class ReleaseError extends Error {}

export function parseVersion(text: string): ParsedVersion {
  const match = VERSION_RE.exec(String(text ?? ''));
  if (!match)
    throw new ReleaseError(
      `版本格式无效：${text}（必须是 X.Y.Z 或 X.Y.Z-<prerelease>，不带 v 前缀/构建元数据）`,
    );
  return {
    parts: match.slice(1, 4).map(Number),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function isNumericIdentifier(value: string): boolean {
  return /^(?:0|[1-9]\d*)$/.test(value);
}

function comparePrerelease(a: string[], b: string[]): number {
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1;
  if (!b.length) return -1;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    if (a[i] === b[i]) continue;
    const [aNumeric, bNumeric] = [isNumericIdentifier(a[i]), isNumericIdentifier(b[i])];
    if (aNumeric && bNumeric) return Number(a[i]) > Number(b[i]) ? 1 : -1;
    if (aNumeric) return -1;
    if (bNumeric) return 1;
    return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

export function compareVersions(a: string, b: string): number {
  const [pa, pb] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i += 1) {
    if (pa.parts[i] !== pb.parts[i]) return pa.parts[i] > pb.parts[i] ? 1 : -1;
  }
  return comparePrerelease(pa.prerelease, pb.prerelease);
}

export function localDate(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function blockRange(
  lines: string[],
  block: BlockSpec | undefined,
  siteId: string,
): [number, number] {
  if (!block) return [0, lines.length];
  const starts = lines.flatMap((line, i) => (block.start.test(line) ? [i] : []));
  if (starts.length !== 1) {
    throw new ReleaseError(`${siteId}：定位块应恰好 1 处，实际 ${starts.length} 处`);
  }
  const endOffset = lines.slice(starts[0] + 1).findIndex((line) => block.end.test(line));
  if (endOffset < 0) throw new ReleaseError(`${siteId}：定位块未闭合`);
  return [starts[0] + 1, starts[0] + 1 + endOffset];
}

export function planSite(site: Site, lines: string[], versions: Versions): PlannedEdit {
  const regex = site.pattern(versions.current);
  const [from, to] = blockRange(lines, site.block, site.id);
  const hits = [];
  for (let i = from; i < to; i += 1) if (regex.test(lines[i])) hits.push(i);
  if (hits.length !== 1) {
    throw new ReleaseError(
      `${site.id}（${site.file}）：应恰好匹配 1 处 ${versions.current}，实际 ${hits.length} 处`,
    );
  }
  const index = hits[0];
  const before = lines[index];
  const after = site.transform
    ? site.transform(before, versions)
    : before.replace(regex, (m) => m.replace(versions.current, versions.next));
  return { file: site.file, line: index + 1, index, before, after };
}

export function changelogBlock(
  version: string,
  date: string,
  body: string[] | null = null,
): string[] {
  if (Array.isArray(body) && body.length) {
    return [`### ${version}（${date}）`, '', ...body, ''];
  }
  return [
    `### ${version}（${date}）`,
    '',
    '（待补：一句话概述本版本的用户可见变化与影响范围。）',
    '',
    '- **（待补：改动要点）**：……',
    '- **不兼容变更（旧 → 新）**：（待补；无则写“无”）',
    `- **版本**：\`package.json\`、\`package-lock.json\`、\`src/modules/mcp-server/core/constants.ts\` 兜底、\`README.md\`、\`README.en.md\` 统一为 ${version}；\`/health\` 返回 \`{"status":"ok","version":"${version}"}\`，MCP \`serverInfo.version\` 同步。`,
    '',
  ];
}

function planChangelog(lines: string[], version: string, date: string): ChangelogPlan {
  const exists = new RegExp(`^### ${escapeRe(version)}（`);
  if (lines.some((line) => exists.test(line))) {
    throw new ReleaseError(`CHANGELOG.md 已存在 ${version} 版本段，不重复插入`);
  }
  // 优先合并「### 未发布」段：把其中内容原样搬进新版本段，并移除未发布段。
  const unreleased = lines.findIndex((line) => /^### 未发布(?:\s|（|$)/.test(line));
  if (unreleased >= 0) {
    const next = lines.slice(unreleased + 1).findIndex((line) => line.startsWith('### '));
    const end = next < 0 ? lines.length : unreleased + 1 + next;
    const body = lines.slice(unreleased + 1, end);
    while (body.length && !body[0].trim()) body.shift();
    while (body.length && !body[body.length - 1].trim()) body.pop();
    return {
      file: 'CHANGELOG.md',
      line: unreleased + 1,
      index: unreleased,
      removeEnd: end,
      insert: changelogBlock(version, date, body.length ? body : null),
    };
  }
  const index = lines.findIndex((line) => line.startsWith('### '));
  if (index < 0) throw new ReleaseError('CHANGELOG.md 未找到任何 `### ` 版本段，无法定位插入点');
  return { file: 'CHANGELOG.md', line: index + 1, index, insert: changelogBlock(version, date) };
}

function readLines(root: string, file: string, cache: Map<string, string[]>): string[] {
  if (!cache.has(file)) {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) throw new ReleaseError(`缺少白名单文件：${file}`);
    cache.set(file, fs.readFileSync(full, 'utf8').split('\n'));
  }
  const lines = cache.get(file);
  if (!lines) throw new ReleaseError(`缺少白名单文件：${file}`);
  return lines;
}

/** 计算完整改动计划；任何位点失败都抛 ReleaseError，不触碰磁盘。 */
export function planRelease({
  root,
  version,
  date = localDate(),
  strict = false,
}: ReleaseOptions): ReleasePlan {
  const parsed = parseVersion(version);
  if (strict && parsed.prerelease.length) {
    throw new ReleaseError(`--strict 只接受 X.Y.Z，拒绝预发布版本：${version}`);
  }
  if (!DATE_RE.test(date)) throw new ReleaseError(`日期格式无效：${date}（必须是 YYYY-MM-DD）`);
  const cache = new Map<string, string[]>();
  const current: string = JSON.parse(readLines(root, 'package.json', cache).join('\n')).version;
  parseVersion(current);
  if (compareVersions(version, current) <= 0) {
    throw new ReleaseError(`目标版本 ${version} 必须大于当前版本 ${current}`);
  }
  const versions = { current, next: version };
  const sites = strict ? [...SITES, AGENT_SITE] : SITES;
  const edits = sites.map((site) => planSite(site, readLines(root, site.file, cache), versions));
  const changelog = planChangelog(readLines(root, 'CHANGELOG.md', cache), version, date);
  const files = new Map<string, string>();
  for (const file of [...new Set([...edits.map((e) => e.file), changelog.file])]) {
    const lines = [...readLines(root, file, cache)];
    for (const edit of edits.filter((e) => e.file === file)) lines[edit.index] = edit.after;
    if (file === changelog.file) {
      if (changelog.removeEnd != null) {
        lines.splice(changelog.index, changelog.removeEnd - changelog.index, ...changelog.insert);
      } else {
        lines.splice(changelog.index, 0, ...changelog.insert);
      }
    }
    files.set(file, lines.join('\n'));
  }
  return { root, current, version, date, edits, changelog, files };
}

/** 统一写盘：只在 planRelease 全部成功后调用。返回已写文件列表。 */
export function applyPlan(plan: ReleasePlan): string[] {
  for (const [file, content] of plan.files) fs.writeFileSync(path.join(plan.root, file), content);
  return [...plan.files.keys()];
}

export function formatPlan(plan: ReleasePlan): string {
  const out = [`版本：${plan.current} → ${plan.version}`];
  for (const e of plan.edits)
    out.push(`${e.file}:${e.line}  ${e.before.trim()} → ${e.after.trim()}`);
  const action =
    plan.changelog.removeEnd != null
      ? '合并「### 未发布」段并替换为以下版本段：'
      : '插入以下版本段（位于原第一个 ### 段之前）：';
  out.push(`${plan.changelog.file}:${plan.changelog.line}  ${action}`);
  out.push(...plan.changelog.insert.map((line) => `  | ${line}`));
  return out.join('\n');
}

export function parseArgs(argv: string[]): ParsedArgs {
  const opts: ArgOptions & Record<string, unknown> = { mode: 'dry-run', positional: [] };
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run' || arg === '--write') flags.add(arg);
    else if (arg === '--strict') opts.strict = true;
    else if (arg === '--date' || arg === '--root') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new ReleaseError(`${arg} 缺少参数值`);
      opts[arg.slice(2)] = argv[(i += 1)];
    } else if (arg.startsWith('--')) throw new ReleaseError(`未知参数：${arg}`);
    else opts.positional.push(arg);
  }
  if (flags.size > 1) throw new ReleaseError('--dry-run 与 --write 不能同时使用');
  if (flags.has('--write')) opts.mode = 'write';
  if (opts.positional.length !== 1) throw new ReleaseError('需要且只能提供一个目标版本');
  return { ...opts, version: opts.positional[0] };
}

export function main(argv: string[] = process.argv.slice(2)): number {
  if (argv.length === 0) {
    console.error(USAGE);
    return 1;
  }
  try {
    const args = parseArgs(argv);
    const plan = planRelease({
      root: path.resolve(args.root || process.cwd()),
      version: args.version,
      date: args.date || localDate(),
      strict: args.strict === true,
    });
    console.log(formatPlan(plan));
    if (args.mode !== 'write') {
      console.log('dry-run：未写入任何文件');
      return 0;
    }
    const written = applyPlan(plan);
    console.log(
      `已写入：${written.join('、')}；请运行 npm run contract:generate 同步 contracts/openapi.json，检查 diff 后手工 commit 并打 tag v${plan.version}`,
    );
    return 0;
  } catch (error) {
    if (!(error instanceof ReleaseError)) throw error;
    console.error(`[release] ${error.message}\n${USAGE}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
