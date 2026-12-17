#!/usr/bin/env node
// 发布/tag 前置检查（只读/dry-run）：默认不写文件、不 commit/tag/push、不访问网络。
// 用法：
//   node scripts/release-precheck.ts [--strict] [--check-tag] [--remote <url>] [--root <dir>]
//     [--next-version <X.Y.Z>]
// - 版本以 package.json 为唯一来源，检查发布位点、支持线、OpenAPI 版本、镜像版本文案与 CHANGELOG；
// - --check-tag：目标 tag v<version> 本地/远端任一存在即拒绝；--remote 只接受 https:// 或临时本地仓库；
// - --strict：额外检查 AGENT_VERSION；--next-version：只读预检下一个版本，CHANGELOG 已有该版本段即拒绝。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AGENT_SITE, SITES, compareVersions, parseVersion, planSite } from './release.ts';
import {
  checkPathComponents,
  gitTagExists,
  remoteTagExists,
  sanitizeLogText,
  tagNameForVersion,
  validateRemoteUrl,
} from './lib/git-safe.ts';

export interface PrecheckOptions {
  root: string;
  strict?: boolean;
  checkTag?: boolean;
  remote?: string;
  nextVersion?: string;
  localTagQuery?: (tag: string) => { exists: boolean; error?: string };
  remoteTagQuery?: (tag: string) => { exists: boolean; error?: string };
}

export interface PrecheckResult {
  ok: boolean;
  version: string;
  supportedLine: string;
  findings: string[];
}

interface FileRead {
  ok: boolean;
  text: string;
  reason?: string;
}

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DOCKER_IMAGE = 'z499738316/subdeck';

function readRegular(root: string, rel: string): FileRead {
  const check = checkPathComponents(root, rel);
  if (!check.ok) {
    const reason =
      check.issue === 'missing'
        ? '文件缺失'
        : check.issue === 'parent-symlink'
          ? '父目录包含符号链接'
          : check.issue === 'symlink'
            ? '不是普通文件（符号链接）'
            : check.issue === 'not-regular-file'
              ? '不是普通文件'
              : check.issue === 'not-directory'
                ? '路径包含非目录组件'
                : '路径越界';
    return { ok: false, text: '', reason };
  }
  let fd: number | null = null;
  try {
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    fd = fs.openSync(path.join(root, rel), flags);
    if (!fs.fstatSync(fd).isFile()) return { ok: false, text: '', reason: '不是普通文件' };
    return { ok: true, text: fs.readFileSync(fd, 'utf8') };
  } catch {
    return { ok: false, text: '', reason: '文件无法读取' };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function actualVersionMap(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const pkg = readRegular(root, 'package.json');
  if (pkg.ok) {
    try {
      out['package.json version'] = String(JSON.parse(pkg.text).version ?? '未找到');
    } catch {
      out['package.json version'] = 'JSON 无法解析';
    }
  }
  const lock = readRegular(root, 'package-lock.json');
  if (lock.ok) {
    try {
      const data = JSON.parse(lock.text) as {
        version?: unknown;
        packages?: Record<string, { version?: unknown }>;
      };
      out['package-lock.json 根 version'] = String(data.version ?? '未找到');
      out['package-lock.json packages[""].version'] = String(
        data.packages?.['']?.version ?? '未找到',
      );
    } catch {
      out['package-lock.json 根 version'] = 'JSON 无法解析';
      out['package-lock.json packages[""].version'] = 'JSON 无法解析';
    }
  }
  const readme = readRegular(root, 'README.md');
  if (readme.ok)
    out['README.md 当前版本'] =
      /当前版本[：:]\s*\*\*([^*]+)\*\*/.exec(readme.text)?.[1] ?? '未找到';
  const enReadme = readRegular(root, 'README.en.md');
  if (enReadme.ok)
    out['README.en.md current version'] =
      /Current version:\s*\*\*([^*]+)\*\*/.exec(enReadme.text)?.[1] ?? '未找到';
  const mcp = readRegular(root, 'src/modules/mcp-server/core/constants.ts');
  if (mcp.ok)
    out['src/modules/mcp-server/core/constants.ts 兜底版本'] =
      /packageInfo\.version \|\| '([^']+)'/.exec(mcp.text)?.[1] ?? '未找到';
  const agent = readRegular(root, AGENT_SITE.file);
  if (agent.ok) out[AGENT_SITE.id] = /AGENT_VERSION = '([^']+)'/.exec(agent.text)?.[1] ?? '未找到';
  return out;
}

function checkVersionSites(root: string, current: string, strict: boolean): string[] {
  const findings: string[] = [];
  const actual = actualVersionMap(root);
  for (const site of SITES) {
    const read = readRegular(root, site.file);
    if (!read.ok) {
      findings.push(`${site.id}（${site.file}）：${read.reason}；期望 ${current}`);
      continue;
    }
    try {
      planSite(site, read.text.split('\n'), { current, next: current });
    } catch (error) {
      const actualValue = actual[site.id] ?? '未找到';
      findings.push(
        `${site.id}（${site.file}）：期望 ${current}，实际 ${actualValue}（${error instanceof Error ? error.message : String(error)}）`,
      );
    }
  }
  if (strict) {
    const agentActual = actual[AGENT_SITE.id] ?? '未找到';
    if (agentActual !== current) {
      findings.push(`${AGENT_SITE.id}（${AGENT_SITE.file}）：期望 ${current}，实际 ${agentActual}`);
    }
  }
  return findings;
}

function supportLine(version: string): string {
  const parsed = parseVersion(version);
  return `${parsed.parts[0]}.${parsed.parts[1]}.x`;
}

function checkSecurityDoc(root: string, line: string): string[] {
  const findings: string[] = [];
  const read = readRegular(root, 'SECURITY.md');
  if (!read.ok) return [`SECURITY.md：${read.reason}；期望支持线 ${line}`];
  const rows = read.text
    .split('\n')
    .map((text) => /^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*$/.exec(text))
    .filter((match): match is RegExpExecArray => Boolean(match));
  const active = rows.filter((match) => /^\d+\.\d+\.x$/.test(match[1]) && match[2] === '是');
  if (active.length !== 1 || active[0][1] !== line) {
    const actual = active.map((match) => match[1]).join(', ') || '未找到';
    findings.push(`SECURITY.md 支持版本表：期望 ${line} 为唯一受支持线，实际 ${actual}`);
  }
  if (!read.text.includes(`升级到 ${line}`)) {
    findings.push(`SECURITY.md 升级提示：期望包含 升级到 ${line}，实际未找到`);
  }
  return findings;
}

function checkPolicyAndEnglish(root: string, line: string, majorMinor: string): string[] {
  const findings: string[] = [];
  const policy = readRegular(root, 'docs/release-policy.md');
  if (!policy.ok) {
    findings.push(`docs/release-policy.md：${policy.reason}；期望支持线 ${line}`);
  } else {
    const actual = /当前支持线[^`\n]*`(\d+\.\d+\.x)`/.exec(policy.text)?.[1] ?? '未找到';
    if (actual !== line) {
      findings.push(`docs/release-policy.md 支持线：期望 ${line}，实际 ${actual}`);
    }
  }
  const en = readRegular(root, 'docs/en/security.md');
  if (!en.ok) {
    findings.push(`docs/en/security.md：${en.reason}；期望 current ${majorMinor}.x line`);
  } else {
    const actual = /current (\d+\.\d+\.x) line/.exec(en.text)?.[1] ?? '未找到';
    if (actual !== line) {
      findings.push(`docs/en/security.md 支持线：期望 current ${line} line，实际 ${actual}`);
    }
  }
  return findings;
}

function checkImageVersionTexts(root: string, version: string): string[] {
  const findings: string[] = [];
  const readme = readRegular(root, 'README.md');
  const zhPattern = new RegExp(
    `Docker Hub \`${escapeRe(DOCKER_IMAGE)}\`（\`([^\`]+)\` / \`latest\`）`,
  );
  const zhActual = readme.ok ? (zhPattern.exec(readme.text)?.[1] ?? '未找到') : readme.reason;
  if (zhActual !== version) {
    findings.push(`README.md Docker Hub 镜像版本：期望 ${version}，实际 ${zhActual}`);
  }
  const en = readRegular(root, 'docs/en/deployment.md');
  const enPattern = new RegExp(
    `Docker Hub \`${escapeRe(DOCKER_IMAGE)}\` \\(\`([^\`]+)\` / \`latest\`\\)`,
  );
  const enActual = en.ok ? (enPattern.exec(en.text)?.[1] ?? '未找到') : en.reason;
  if (enActual !== version) {
    findings.push(`docs/en/deployment.md 镜像版本：期望 ${version}，实际 ${enActual}`);
  }
  return findings;
}

function checkOpenApiVersion(root: string, version: string): string[] {
  const read = readRegular(root, 'contracts/openapi.json');
  if (!read.ok) return [`contracts/openapi.json：${read.reason}；期望 info.version ${version}`];
  try {
    const actual = String(JSON.parse(read.text).info?.version ?? '未找到');
    return actual === version
      ? []
      : [`contracts/openapi.json info.version：期望 ${version}，实际 ${actual}`];
  } catch {
    return ['contracts/openapi.json：JSON 无法解析'];
  }
}

function checkChangelog(root: string, version: string, nextVersion?: string): string[] {
  const read = readRegular(root, 'CHANGELOG.md');
  if (!read.ok) return [`CHANGELOG.md：${read.reason}`];
  if (nextVersion !== undefined) {
    let parsedNext: ReturnType<typeof parseVersion>;
    try {
      parsedNext = parseVersion(nextVersion);
    } catch (error) {
      return [`--next-version 非法：${error instanceof Error ? error.message : String(error)}`];
    }
    if (parsedNext.parts.length < 3 || compareVersions(nextVersion, version) <= 0) {
      return [`--next-version ${nextVersion} 必须大于当前版本 ${version}`];
    }
    const exists = new RegExp(`^### ${escapeRe(nextVersion)}（`, 'm');
    return exists.test(read.text)
      ? [`CHANGELOG.md 已存在 ${nextVersion} 版本段，拒绝重复发布（同 scripts/release.ts 语义）`]
      : [];
  }
  const pattern = new RegExp(`^### ${escapeRe(version)}（`, 'gm');
  const count = (read.text.match(pattern) || []).length;
  if (count === 1) return [];
  return [
    `CHANGELOG.md ${version} 版本段：期望恰好 1 段，实际 ${count === 0 ? '缺失' : `${count} 段`}`,
  ];
}

function checkTag(options: PrecheckOptions, version: string): string[] {
  if (!options.checkTag) return [];
  const findings: string[] = [];
  let tag: string;
  try {
    tag = tagNameForVersion(version);
  } catch (error) {
    return [error instanceof Error ? error.message : 'tag 名称无法构造'];
  }
  const local = options.localTagQuery
    ? options.localTagQuery(tag)
    : gitTagExists(options.root, tag);
  if (local.error) findings.push(`tag 前置检查：${local.error}`);
  else if (local.exists) findings.push(`目标 tag ${tag} 已存在于本地，拒绝发布`);
  if (options.remote) {
    let validated: string;
    try {
      validated = validateRemoteUrl(options.remote);
    } catch (error) {
      findings.push(`--remote 非法：${error instanceof Error ? error.message : String(error)}`);
      return findings;
    }
    const remote = options.remoteTagQuery
      ? options.remoteTagQuery(tag)
      : remoteTagExists(validated, tag, options.root);
    if (remote.error) findings.push(`tag 远端检查：${remote.error}`);
    else if (remote.exists) findings.push(`目标 tag ${tag} 已存在于远端，拒绝发布`);
  }
  return findings;
}

function validateRoot(root: string): string {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(root);
  } catch {
    throw new Error(`--root 不存在：${root}`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('--root 必须是普通目录');
  return root;
}

export function runReleasePrecheck(options: PrecheckOptions): PrecheckResult {
  try {
    validateRoot(options.root);
    if (options.remote !== undefined && !options.checkTag) {
      return {
        ok: false,
        version: '',
        supportedLine: '',
        findings: ['--remote 必须与 --check-tag 一起使用，不能单独提供'],
      };
    }
    const pkg = readRegular(options.root, 'package.json');
    if (!pkg.ok) throw new Error(`package.json：${pkg.reason}`);
    const version = String(JSON.parse(pkg.text).version ?? '');
    parseVersion(version);
    const line = supportLine(version);
    const majorMinor = line.slice(0, -2);
    const findings = [
      ...checkVersionSites(options.root, version, options.strict === true),
      ...checkSecurityDoc(options.root, line),
      ...checkPolicyAndEnglish(options.root, line, majorMinor),
      ...checkImageVersionTexts(options.root, version),
      ...checkOpenApiVersion(options.root, version),
      ...checkChangelog(options.root, version, options.nextVersion),
      ...checkTag(options, version),
    ];
    return { ok: findings.length === 0, version, supportedLine: line, findings };
  } catch (error) {
    return {
      ok: false,
      version: '',
      supportedLine: '',
      findings: [`前置检查失败：${error instanceof Error ? error.message : String(error)}`],
    };
  }
}

interface CliOptions extends PrecheckOptions {
  help?: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  const options: CliOptions = { root: process.cwd() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--strict') options.strict = true;
    else if (arg === '--check-tag') options.checkTag = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--root' || arg === '--remote' || arg === '--next-version') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} 缺少参数值`);
      if (arg === '--root') options.root = path.resolve(value);
      else if (arg === '--remote') options.remote = value;
      else options.nextVersion = value;
      i += 1;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  if (options.remote !== undefined && !options.checkTag) {
    throw new Error('--remote 必须与 --check-tag 一起使用');
  }
  return options;
}

export function main(argv: string[] = process.argv.slice(2)): number {
  let options: CliOptions;
  try {
    options = parseCliArgs(argv);
  } catch (error) {
    console.error(
      `[release-precheck] ${sanitizeLogText(error instanceof Error ? error.message : String(error))}`,
    );
    return 2;
  }
  if (options.help) {
    console.log(
      '用法：node scripts/release-precheck.ts [--strict] [--check-tag [--remote <url>]] [--root <dir>] [--next-version <X.Y.Z>]',
    );
    return 0;
  }
  const result = runReleasePrecheck(options);
  for (const finding of result.findings) console.error(`FAIL ${sanitizeLogText(finding, 500)}`);
  if (!result.ok) {
    console.error(`release-precheck: FAILED（${result.findings.length} 项）`);
    return 1;
  }
  console.log(
    `release-precheck: PASSED（版本 ${result.version}，支持线 ${result.supportedLine}，只读检查未写文件${options.checkTag ? '，tag 前置检查通过' : ''}）`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
