/*
 * 3.0 运行时依赖白名单契约（B0）。
 * 直接运行时依赖只允许 fastify、@fastify/cookie、@fastify/helmet、pino；锁文件根依赖一致；
 * 运行时代码不得 import devDependency / 生成器 / 旧静态插件。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export const RUNTIME_DEPENDENCY_WHITELIST = Object.freeze([
  '@fastify/compress',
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
  '@fastify/sensible',
  '@fastify/static',
  '@fastify/under-pressure',
  'fastify',
  'pino',
]);

export function runtimeDependencyKeys(pkg) {
  return Object.keys(pkg?.dependencies ?? {}).sort();
}

export function assertRuntimeDependencyWhitelist(pkg, label = 'package.json') {
  assert.deepEqual(
    runtimeDependencyKeys(pkg),
    [...RUNTIME_DEPENDENCY_WHITELIST],
    `${label} dependencies 必须精确等于白名单 ${RUNTIME_DEPENDENCY_WHITELIST.join(', ')}`,
  );
}

export function assertLockfileDependencies(lock, label = 'package-lock.json') {
  assert.ok(lock?.packages?.[''], `${label} 缺少 packages[""]`);
  assert.deepEqual(
    runtimeDependencyKeys(lock.packages['']),
    [...RUNTIME_DEPENDENCY_WHITELIST],
    `${label} 根 dependencies 必须与 package.json 白名单一致`,
  );
}

/** 返回运行时源码里白名单之外的裸模块 import。 */
export function findRuntimeImportViolations(source) {
  const violations = [];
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

export function listRuntimeSourceFiles(root) {
  const files = [path.join(root, 'server.js')];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
    }
  };
  walk(path.join(root, 'src'));
  return files;
}
