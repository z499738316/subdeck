/*
 * 3.0 运行时依赖白名单契约（B0）。
 * 直接运行时依赖精确 15 项（4.13.0 起，见白名单）；锁文件根依赖一致；
 * 运行时代码不得 import devDependency / 生成器 / 旧静态插件。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

type PackageJsonLike = {
  dependencies?: Record<string, unknown>;
};

type LockfileLike = {
  packages?: Record<string, PackageJsonLike>;
};

export const RUNTIME_DEPENDENCY_WHITELIST = Object.freeze([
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
  'fastify',
  'nodemailer',
  'pino',
  'undici',
]);

export function runtimeDependencyKeys(pkg: PackageJsonLike): string[] {
  return Object.keys(pkg?.dependencies ?? {}).sort();
}

export function assertRuntimeDependencyWhitelist(
  pkg: PackageJsonLike,
  label = 'package.json',
): void {
  assert.deepEqual(
    runtimeDependencyKeys(pkg),
    [...RUNTIME_DEPENDENCY_WHITELIST],
    `${label} dependencies 必须精确等于白名单 ${RUNTIME_DEPENDENCY_WHITELIST.join(', ')}`,
  );
}

export function assertLockfileDependencies(lock: LockfileLike, label = 'package-lock.json'): void {
  assert.ok(lock?.packages?.[''], `${label} 缺少 packages[""]`);
  assert.deepEqual(
    runtimeDependencyKeys(lock.packages['']),
    [...RUNTIME_DEPENDENCY_WHITELIST],
    `${label} 根 dependencies 必须与 package.json 白名单一致`,
  );
}

/** 返回运行时源码里白名单之外的裸模块 import。 */
export function findRuntimeImportViolations(source: string): string[] {
  const violations: string[] = [];
  const patterns = [
    /(?:^|\n)\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /(?:^|\n)\s*export\s+[^'"]*?\s+from\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier.startsWith('.') || specifier.startsWith('/')) continue;
      if (specifier.startsWith('node:')) continue;
      const allowed = RUNTIME_DEPENDENCY_WHITELIST.some(
        (name) => specifier === name || specifier.startsWith(`${name}/`),
      );
      if (!allowed) violations.push(specifier);
    }
  }
  return [...new Set(violations)];
}

export function listRuntimeSourceFiles(root: string): string[] {
  const files = [path.join(root, 'server.ts')];
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.(js|ts)$/.test(entry.name)) files.push(full);
    }
  };
  walk(path.join(root, 'src'));
  return files;
}
