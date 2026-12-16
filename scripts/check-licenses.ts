#!/usr/bin/env node
/*
 * 许可证覆盖检查（B8-AC-01/07）：按“生产依赖闭包 + web/src 运行时 import 闭包”
 * 核对 THIRD_PARTY_NOTICES.md 的机器可读清单，并确认每个实际使用的许可证文本
 * 都在 licenses/ 下。
 *
 * - 生产依赖：npm ls --omit=dev --all --json（与发布镜像一致）。
 * - 前端打包闭包：从 web/src 运行时 import/export/dynamic import 出发，沿
 *   dependencies/optionalDependencies 递归（跳过 *.test.*、*.spec.*、web/src/test/**）。
 * - 清单块：THIRD_PARTY_NOTICES.md 中 `<!-- BEGIN LICENSE INVENTORY` 与
 *   `<!-- END LICENSE INVENTORY -->` 之间的表格，行格式 | `name` | `version` | `license` |。
 * - 仅构建期 MPL-2.0 依赖必须在“构建期依赖”小节列出并写明不随 bundle 分发。
 * - 未知许可证 fail-closed；缺条目/缺文本非 0 退出。
 *
 * 用法：
 *   node scripts/check-licenses.ts           # 校验
 *   node scripts/check-licenses.ts --list    # 打印清单表格行（用于维护通知文件）
 *   node scripts/check-licenses.ts --write        # 按当前依赖闭包重写清单块
 *   node scripts/check-licenses.ts --write-docker # 按 Dockerfile 同步基础镜像版本引用
 *
 * 测试夹具可用 SUB_DECK_LICENSE_ROOT 指向另一个根（须含 package.json、package-lock.json、
 * THIRD_PARTY_NOTICES.md、licenses/、web/src）；node_modules 与 npm ls 始终使用脚本所在仓库。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK_ROOT = path.resolve(process.env.SUB_DECK_LICENSE_ROOT || ROOT);
const NOTICES = path.join(CHECK_ROOT, 'THIRD_PARTY_NOTICES.md');
const LOCK = path.join(CHECK_ROOT, 'package-lock.json');
const PKG = path.join(CHECK_ROOT, 'package.json');
const LICENSES_DIR = path.join(CHECK_ROOT, 'licenses');
const WEB_SRC = path.join(CHECK_ROOT, 'web', 'src');

const REQUIRED_PROD_DEPS = [
  'fastify',
  '@fastify/cookie',
  '@fastify/cors',
  '@fastify/csrf-protection',
  '@fastify/env',
  '@fastify/error',
  '@fastify/etag',
  '@fastify/helmet',
  '@fastify/multipart',
  '@fastify/rate-limit',
  '@fastify/request-context',
  '@fastify/static',
  'nodemailer',
  'pino',
  'undici',
];
const LICENSE_FILE_BY_ID = new Map([
  ['MIT', 'MIT.txt'],
  ['MIT-0', 'MIT-0.txt'],
  ['ISC', 'ISC.txt'],
  ['Apache-2.0', 'Apache-2.0.txt'],
  ['BSD-2-Clause', 'BSD-2-Clause.txt'],
  ['BSD-3-Clause', 'BSD-3-Clause.txt'],
  ['0BSD', '0BSD.txt'],
  ['BlueOak-1.0.0', 'BlueOak-1.0.0.txt'],
]);

interface LockEntry {
  version?: string;
  license?: string;
  dev?: boolean;
}

interface LockFile {
  packages?: Record<string, LockEntry>;
}

interface PackageJsonFile {
  version?: string;
  license?: string | { type?: string };
  licenses?: { type?: string }[];
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

interface InstalledDependency {
  name: string;
  version: string;
}

interface ComponentEntry extends InstalledDependency {
  license: string;
}

interface NpmDependency {
  version?: string;
  dependencies?: Record<string, NpmDependency>;
}

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8'));

function readLock(): Map<string, string> {
  const lock: LockFile = readJson(LOCK);
  const byNameVersion = new Map<string, string>();
  for (const [key, entry] of Object.entries(lock.packages || {})) {
    if (!key || !entry || !entry.version) continue;
    const marker = 'node_modules/';
    const at = key.lastIndexOf(marker);
    if (at < 0) continue;
    const name = key.slice(at + marker.length);
    if (entry.license) byNameVersion.set(`${name}@${entry.version}`, entry.license);
  }
  return byNameVersion;
}

function readInstalledLicense(name: string, version: string): string {
  const file = path.join(ROOT, 'node_modules', name, 'package.json');
  if (!fs.existsSync(file)) return '';
  const pkg: PackageJsonFile = readJson(file);
  if (pkg.version !== version) return '';
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license && typeof pkg.license.type === 'string') return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((item) => item.type).join(' OR ');
  return '';
}

function productionClosure(): InstalledDependency[] {
  const result = execFileSync('npm', ['ls', '--omit=dev', '--all', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 64 * 1024 * 1024,
  });
  const tree: NpmDependency = JSON.parse(result);
  const seen = new Map<string, InstalledDependency>();
  const walk = (node: NpmDependency): void => {
    for (const [name, dep] of Object.entries(node.dependencies || {})) {
      if (!dep || !dep.version) continue;
      seen.set(`${name}@${dep.version}`, { name, version: dep.version });
      walk(dep);
    }
  };
  walk(tree);
  return [...seen.values()];
}

function webSourceFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'test' || entry.name === '__tests__') continue;
      webSourceFiles(full, out);
      continue;
    }
    if (!/\.(?:[cm]?[jt]sx?)$/.test(entry.name)) continue;
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name) || entry.name.endsWith('.d.ts')) continue;
    out.push(full);
  }
  return out;
}

function bareSpecifiers(source: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (!specifier || specifier.startsWith('.') || specifier.startsWith('/')) continue;
      if (specifier.startsWith('@/') || specifier.startsWith('node:')) continue;
      if (specifier.startsWith('virtual:') || specifier.includes('!')) continue;
      const parts = specifier.split('/');
      found.add(specifier.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]);
    }
  }
  return [...found];
}

function packageJson(name: string): PackageJsonFile | null {
  const file = path.join(ROOT, 'node_modules', name, 'package.json');
  if (!fs.existsSync(file)) return null;
  return readJson(file);
}

export function webClosure(webSrc: string = WEB_SRC): InstalledDependency[] {
  const roots = new Set<string>();
  for (const file of webSourceFiles(webSrc)) {
    for (const name of bareSpecifiers(fs.readFileSync(file, 'utf8'))) roots.add(name);
  }
  const seen = new Map<string, InstalledDependency>();
  const walk = (name: string): void => {
    if (seen.has(name)) return;
    const pkg = packageJson(name);
    if (!pkg) throw new Error(`无法解析 web/src import：${name}（未安装或缺少 package.json）`);
    seen.set(name, { name, version: String(pkg.version) });
    for (const dep of Object.keys(pkg.dependencies || {})) walk(dep);
    for (const dep of Object.keys(pkg.optionalDependencies || {})) walk(dep);
  };
  for (const name of roots) walk(name);
  return [...seen.values()];
}

export function componentInventory(): ComponentEntry[] {
  const lock = readLock();
  const components = new Map<string, ComponentEntry>();
  for (const item of [...productionClosure(), ...webClosure()]) {
    const key = `${item.name}@${item.version}`;
    if (components.has(key)) continue;
    const license = lock.get(key) || readInstalledLicense(item.name, item.version);
    if (!license) throw new Error(`无法确定许可证：${item.name}@${item.version}`);
    components.set(key, { ...item, license });
  }
  return [...components.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

function buildOnlyMpl(): string[] {
  const lock: LockFile = readJson(LOCK);
  const names = new Set<string>();
  for (const [key, entry] of Object.entries(lock.packages || {})) {
    if (!key || !entry || !entry.dev || !entry.license) continue;
    if (!/^MPL-2\.0$/i.test(entry.license)) continue;
    const at = key.lastIndexOf('node_modules/');
    if (at < 0) continue;
    names.add(key.slice(at + 'node_modules/'.length));
  }
  return [...names].sort();
}

function parseInventory(text: string): Map<string, string> {
  const start = text.indexOf('<!-- BEGIN LICENSE INVENTORY');
  const end = text.indexOf('<!-- END LICENSE INVENTORY -->');
  if (start < 0 || end < 0 || end < start) {
    throw new Error('THIRD_PARTY_NOTICES.md 缺少 LICENSE INVENTORY 标记块');
  }
  const block = text.slice(start, end);
  const rows = new Map<string, string>();
  for (const line of block.split('\n')) {
    const match = /^\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|\s*$/.exec(line.trim());
    if (match) rows.set(`${match[1]}@${match[2]}`, match[3]);
  }
  return rows;
}

function requiredLicenseFiles(license: string): string[] {
  const ids = String(license)
    .split(/\s+(?:AND|OR)\s+/i)
    .map((item) => item.trim())
    .filter(Boolean);
  const files: string[] = [];
  for (const id of ids) {
    const file = LICENSE_FILE_BY_ID.get(id);
    if (!file) throw new Error(`未登记许可证文本映射：${id}`);
    files.push(file);
  }
  return [...new Set(files)];
}

function check(): number {
  const errors: string[] = [];
  const components = componentInventory();
  const text = fs.readFileSync(NOTICES, 'utf8');
  const rows = parseInventory(text);

  for (const item of components) {
    const key = `${item.name}@${item.version}`;
    const listed = rows.get(key);
    if (!listed) errors.push(`通知缺少组件：${key}（${item.license}）`);
    else if (listed !== item.license)
      errors.push(`许可证不一致：${key} 通知=${listed} 实际=${item.license}`);
    for (const file of requiredLicenseFiles(item.license)) {
      const target = path.join(LICENSES_DIR, file);
      if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8').trim().length === 0)
        errors.push(`缺少许可证文本：licenses/${file}（${key}）`);
    }
  }

  for (const key of rows.keys()) {
    if (!components.some((item) => `${item.name}@${item.version}` === key))
      errors.push(`通知含未在闭包中的组件：${key}`);
  }

  const buildOnly = buildOnlyMpl();
  for (const name of buildOnly) {
    if (!text.includes(name)) errors.push(`构建期 MPL-2.0 依赖未登记：${name}`);
  }
  if (buildOnly.length && !/不随\s*bundle\s*分发/.test(text))
    errors.push('构建期依赖小节缺少“不随 bundle 分发”说明');

  const pkg: PackageJsonFile = readJson(PKG);
  const prodDeps = Object.keys(pkg.dependencies || {}).sort();
  if (JSON.stringify(prodDeps) !== JSON.stringify([...REQUIRED_PROD_DEPS].sort()))
    errors.push(`运行时依赖必须仅 ${REQUIRED_PROD_DEPS.join(' + ')}，实际 ${prodDeps.join(', ')}`);

  if (errors.length) {
    for (const message of errors) console.error(`E LICENSE ${message}`);
    console.error(`\nlicenses:check — ${components.length} components, ${errors.length} errors`);
    return 1;
  }
  console.log(`licenses:check — ${components.length} components, ${rows.size} notices, 0 errors`);
  return 0;
}

function writeInventory(): number {
  const components = componentInventory();
  const text = fs.readFileSync(NOTICES, 'utf8');
  const begin = text.indexOf('<!-- BEGIN LICENSE INVENTORY');
  const beginLineEnd = text.indexOf('\n', begin);
  const end = text.indexOf('<!-- END LICENSE INVENTORY -->');
  if (begin < 0 || beginLineEnd < 0 || end < begin)
    throw new Error('THIRD_PARTY_NOTICES.md 缺少 LICENSE INVENTORY 标记块');
  const rows = components.map(
    (item) => `| \`${item.name}\` | \`${item.version}\` | \`${item.license}\` |`,
  );
  const block = ['| Package | Version | License |', '| --- | --- | --- |', ...rows, ''].join('\n');
  const updated = `${text.slice(0, beginLineEnd + 1)}${block}${text.slice(end)}`;
  fs.writeFileSync(NOTICES, updated);
  console.log(`licenses:write — ${components.length} components`);
  return 0;
}

function writeNodeVersionFile(nodeVersion: string): void {
  const nodeVersionFile = path.join(CHECK_ROOT, '.node-version');
  const nodeVersionText = `${nodeVersion}\n`;
  if (
    !fs.existsSync(nodeVersionFile) ||
    fs.readFileSync(nodeVersionFile, 'utf8') !== nodeVersionText
  )
    fs.writeFileSync(nodeVersionFile, nodeVersionText);
}

function syncDockerPins(): number {
  const dockerfile = fs.readFileSync(path.join(CHECK_ROOT, 'Dockerfile'), 'utf8');
  const nodePins = [
    ...dockerfile.matchAll(
      /^FROM (?:--platform=\$BUILDPLATFORM )?node:([^@\s]+)@sha256:([0-9a-f]{64})(?: AS [a-z]+)?$/gm,
    ),
  ].map((match) => ({ tag: match[1], digest: match[2] }));
  const node = nodePins[0];
  if (!node || nodePins.some((pin) => pin.tag !== node.tag || pin.digest !== node.digest))
    throw new Error('Dockerfile 必须使用唯一固定的 node:<tag>@sha256:<digest>');
  const nodeVersion = /^(\d+\.\d+\.\d+)-alpine$/.exec(node.tag)?.[1];
  if (!nodeVersion)
    throw new Error('Dockerfile node 基础镜像 tag 必须为 <semver>-alpine，供 .node-version 同步');
  const vmMatch =
    /^FROM victoriametrics\/victoria-metrics:(v\d+\.\d+\.\d+)@sha256:([0-9a-f]{64}) AS vm$/m.exec(
      dockerfile,
    );
  if (!vmMatch) throw new Error('Dockerfile 缺少固定版本的 VM 阶段');
  const vm = { tag: vmMatch[1], digest: vmMatch[2] };
  const updateFile = (file: string, replacements: [RegExp, string][]): void => {
    const before = fs.readFileSync(file, 'utf8');
    let after = before;
    for (const [pattern, replacement] of replacements) {
      if (!pattern.test(after)) throw new Error(`${file} 缺少可同步的版本行：${pattern}`);
      after = after.replace(pattern, replacement);
    }
    if (after !== before) fs.writeFileSync(file, after);
  };
  updateFile(path.join(CHECK_ROOT, 'docker-vm-start.sh'), [
    [/^VM_VERSION=.*$/m, `VM_VERSION=${vm.tag}`],
  ]);
  updateFile(NOTICES, [
    [
      /^- 使用版本：`[^`]+`(?=\n- 来源：官方多架构镜像 `victoriametrics\/victoria-metrics:)/m,
      `- 使用版本：\`${vm.tag}\``,
    ],
    [
      /^- 来源：官方多架构镜像 `victoriametrics\/victoria-metrics:[^`]+`（索引 digest `sha256:[0-9a-f]{64}`）$/m,
      `- 来源：官方多架构镜像 \`victoriametrics/victoria-metrics:${vm.tag}\`（索引 digest \`sha256:${vm.digest}\`）`,
    ],
    [
      /^- 使用方式：Docker 镜像基于官方 `node:[^`]+` 构建（索引 digest `sha256:[0-9a-f]{64}`），未修改 Node\.js 运行时。$/m,
      `- 使用方式：Docker 镜像基于官方 \`node:${node.tag}\` 构建（索引 digest \`sha256:${node.digest}\`），未修改 Node.js 运行时。`,
    ],
  ]);
  updateFile(path.join(CHECK_ROOT, 'docs', 'architecture.md'), [
    [/VictoriaMetrics（固定 `[^`]+`/, `VictoriaMetrics（固定 \`${vm.tag}\``],
  ]);
  updateFile(path.join(CHECK_ROOT, 'docs', 'usage.md'), [
    [
      /Docker 镜像内置固定版本 VictoriaMetrics（`[^`]+`/,
      `Docker 镜像内置固定版本 VictoriaMetrics（\`${vm.tag}\``,
    ],
  ]);
  writeNodeVersionFile(nodeVersion);
  console.log(`docker-pins:write — node:${node.tag} / victoriametrics:${vm.tag}`);
  return 0;
}

function main(argv: string[] = process.argv.slice(2)): number {
  if (argv.includes('--list')) {
    const components = componentInventory();
    for (const item of components)
      console.log(`| \`${item.name}\` | \`${item.version}\` | \`${item.license}\` |`);
    console.error(`--list: ${components.length} components`);
    return 0;
  }
  try {
    if (argv.includes('--write-docker')) return syncDockerPins();
    if (argv.includes('--write')) return writeInventory();
    return check();
  } catch (error) {
    const message =
      typeof error === 'object' && error !== null && 'message' in error
        ? String(error.message)
        : 'undefined';
    console.error(`[licenses:check] ${message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
