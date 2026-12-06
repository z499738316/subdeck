import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RUNTIME_DEPENDENCY_WHITELIST,
  assertLockfileDependencies,
  assertRuntimeDependencyWhitelist,
  findRuntimeImportViolations,
  listRuntimeSourceFiles,
  runtimeDependencyKeys,
} from './helpers/runtime-deps.js';
import { assertDockerRuntimeContract } from './helpers/docker-runtime-contract.js';

/*
 * AC-02 / AC-10：运行时依赖白名单、锁文件一致、无旧静态插件、
 * 运行时代码不 import devDependency；Docker 运行镜像只含生产依赖。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const LEGACY_STATIC = ['@fastify', 'static'].join('/');
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));

test('package.json 直接运行时依赖精确等于白名单', () => {
  assert.deepEqual(runtimeDependencyKeys(pkg), [
    '@fastify/cookie',
    '@fastify/cors',
    '@fastify/etag',
    '@fastify/helmet',
    '@fastify/rate-limit',
    '@fastify/request-context',
    'fastify',
    'pino',
  ]);
  assert.deepEqual(
    [...RUNTIME_DEPENDENCY_WHITELIST],
    [
      '@fastify/cookie',
      '@fastify/cors',
      '@fastify/etag',
      '@fastify/helmet',
      '@fastify/rate-limit',
      '@fastify/request-context',
      'fastify',
      'pino',
    ],
  );
  assertRuntimeDependencyWhitelist(pkg);
});

test('锁文件根依赖一致，且不残留旧静态插件', () => {
  assertLockfileDependencies(lock);
  assert.equal(
    lock.packages[''].dependencies[LEGACY_STATIC],
    undefined,
    '锁文件根依赖不得包含旧静态插件',
  );
  assert.equal(lock.packages[`node_modules/${LEGACY_STATIC}`], undefined);
});

test('旧静态插件已从 package.json、锁文件、src、Dockerfile 移除', () => {
  for (const rel of ['package.json', 'package-lock.json', 'Dockerfile']) {
    assert.ok(!read(rel).includes(LEGACY_STATIC), rel);
  }
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) {
        assert.ok(
          !fs.readFileSync(full, 'utf8').includes(LEGACY_STATIC),
          path.relative(root, full),
        );
      }
    }
  };
  walk(path.join(root, 'src'));
});

test('运行时代码裸模块 import 只能是白名单或 node: 内置', () => {
  const violations = [];
  for (const file of listRuntimeSourceFiles(root)) {
    const source = fs.readFileSync(file, 'utf8');
    for (const specifier of findRuntimeImportViolations(source)) {
      violations.push(`${path.relative(root, file)}: ${specifier}`);
    }
  }
  assert.deepEqual(violations, [], '运行时 import 白名单外模块');
});

test('白名单 helper 反例：第三个运行时依赖必须失败', () => {
  assert.throws(
    () =>
      assertRuntimeDependencyWhitelist({
        dependencies: { fastify: '1.0.0', '@fastify/cookie': '1.0.0', zod: '1.0.0' },
      }),
    /dependencies 必须精确等于白名单/,
  );
  assert.throws(
    () => assertRuntimeDependencyWhitelist({ dependencies: { fastify: '1.0.0' } }),
    /dependencies 必须精确等于白名单/,
  );
  assert.deepEqual(findRuntimeImportViolations("import { z } from 'zod';"), ['zod']);
  assert.deepEqual(findRuntimeImportViolations("import fs from 'node:fs';"), []);
});

test('Docker 运行镜像：deps 阶段生产依赖、运行阶段复制 node_modules', () => {
  assertDockerRuntimeContract(read('Dockerfile'));
});
