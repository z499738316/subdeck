/* L2 插件包输入/准备/暂存与 lockfile 校验（ssri integrity + npm-package-arg 名称/版本 spec）。 */
import { parse as parseIntegrity } from 'ssri';
import { resolve as resolvePackageArg } from 'npm-package-arg';
import { pluginError } from './errors.js';
import type { ParsedGitSource, ResolvedRef } from './git-source.js';
import type { PluginManifest } from './types.js';
import { DEFAULT_NPM_REGISTRY } from './types.js';

export interface GitPackageInput {
  kind: 'git';
  repoUrl: string;
  path?: string;
  ref?: string;
  expectedCommit?: string;
}

export interface UploadPackageInput {
  kind: 'upload';
  bytes: Buffer;
  fileName: string;
  expectedSha256?: string;
}

export type PackageInput = GitPackageInput | UploadPackageInput;

export interface PreparedPackage {
  manifest: PluginManifest;
  packageRoot: string;
  extractDir: string;
  cleanup: () => void;
  source: {
    sourceKind: 'git' | 'upload';
    repoUrl: string;
    path: string;
    ref: string;
    refKind: string | null;
    commit: string | null;
    archiveSha256: string | null;
    lockfileSha256: string | null;
  };
  needsInstall: boolean;
  gitSource?: ParsedGitSource;
  gitRef?: ResolvedRef;
}

export interface StagedVersion {
  versionDir: string;
  lockfileSha256: string | null;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const MAX_LOCK_DEPTH = 32;
const MAX_LOCK_NODES = 10_000;
const PACKAGE_NAME_PATTERN = /^[a-z0-9@][a-z0-9@._/-]{0,199}$/i;
const ALLOWED_SPEC_TYPES = new Set(['version', 'range', 'tag']);
const ALLOWED_INTEGRITY_ALGORITHMS = new Set(['sha1', 'sha256', 'sha384', 'sha512']);
const INTEGRITY_TOKEN_PATTERN = /^([A-Za-z0-9][A-Za-z0-9+._-]*)-([A-Za-z0-9+/=]+)$/;

export function normalizeRegistry(raw: string | undefined): URL {
  const value = String(raw || DEFAULT_NPM_REGISTRY).trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw pluginError('dependency_install_failed', { message: '受控 registry 配置无效' });
  }
  if (url.username || url.password || url.search || url.hash) {
    throw pluginError('dependency_install_failed', { message: '受控 registry 配置无效' });
  }
  const host = url.hostname.toLowerCase();
  const loopback = LOOPBACK_HOSTS.has(host);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw pluginError('dependency_install_failed', { message: '受控 registry 必须使用 HTTPS' });
  }
  if (!url.pathname.endsWith('/')) url.pathname = `${url.pathname}/`;
  return url;
}

/** 用 npm-package-arg 校验包名与版本 spec：仅允许 version/range/tag。 */
function assertAllowedPackageArg(
  name: string,
  spec: string,
  options: {
    nameMessage: string;
    specMessage: string;
    specCategory: 'invalid_package' | 'dependency_install_failed';
  },
): void {
  let parsed;
  try {
    parsed = resolvePackageArg(name, spec);
  } catch {
    throw pluginError(options.specCategory, { message: options.specMessage });
  }
  if (!parsed || parsed.name !== name || !ALLOWED_SPEC_TYPES.has(parsed.type)) {
    throw pluginError(options.specCategory, { message: options.specMessage });
  }
}

function validateDependencyName(
  name: unknown,
  category: 'invalid_package' | 'dependency_install_failed',
): string {
  if (typeof name !== 'string' || !PACKAGE_NAME_PATTERN.test(name)) {
    throw pluginError(category, {
      message: category === 'invalid_package' ? '依赖名称格式无效' : 'lockfile 依赖名称无效',
    });
  }
  try {
    assertAllowedPackageArg(name, '1.0.0', {
      nameMessage: '依赖名称格式无效',
      specMessage: category === 'invalid_package' ? '依赖名称格式无效' : 'lockfile 依赖名称无效',
      specCategory: category,
    });
  } catch {
    throw pluginError(category, {
      message: category === 'invalid_package' ? '依赖名称格式无效' : 'lockfile 依赖名称无效',
    });
  }
  return name;
}

export function prodDependencySpecs(pkg: Record<string, unknown>): Array<[string, unknown]> {
  const result: Array<[string, unknown]> = [];
  for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    const value = pkg[section];
    if (value === undefined) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw pluginError('invalid_package', { message: 'package.json 依赖字段格式无效' });
    }
    for (const [name, spec] of Object.entries(value as Record<string, unknown>)) {
      validateDependencyName(name, 'invalid_package');
      if (typeof spec !== 'string' || spec.length === 0 || spec.length > 200) {
        throw pluginError('dependency_install_failed', { message: '依赖来源不受支持' });
      }
      assertAllowedPackageArg(name, spec, {
        nameMessage: '依赖名称格式无效',
        specMessage: '依赖来源不受支持',
        specCategory: 'dependency_install_failed',
      });
      result.push([name, spec]);
    }
  }
  return result;
}

function validateResolvedUrl(resolved: unknown, registry: URL, label: string): void {
  if (typeof resolved !== 'string' || resolved.length === 0) {
    throw pluginError('dependency_install_failed', { message: `${label} 缺少 resolved` });
  }
  let url: URL;
  try {
    url = new URL(resolved);
  } catch {
    throw pluginError('dependency_install_failed', { message: 'lockfile 解析地址无效' });
  }
  if (url.username || url.password || url.search || url.hash) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 地址包含不允许的内容' });
  }
  if (url.protocol !== registry.protocol || url.origin !== registry.origin) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 依赖不在受控 registry' });
  }
  if (!url.pathname.startsWith(registry.pathname)) {
    throw pluginError('dependency_install_failed', {
      message: 'lockfile 依赖不在受控 registry 路径内',
    });
  }
}

function validateLockVersion(value: unknown): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 依赖版本无效' });
  }
  if (/[\s\\/]/.test(value) || value.startsWith('.') || value.includes('..')) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 依赖版本无效' });
  }
  assertAllowedPackageArg('lockfile-dependency', value, {
    nameMessage: 'lockfile 依赖版本无效',
    specMessage: 'lockfile 依赖版本无效',
    specCategory: 'dependency_install_failed',
  });
}

function validateLockDependencyName(name: string): void {
  validateDependencyName(name, 'dependency_install_failed');
}

function validateLockSpecMap(value: unknown, label: string): void {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw pluginError('dependency_install_failed', { message: `${label} 格式无效` });
  }
  for (const [name, spec] of Object.entries(value as Record<string, unknown>)) {
    validateLockDependencyName(name);
    if (typeof spec !== 'string' || spec.length === 0 || spec.length > 200) {
      throw pluginError('dependency_install_failed', { message: 'lockfile 依赖来源不受支持' });
    }
    assertAllowedPackageArg(name, spec, {
      nameMessage: 'lockfile 依赖名称无效',
      specMessage: 'lockfile 依赖来源不受支持',
      specCategory: 'dependency_install_failed',
    });
  }
}

function validateIntegrity(value: unknown): void {
  if (typeof value !== 'string' || value.length < 10 || value.length > 2000) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 依赖缺少 integrity' });
  }
  const tokens = value.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 依赖缺少 integrity' });
  }
  for (const token of tokens) {
    const match = INTEGRITY_TOKEN_PATTERN.exec(token);
    if (!match || !ALLOWED_INTEGRITY_ALGORITHMS.has(match[1].toLowerCase())) {
      throw pluginError('dependency_install_failed', { message: 'lockfile 依赖 integrity 无效' });
    }
    try {
      const parsed = parseIntegrity(token, { single: true, strict: false });
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        typeof parsed.algorithm !== 'string' ||
        typeof parsed.digest !== 'string' ||
        parsed.digest.length === 0
      ) {
        throw new Error('invalid integrity');
      }
    } catch {
      throw pluginError('dependency_install_failed', { message: 'lockfile 依赖 integrity 无效' });
    }
  }
}

const PACKAGE_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;

/** npm v2/v3 packages 键只能是 `node_modules/<name>(/node_modules/<name>)*`，拒绝穿越/绝对/非包路径。 */
function validateLockPackageKey(key: string): void {
  if (key.length === 0 || key.length > 300) {
    throw pluginError('dependency_install_failed', { message: 'lockfile packages 键无效' });
  }
  // eslint-disable-next-line no-control-regex -- 拒绝控制字符
  if (key.includes('\\') || /[\u0000-\u001f\u007f]/.test(key)) {
    throw pluginError('dependency_install_failed', { message: 'lockfile packages 键无效' });
  }
  if (key.startsWith('/') || key.endsWith('/') || key.includes('//')) {
    throw pluginError('dependency_install_failed', { message: 'lockfile packages 键无效' });
  }
  const segments = key.split('/');
  let index = 0;
  let packages = 0;
  while (index < segments.length) {
    if (segments[index] !== 'node_modules') {
      throw pluginError('dependency_install_failed', { message: 'lockfile packages 键无效' });
    }
    index += 1;
    if (index >= segments.length) {
      throw pluginError('dependency_install_failed', { message: 'lockfile packages 键无效' });
    }
    const first = segments[index];
    if (!first || first === '.' || first === '..') {
      throw pluginError('dependency_install_failed', { message: 'lockfile packages 键无效' });
    }
    index += 1;
    if (first.startsWith('@')) {
      if (!PACKAGE_SEGMENT_PATTERN.test(first.slice(1))) {
        throw pluginError('dependency_install_failed', { message: 'lockfile packages 键无效' });
      }
      if (index >= segments.length) {
        throw pluginError('dependency_install_failed', { message: 'lockfile packages 键无效' });
      }
      const scoped = segments[index];
      if (!scoped || !PACKAGE_SEGMENT_PATTERN.test(scoped)) {
        throw pluginError('dependency_install_failed', { message: 'lockfile packages 键无效' });
      }
      index += 1;
    } else if (!PACKAGE_SEGMENT_PATTERN.test(first)) {
      throw pluginError('dependency_install_failed', { message: 'lockfile packages 键无效' });
    }
    packages += 1;
    if (packages > MAX_LOCK_NODES) {
      throw pluginError('dependency_install_failed', { message: 'lockfile 依赖节点过多' });
    }
  }
}

function validateLockNode(
  raw: unknown,
  registry: URL,
  depth: number,
  counter: { nodes: number },
): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 依赖格式无效' });
  }
  if (depth > MAX_LOCK_DEPTH) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 依赖层级过深' });
  }
  counter.nodes += 1;
  if (counter.nodes > MAX_LOCK_NODES) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 依赖节点过多' });
  }
  const item = raw as Record<string, unknown>;
  if (item.link === true) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 包含 link 依赖' });
  }
  if (item.bundled === true || item.inBundle === true) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 包含 bundled 依赖' });
  }
  if (item.version !== undefined) validateLockVersion(item.version);
  validateResolvedUrl(item.resolved, registry, 'lockfile 依赖');
  validateIntegrity(item.integrity);
  if (item.dependencies !== undefined) {
    if (
      !item.dependencies ||
      typeof item.dependencies !== 'object' ||
      Array.isArray(item.dependencies)
    ) {
      throw pluginError('dependency_install_failed', { message: 'lockfile 依赖嵌套格式无效' });
    }
    for (const [name, child] of Object.entries(item.dependencies as Record<string, unknown>)) {
      validateLockDependencyName(name);
      validateLockNode(child, registry, depth + 1, counter);
    }
  }
}

function validateLockPackages(lock: Record<string, unknown>, registry: URL): void {
  const packages = lock.packages;
  if (packages === undefined) return;
  if (!packages || typeof packages !== 'object' || Array.isArray(packages)) {
    throw pluginError('dependency_install_failed', { message: 'lockfile packages 格式无效' });
  }
  let entries = 0;
  for (const [key, raw] of Object.entries(packages as Record<string, unknown>)) {
    entries += 1;
    if (entries > MAX_LOCK_NODES) {
      throw pluginError('dependency_install_failed', { message: 'lockfile 依赖节点过多' });
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw pluginError('dependency_install_failed', { message: 'lockfile packages 格式无效' });
    }
    const item = raw as Record<string, unknown>;
    for (const field of [
      'dependencies',
      'optionalDependencies',
      'peerDependencies',
      'devDependencies',
    ] as const) {
      validateLockSpecMap(item[field], `lockfile ${field}`);
    }
    if (key === '') {
      if (item.workspaces !== undefined || item.overrides !== undefined) {
        throw pluginError('dependency_install_failed', {
          message: 'lockfile 包含不受支持的配置',
        });
      }
      continue;
    }
    validateLockPackageKey(key);
    if (item.link === true) {
      throw pluginError('dependency_install_failed', { message: 'lockfile 包含 link 依赖' });
    }
    if (item.inBundle === true || item.bundled === true) {
      throw pluginError('dependency_install_failed', { message: 'lockfile 包含 bundled 依赖' });
    }
    if (item.version !== undefined) validateLockVersion(item.version);
    validateResolvedUrl(item.resolved, registry, 'lockfile 依赖');
    validateIntegrity(item.integrity);
  }
}

function validateLockDependencies(lock: Record<string, unknown>, registry: URL): void {
  const deps = lock.dependencies;
  if (deps === undefined) return;
  if (!deps || typeof deps !== 'object' || Array.isArray(deps)) {
    throw pluginError('dependency_install_failed', { message: 'lockfile dependencies 格式无效' });
  }
  const counter = { nodes: 0 };
  for (const [name, raw] of Object.entries(deps as Record<string, unknown>)) {
    validateLockDependencyName(name);
    validateLockNode(raw, registry, 0, counter);
  }
}

export function validateLockRecord(lock: Record<string, unknown>, registry: URL): void {
  if (
    typeof lock.lockfileVersion !== 'number' ||
    !Number.isInteger(lock.lockfileVersion) ||
    ![1, 2, 3].includes(lock.lockfileVersion)
  ) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 版本不受支持' });
  }
  if (lock.overrides !== undefined || lock.workspaces !== undefined) {
    throw pluginError('dependency_install_failed', { message: 'lockfile 包含不受支持的配置' });
  }
  validateLockPackages(lock, registry);
  validateLockDependencies(lock, registry);
}
