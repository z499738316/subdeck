/*
 * A0 运行时依赖治理契约（不再限制具体库数量/名称）。
 * - package.json.dependencies 与 package-lock.json 根依赖一致；
 * - 运行时代码裸模块 import 必须解析到当前 dependencies 或 node: 内置；
 * - 禁止 devDependency / 未声明模块 / 生成器。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

type PackageJsonLike = {
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
};

type LockfileLike = {
  packages?: Record<string, PackageJsonLike>;
};

const DEPENDENCY_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;

export function runtimeDependencyKeys(pkg: PackageJsonLike): string[] {
  return Object.keys(pkg?.dependencies ?? {}).sort();
}

export function assertRuntimeDependencyGovernance(
  pkg: PackageJsonLike,
  label = 'package.json',
): void {
  const deps = pkg?.dependencies;
  assert.ok(
    deps && typeof deps === 'object' && !Array.isArray(deps),
    `${label} 缺少 dependencies 对象`,
  );
  const entries = Object.entries(deps);
  assert.ok(entries.length > 0, `${label} dependencies 不能为空`);
  for (const [name, spec] of entries) {
    assert.match(name, DEPENDENCY_NAME_PATTERN, `${label} 依赖名非法：${name}`);
    assert.ok(
      typeof spec === 'string' && spec.trim().length > 0 && spec.length <= 200,
      `${label} 依赖 ${name} 版本 spec 无效`,
    );
  }
  const devOverlap = Object.keys(pkg.devDependencies ?? {}).filter((name) =>
    Object.hasOwn(deps, name),
  );
  assert.deepEqual(
    devOverlap,
    [],
    `${label} 同一依赖不得同时出现在 dependencies 与 devDependencies`,
  );
}

export function assertLockfileDependencies(
  pkg: PackageJsonLike,
  lock: LockfileLike,
  label = 'package-lock.json',
): void {
  assert.ok(lock?.packages?.[''], `${label} 缺少 packages[""]`);
  const root = lock.packages[''].dependencies ?? {};
  assert.deepEqual(
    runtimeDependencyKeys({ dependencies: root }),
    runtimeDependencyKeys(pkg),
    `${label} 根 dependencies 必须与 package.json dependencies 一致`,
  );
  for (const [name, spec] of Object.entries(pkg?.dependencies ?? {})) {
    assert.equal(root[name], spec, `${label} 根依赖 ${name} 的 spec 与 package.json 不一致`);
  }
}

/** 判断运行时 import 是否指向已声明 dependency 或其子路径。 */
export function isDeclaredRuntimeDependency(
  specifier: string,
  dependencies: readonly string[],
): boolean {
  return dependencies.some((name) => specifier === name || specifier.startsWith(`${name}/`));
}

/** 返回运行时源码里未解析到 dependencies 或 node: 内置的裸模块 import。 */
export function findRuntimeImportViolations(
  source: string,
  dependencies: readonly string[],
): string[] {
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
      if (isDeclaredRuntimeDependency(specifier, dependencies)) continue;
      violations.push(specifier);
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
