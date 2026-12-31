import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertLockfileDependencies,
  assertRuntimeDependencyGovernance,
  findRuntimeImportViolations,
  isDeclaredRuntimeDependency,
  listRuntimeSourceFiles,
  runtimeDependencyKeys,
} from './helpers/runtime-deps.ts';
import { assertDockerRuntimeContract } from './helpers/docker-runtime-contract.ts';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

/*
 * A0 依赖治理：package.json 与 lockfile 根依赖一致、运行时 import 只能解析到
 * dependencies 或 node: 内置、无旧静态插件；Docker 运行镜像只含生产依赖。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const declaredDeps = runtimeDependencyKeys(pkg);

type SSet = Set<string>;
type IM = Map<string, string[]>;

test('运行时依赖治理：package.json 声明合法且锁文件根依赖一致（不限制具体库数量）', () => {
  assertRuntimeDependencyGovernance(pkg);
  assertLockfileDependencies(pkg, lock);
  assert.ok(declaredDeps.includes('fastify'), '核心运行时依赖 fastify 必须在 dependencies');
});

test('运行时代码裸模块 import 只能解析到 dependencies 或 node: 内置', () => {
  const violations = [];
  for (const file of listRuntimeSourceFiles(root)) {
    const source = fs.readFileSync(file, 'utf8');
    for (const specifier of findRuntimeImportViolations(source, declaredDeps)) {
      violations.push(`${path.relative(root, file)}: ${specifier}`);
    }
  }
  assert.deepEqual(violations, [], '运行时 import 未声明模块');
});

test('src/shared/ai/protocol 18 个 .ts 在运行时扫描集合，且只允许相对 import、node:crypto 与已声明的 eventsource-parser（批次 3a）', () => {
  const protocolDir = path.join(root, 'src/shared/ai/protocol');
  const files = fs
    .readdirSync(protocolDir)
    .filter((name) => name.endsWith('.ts'))
    .sort();
  assert.equal(
    files.filter((name) => !name.startsWith('__probe')).length,
    18,
    'src/shared/ai/protocol 必须恰为 18 个 .ts（负向探针除外）',
  );
  const runtime = new Set(
    listRuntimeSourceFiles(root).map((file) => path.relative(root, file).split(path.sep).join('/')),
  );
  for (const name of files) {
    const rel = `src/shared/ai/protocol/${name}`;
    assert.ok(runtime.has(rel), `${rel} 必须进入运行时依赖扫描集合`);
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    const specifiers = [...source.matchAll(/(?:from\s+|import\s*)['"]([^'"]+)['"]/g)].map(
      (match) => match[1],
    );
    for (const specifier of specifiers) {
      assert.ok(
        specifier.startsWith('.') ||
          specifier === 'node:crypto' ||
          specifier === 'eventsource-parser',
        `${rel} 不得 import ${specifier}（只允许相对模块、node:crypto 与已声明的 eventsource-parser）`,
      );
    }
    assert.doesNotMatch(
      source,
      /console\.|process\.env|\bfetch\s*\(|node:(fs|net|http|https|child_process|sqlite)/,
      `${rel} 不得出现 console/process.env/fetch/白名单外内置模块`,
    );
  }
});

test('src/shared/ai/holidays 4 + pricing 9 个 .ts 在运行时扫描集合，且只允许相对 import（批次 3b）', () => {
  const runtime = new Set(
    listRuntimeSourceFiles(root).map((file) => path.relative(root, file).split(path.sep).join('/')),
  );
  for (const [dir, expected] of [
    ['holidays', 4],
    ['pricing', 9],
  ] as Array<[string, number]>) {
    const allFiles = fs
      .readdirSync(path.join(root, 'src/shared/ai', dir))
      .filter((name) => name.endsWith('.ts'))
      .sort();
    const files = allFiles.filter((name) => !name.startsWith('__probe'));
    assert.equal(
      files.length,
      expected,
      `src/shared/ai/${dir} 必须恰为 ${expected} 个 .ts（负向探针除外）`,
    );
    // 导入白名单对目录内全部 .ts 生效（含负向探针），确保 node:fs 等新增 import 必被报出。
    for (const name of allFiles) {
      const rel = `src/shared/ai/${dir}/${name}`;
      assert.ok(runtime.has(rel), `${rel} 必须进入运行时依赖扫描集合`);
      const source = fs.readFileSync(path.join(root, rel), 'utf8');
      const specifiers = [...source.matchAll(/(?:from\s+|import\s*)['"]([^'"]+)['"]/g)].map(
        (match) => match[1],
      );
      for (const specifier of specifiers) {
        assert.ok(
          specifier.startsWith('.'),
          `${rel} 不得 import ${specifier}（只允许相对模块；Buffer 用全局，不 import node:buffer）`,
        );
      }
      assert.doesNotMatch(
        source,
        /console\.|process\.env|\bfetch\s*\(|node:(fs|net|http|https|child_process|sqlite|buffer)/,
        `${rel} 不得出现 console/process.env/fetch/内置模块`,
      );
    }
  }
});

test('src/shared/ai 顶层 6 个 .ts 在运行时扫描集合，且只允许相对 import（批次 3c）', () => {
  const runtime = new Set(
    listRuntimeSourceFiles(root).map((file) => path.relative(root, file).split(path.sep).join('/')),
  );
  const aiDir = path.join(root, 'src/shared/ai');
  const allFiles = fs
    .readdirSync(aiDir)
    .filter((name) => name.endsWith('.ts'))
    .sort();
  const files = allFiles.filter((name) => !name.startsWith('__probe'));
  assert.equal(
    files.length,
    dirTopTs('src/shared/ai'),
    'src/shared/ai 顶层必须恰为 9 个 .ts（负向探针除外）',
  );
  // 导入白名单对顶层全部 .ts 生效（含负向探针），确保 node:fs 等新增 import 必被报出。
  for (const name of allFiles) {
    const rel = `src/shared/ai/${name}`;
    assert.ok(runtime.has(rel), `${rel} 必须进入运行时依赖扫描集合`);
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    const specifiers = [...source.matchAll(/(?:from\s+|import\s+)['"]([^'"]+)['"]/g)].map(
      (match) => match[1],
    );
    for (const specifier of specifiers) {
      assert.ok(specifier.startsWith('.'), `${rel} 不得 import ${specifier}（只允许相对模块）`);
    }
    assert.doesNotMatch(
      source,
      /console\.|process\.env|\bfetch\s*\(|node:(fs|net|http|https|child_process|sqlite|buffer)/,
      `${rel} 不得出现 console/process.env/fetch/内置模块`,
    );
  }
});

function assertContractsRuntimeDeps(runtime: Set<string>) {
  // 批次 7a/7b：contracts 55 个 .ts 进入运行时扫描集合；只允许相对 import，
  // 无 process.env/console/裸 fetch(/node 内置；不计入 modules。
  const contractsTs = fs
    .readdirSync(path.join(root, 'src/http/fastify/contracts'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    contractsTs.length,
    dirTs('src/http/fastify/contracts'),
    'contracts 必须恰为 54 个 .ts（含 L2 5 个）',
  );
  for (const name of contractsTs) {
    const rel = `src/http/fastify/contracts/${name}`;
    assert.ok(runtime.has(rel), `${rel} 必须进入运行时依赖扫描集合`);
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    const specifiers = [...source.matchAll(/(?:from\s+|import\s+)['"]([^'"]+)['"]/g)].map(
      (match) => match[1],
    );
    for (const specifier of specifiers) {
      assert.ok(
        specifier.startsWith('.') || isDeclaredRuntimeDependency(specifier, declaredDeps),
        `${rel} 不得 import ${specifier}（contracts 只允许相对模块或已声明运行时依赖）`,
      );
    }
    assert.doesNotMatch(
      source,
      /process\.env|\bconsole\.|\bfetch\s*\(|globalThis\.fetch|node:/,
      `${rel} 不得出现 process.env/console/fetch/node 内置`,
    );
  }
}

function assertRoutesRuntimeDeps(runtime: Set<string>) {
  // 批次 7c/7d：routes 42 个 .ts 进入运行时扫描集合；只允许相对 import 与既有 node 内置
  // （b3c-ai node:stream、b4-external node:fs），其余文件不得出现 node:*。
  const nodeImportsByFile = new Map([
    ['src/http/fastify/routes/b3c-ai-routes.ts', ['node:stream']],
    ['src/http/fastify/routes/b4-external-routes.ts', ['node:fs']],
  ]);
  const routesTs = fs
    .readdirSync(path.join(root, 'src/http/fastify/routes'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    routesTs.length,
    dirTs('src/http/fastify/routes'),
    'routes 必须恰为 46 个 .ts（含 L2 4 个 + 015 测速路由）',
  );
  for (const name of routesTs) {
    const rel = `src/http/fastify/routes/${name}`;
    assert.ok(runtime.has(rel), `${rel} 必须进入运行时依赖扫描集合`);
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    const allowed = nodeImportsByFile.get(rel) || [];
    const specifiers = [...source.matchAll(/(?:from\s+|import\s+)['"]([^'"]+)['"]/g)].map(
      (match) => match[1],
    );
    for (const specifier of specifiers) {
      assert.ok(
        specifier.startsWith('.') ||
          allowed.includes(specifier) ||
          isDeclaredRuntimeDependency(specifier, declaredDeps),
        `${rel} 不得 import ${specifier}（routes 只允许相对模块、既有 node 内置或已声明运行时依赖）`,
      );
    }
    const nodeSpecifiers = [...source.matchAll(/\bnode:[a-z_]+/g)].map((match) => match[0]);
    for (const specifier of nodeSpecifiers) {
      assert.ok(
        allowed.includes(specifier),
        `${rel} 不得 import ${specifier}（只允许逐文件登记的 node 内置）`,
      );
    }
    assert.doesNotMatch(
      source,
      /process\.env|\bconsole\.|\bfetch\s*\(|globalThis\.fetch/,
      `${rel} 不得出现 process.env/console/fetch`,
    );
  }
}

function assertDeclaredSpecifiers(rel: string, source: string, allowed: string[]): void {
  const specifiers = [...source.matchAll(/(?:from\s+|import\s*)['"]([^'"]+)['"]/g)].map(
    (match) => match[1],
  );
  for (const specifier of specifiers) {
    assert.ok(
      specifier.startsWith('.') ||
        allowed.includes(specifier) ||
        isDeclaredRuntimeDependency(specifier, declaredDeps),
      `${rel} 不得 import ${specifier}（只允许相对模块、逐文件登记的 node 内置或已声明运行时依赖）`,
    );
  }
  const nodeSpecifiers = [...source.matchAll(/\bnode:[a-z_]+/g)].map((match) => match[0]);
  for (const specifier of nodeSpecifiers) {
    assert.ok(
      allowed.includes(specifier),
      `${rel} 不得 import ${specifier}（逐文件登记之外的 node 内置）`,
    );
  }
}

// 批次 7e：fastify 顶层 22 个 .ts 进入运行时扫描集合；第三方/node 内置逐文件登记。
function assertFastifyTopRuntimeDeps(runtime: Set<string>) {
  const allowedByFile = new Map([
    ['src/http/fastify/csrf.ts', ['@fastify/csrf-protection']],
    ['src/http/fastify/rate-limit.ts', ['@fastify/rate-limit', 'node:crypto']],
    ['src/http/fastify/request-id.ts', ['@fastify/request-context', 'node:crypto']],
    ['src/http/fastify/security.ts', ['@fastify/helmet']],
    ['src/http/fastify/static.ts', ['@fastify/static', 'node:fs', 'node:path']],
    ['src/http/fastify/external-framework.ts', ['node:crypto']],
    ['src/http/fastify/pat-rate-limit.ts', ['node:crypto']],
    ['src/http/fastify/access-log.ts', []],
    ['src/http/fastify/auth.ts', []],
    ['src/http/fastify/auth-routes.ts', []],
    ['src/http/fastify/error-details.ts', []],
    ['src/http/fastify/errors.ts', []],
    ['src/http/fastify/health.ts', []],
    ['src/http/fastify/json-parser.ts', []],
    ['src/http/fastify/pat-audit.ts', []],
    ['src/http/fastify/pat-auth.ts', []],
    ['src/http/fastify/query-parser.ts', []],
    ['src/http/fastify/query-semantics.ts', []],
    ['src/http/fastify/request-guards.ts', []],
    ['src/http/fastify/route-path.ts', []],
    ['src/http/fastify/surface.ts', []],
    ['src/http/fastify/text.ts', []],
  ]);
  const topTs = fs
    .readdirSync(path.join(root, 'src/http/fastify'), { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.startsWith('__probe'),
    )
    .map((entry) => `src/http/fastify/${entry.name}`)
    .sort();
  assert.equal(
    topTs.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层必须恰为 22 个 .ts（批次 7e 收口）',
  );
  for (const rel of topTs) {
    assert.ok(runtime.has(rel), `${rel} 必须进入运行时依赖扫描集合`);
    const allowed = allowedByFile.get(rel) || [];
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    assertDeclaredSpecifiers(rel, source, allowed);
    assert.doesNotMatch(
      source,
      /process\.env|\bconsole\.|\bfetch\s*\(|globalThis\.fetch/,
      `${rel} 不得出现 process.env/console/fetch`,
    );
  }
}

// 批次 7f：infra 11 + composition 8 + entry 1 进入运行时扫描集合；第三方/node 内置逐文件登记。
function assertInfraCompositionEntryRuntimeDeps(runtime: Set<string>) {
  const allowedByFile = new Map([
    ['src/infra/access-log-detail.ts', []],
    ['src/infra/banners.ts', ['node:path', 'node:url']],
    ['src/infra/client-ip.ts', ['node:crypto', 'node:dns', 'node:net']],
    ['src/infra/config.ts', ['node:fs', 'node:path', 'node:url']],
    ['src/infra/errors.ts', ['@fastify/error']],
    ['src/infra/logger.ts', ['node:url', '@fastify/request-context', 'pino']],
    ['src/infra/outbound-http.ts', ['node:dns/promises', 'node:dns', 'undici']],
    ['src/infra/passwords.ts', ['node:crypto']],
    ['src/infra/proxy-socket.ts', ['node:fs', 'node:http', 'node:path']],
    ['src/infra/public-url.ts', ['node:net']],
    ['src/infra/substore-embedded.ts', ['node:child_process', 'node:fs', 'node:path', 'node:url']],
    ['src/composition/b3a-services.ts', ['node:fs', 'node:path', 'node:crypto']],
    ['src/composition/b3b-services.ts', ['node:path']],
    ['src/composition/b3c-services.ts', ['node:path']],
    ['src/composition/b4-services.ts', ['node:path']],
    ['src/composition/b5a-services.ts', ['node:path']],
    ['src/composition/b5b-services.ts', ['node:crypto']],
    [
      'src/composition/fastify-app.ts',
      ['node:path', 'node:url', 'fastify', '@fastify/cookie', '@fastify/env', '@fastify/multipart'],
    ],
    ['src/composition/runtime-services.ts', []],
    ['src/composition/plugin-host-notify.ts', []],
    ['src/composition/client-simulation-wiring.ts', []],
    ['src/entry/fastify-entry.ts', ['node:fs', 'node:path', 'node:url']],
  ]);
  const processEnvAllowed = new Set([
    'src/infra/banners.ts',
    'src/infra/client-ip.ts',
    'src/infra/config.ts',
    'src/infra/substore-embedded.ts',
    'src/composition/b3a-services.ts',
    'src/composition/b4-services.ts',
    'src/composition/fastify-app.ts',
    'src/composition/runtime-services.ts',
    'src/entry/fastify-entry.ts',
  ]);
  const bareFetchAllowed = new Set(['src/infra/substore-embedded.ts']);
  for (const [rel, allowed] of allowedByFile) {
    assertRuntimeDepsFile(rel, allowed, runtime, processEnvAllowed, bareFetchAllowed);
  }
  assert.equal(allowedByFile.size, 22, 'infra/composition/entry 已登记 22 个 .ts');
}

function assertRuntimeDepsFile(
  rel: string,
  allowed: string[],
  runtime: Set<string>,
  processEnvAllowed: Set<string>,
  bareFetchAllowed: Set<string>,
) {
  assert.ok(runtime.has(rel), `${rel} 必须进入运行时依赖扫描集合`);
  const source = fs.readFileSync(path.join(root, rel), 'utf8');
  const specifiers = [...source.matchAll(/(?:from\s+|import\s*)['"]([^'"]+)['"]/g)].map(
    (match) => match[1],
  );
  for (const specifier of specifiers) {
    assert.ok(
      specifier.startsWith('.') ||
        allowed.includes(specifier) ||
        isDeclaredRuntimeDependency(specifier, declaredDeps),
      `${rel} 不得 import ${specifier}（infra/composition/entry 只允许相对模块、逐文件登记的 node 内置与已声明运行时依赖）`,
    );
  }
  const nodeSpecifiers = [...source.matchAll(/\bnode:[a-z_]+/g)].map((match) => match[0]);
  for (const specifier of nodeSpecifiers) {
    assert.ok(
      allowed.includes(specifier),
      `${rel} 不得 import ${specifier}（逐文件登记之外的 node 内置）`,
    );
  }
  assert.doesNotMatch(source, /globalThis\.fetch/, `${rel} 不得出现 globalThis.fetch`);
  assertRuntimeDepsConsoleAndEnv(rel, source, processEnvAllowed, bareFetchAllowed);
}

function assertRuntimeDepsConsoleAndEnv(
  rel: string,
  source: string,
  processEnvAllowed: Set<string>,
  bareFetchAllowed: Set<string>,
) {
  if (rel === 'src/infra/banners.ts') {
    assert.match(source, /console\./, 'banners 是唯一允许 console 的 infra 文件');
  } else {
    assert.doesNotMatch(source, /\bconsole\./, `${rel} 不得出现 console（仅 banners 允许）`);
  }
  if (!processEnvAllowed.has(rel)) {
    assert.doesNotMatch(source, /process\.env/, `${rel} 不得读取 process.env`);
  }
  if (!bareFetchAllowed.has(rel) && rel !== 'src/infra/outbound-http.ts') {
    assert.doesNotMatch(
      source,
      /(?<![\w.])fetch\s*\(/,
      `${rel} 不得出现裸 fetch（统一出站由 infra/outbound-http 提供）`,
    );
  }
}

// C1 A4：b5a 网关 node 内置逐文件登记（dispatch 既有 node:crypto；body 新增 node:stream 做 ASR 读取监控）。
const B5A_GATEWAY_NODE_IMPORTS: Array<[string, string[]]> = [
  ['src/modules/b5a/gateway/dispatch.ts', ['node:crypto']],
  ['src/modules/b5a/gateway/body.ts', ['node:stream']],
];

// 批次 5：ai-workbench 入表时同步登记其既有 node 内置 import（逐文件，T7-06 口径）。
const AI_WORKBENCH_NODE_IMPORTS: Array<[string, string[]]> = [
  // 终审返工五：render.ts 值信封改用随机分隔符（与 prompts 同算法）。
  ['src/modules/ai-workbench/triggers/render.ts', ['node:crypto']],
  ['src/modules/ai-workbench/runtime/prompts.ts', ['node:crypto']],
  ['src/modules/ai-workbench/registry.ts', ['node:crypto']],
  ['src/modules/ai-workbench/proposals/state.ts', ['node:crypto']],
  ['src/modules/ai-workbench/proposals/audit.ts', ['node:crypto']],
  ['src/modules/ai-workbench/knowledge/builder.ts', ['node:crypto', 'node:fs', 'node:path']],
  ['src/modules/ai-workbench/forensics/chaos-sandbox-subscription.ts', ['node:sqlite']],
  ['src/modules/ai-workbench/proposals/domain-adopt.ts', ['node:crypto']],
];

const PLUGIN_HOST_NODE_IMPORTS: Array<[string, string[]]> = [
  ['src/modules/plugin-host/archive-tar.ts', ['node:fs', 'node:stream', 'node:zlib']],
  ['src/modules/plugin-host/archive-zip.ts', ['node:fs', 'node:path', 'node:zlib']],
  ['src/modules/plugin-host/archive.ts', ['node:fs', 'node:path']],
  ['src/modules/plugin-host/ipc-child-lifecycle.ts', ['node:child_process']],
  ['src/modules/plugin-host/ipc-child-utils.ts', ['node:fs', 'node:url']],
  ['src/modules/plugin-host/ipc-child.ts', ['node:child_process']],
  ['src/modules/plugin-host/kv.ts', ['node:fs', 'node:path']],
  ['src/modules/plugin-host/log-store.ts', ['node:fs', 'node:path']],
  [
    'src/modules/plugin-host/npm-install.ts',
    ['node:child_process', 'node:crypto', 'node:fs', 'node:path'],
  ],
  ['src/modules/plugin-host/outbound-client.ts', ['node:dns/promises', 'node:dns']],
  ['src/modules/plugin-host/package-flow.ts', ['node:crypto', 'node:fs', 'node:os', 'node:path']],
  ['src/modules/plugin-host/page-service.ts', ['node:fs', 'node:path']],
  ['src/modules/plugin-host/paths.ts', ['node:crypto', 'node:fs', 'node:path']],
  ['src/modules/plugin-host/public-http-errors.ts', ['node:crypto']],
  ['src/modules/plugin-host/runner-entry.ts', ['node:url']],
  ['src/modules/plugin-host/service-context.ts', ['node:path']],
  ['src/modules/plugin-host/service-install.ts', ['node:path']],
  ['src/modules/plugin-host/service-lifecycle.ts', ['node:path']],
  ['src/modules/plugin-host/service-upgrade.ts', ['node:path']],
  ['src/modules/plugin-host/snapshots.ts', ['node:fs', 'node:path']],
  ['src/modules/plugin-host/stream-frames.ts', ['node:crypto']],
  ['src/modules/plugin-host/token-store.ts', ['node:crypto']],
];

// 批次 4a–10h + 批次 5（旧助手删除与迁移）：modules 迁移目录与总数。
const MIGRATED_MODULE_DIRS = Object.freeze([
  ['auth', 10],
  ['settings', 9],
  ['audit-detail', 6],
  ['logs', 14],
  ['profile', 14],
  ['holidays', 14],
  ['b4', 21],
  // 批次 6：新增 rules-audit.ts（+1）。
  ['b3b', 155],
  ['b3c', 53],
  // 批次 5：b5a/ai-chat 2 个随旧助手删除（10 → 8）；tool-data 迁入 b5b/mcp（52 → 53）。
  ['b5a', 8],
  ['b5b', 57],
  // 测试返工：+trigger-scheduler-seams.ts（三缝迁出）。
  ['b6a', 38],
  // 66：ai-workbench 批次 2 新增 usage/workbench-usage.ts（服务端口用量记录）。
  ['ai-gateway', 66],
  // 批次 5：ai-assistant 目录删除；ai-workbench（批次 1–4 65 个 + 迁入 2 个）入表。
  // Phase 3 批 2 翻转（原意图 104；新断言：+ 批 2 outputs 18 + forensics 15 = 137）。
  // 批次 5：+ roles 6 + feedback 3 + export 2 + runtime 2 = 13；批次 6：+22（plans 7 + tvbox 5 + 其他 10）。
  // 4.39.0 遗留批次返工：+ roles/role-budget-sync.ts（258 → 259）。
  ['ai-workbench', 259],
  ['ai-tools', 42],
  ['backup', 19],
  ['tvbox', 17],
  ['vm-metrics', 9],
  ['monitor-services', 9],
  ['legado', 6],
  ['notifications', 5],
  ['monitor-hosts', 5],
  ['rule-formats', 2],
  ['proxy', 2],
  ['plugin-host', 85],
] as Array<[string, number]>);

function assertModules4aRuntimeDeps(runtime: SSet, processEnvAllowed: SSet, nodeImportsByFile: IM) {
  const scanned = [];
  for (const [dir, expected] of MIGRATED_MODULE_DIRS) {
    const allFiles = fs
      .readdirSync(path.join(root, 'src/modules', dir), { recursive: true })
      .map((entry) => String(entry).split(path.sep).join('/'))
      .filter((rel) => rel.endsWith('.ts'))
      .sort();
    const files = allFiles.filter((rel) => !path.basename(rel).startsWith('__probe'));
    assert.equal(
      files.length,
      expected,
      `src/modules/${dir} 必须恰为 ${expected} 个 .ts（负向探针除外）`,
    );
    // 导入白名单对目录内全部 .ts 生效（含负向探针），确保 node:fs 等新增 import 必被报出。
    for (const rel of allFiles) {
      const fullRel = `src/modules/${dir}/${rel}`;
      if (!path.basename(rel).startsWith('__probe')) scanned.push(fullRel);
      assert.ok(runtime.has(fullRel), `${fullRel} 必须进入运行时依赖扫描集合`);
      const source = fs.readFileSync(path.join(root, fullRel), 'utf8');
      const allowed = nodeImportsByFile.get(fullRel) || [];
      assertDeclaredSpecifiers(fullRel, source, allowed);
      // 批次 10d：裸 fetch 口径与 outbound-http-unified 对齐（io.fetch( 是成员调用；globalThis.fetch 另有独立断言）。
      assert.doesNotMatch(
        source,
        /(?<![\w.])fetch\s*\(|\bconsole\./,
        `${fullRel} 不得出现裸 fetch/console`,
      );
      if (!processEnvAllowed.has(fullRel)) {
        assert.doesNotMatch(source, /process\.env/, `${fullRel} 不得读取 process.env`);
      }
    }
  }
  // 批次 7a/7b：contracts 50 个 .ts 与 modules 同属运行时扫描集合，随本 helper 一并断言。
  assertContractsRuntimeDeps(runtime);
  // 批次 7c/7d：routes 42 个 .ts 同样进入扫描集合。
  assertRoutesRuntimeDeps(runtime);
  // 批次 7e：fastify 顶层 22 个 .ts 同样进入扫描集合。
  assertFastifyTopRuntimeDeps(runtime);
  // 批次 7f：infra 11 + composition 8 + entry 1 同样进入扫描集合。
  assertInfraCompositionEntryRuntimeDeps(runtime);
  return scanned;
}

// 批次 10b/10c：ai-gateway 逐文件既有 node 内置登记（不全局放行）。
const AI_GATEWAY_NODE_IMPORTS: Array<[string, string[]]> = [
  ['src/modules/ai-gateway/abort-tracker.ts', ['node:async_hooks']],
  ['src/modules/ai-gateway/protocol/validate.ts', ['node:crypto']],
  ['src/modules/ai-gateway/providers/tts/build-request.ts', ['node:crypto']],
  // 批次 10c：视频签名与采样写连接新增的 node 内置（逐文件登记，不全局放行）。
  ['src/modules/ai-gateway/providers/video-signing.ts', ['node:crypto']],
  ['src/modules/ai-gateway/sampling/store.ts', ['node:path']],
  ['src/modules/ai-gateway/attribution-tracker.ts', ['node:async_hooks']],
];
// 批次 10f：backup 既有 node 内置与既有 process.env 默认读取逐文件登记（不全局放行）。
const BACKUP_NODE_IMPORTS: Array<[string, string[]]> = [
  [
    'src/modules/backup/pipeline.ts',
    ['node:crypto', 'node:path', 'node:stream', 'node:stream/promises', 'node:zlib'],
  ],
  ['src/modules/backup/retention.ts', ['node:path']],
  ['src/modules/backup/local-dir.ts', ['node:path']],
  ['src/modules/backup/fs-ops.ts', ['node:crypto', 'node:fs', 'node:path']],
  ['src/modules/backup/plugin-entries.ts', ['node:crypto', 'node:fs', 'node:path']],
  ['src/modules/backup/encryption.ts', ['node:crypto', 'node:util']],
  ['src/modules/backup/tar.ts', ['node:zlib']],
  ['src/modules/backup/webdav/url.ts', ['node:dns', 'node:util']],
  ['src/modules/backup/webdav/client.ts', ['node:crypto', 'node:https']],
];
const BACKUP_PROCESS_ENV = ['src/modules/backup/passphrase.ts', 'src/modules/backup/service.ts'];
// 批次 10g：tvbox 既有 node 内置逐文件登记（不全局放行）。
const TVBOX_NODE_IMPORTS: Array<[string, string[]]> = [
  ['src/modules/tvbox/core/json.ts', ['node:crypto']],
  ['src/modules/tvbox/service.ts', ['node:net']],
  ['src/modules/b3b/aggregates/speedtest/probe-handshakes.ts', ['node:net']],
  ['src/modules/b3b/aggregates/speedtest/probe-tcp.ts', ['node:net']],
  ['src/modules/b3b/aggregates/speedtest/probe-tunnel.ts', ['node:net', 'node:tls']],
];
// 批次 10h：monitor-services/legado/notifications/monitor-hosts 既有 node 内置逐文件登记（不全局放行）。
const MONITOR_BATCH_NODE_IMPORTS: Array<[string, string[]]> = [
  ['src/modules/monitor-services/probe-http.ts', ['node:http', 'node:https']],
  ['src/modules/monitor-services/probe-ping.ts', ['node:child_process', 'node:fs']],
  ['src/modules/monitor-services/probe-tcp.ts', ['node:net']],
  ['src/modules/monitor-services/public-status-page.ts', ['node:crypto']],
  ['src/modules/monitor-services/validation.ts', ['node:dns', 'node:url']],
  ['src/modules/monitor-hosts/validation.ts', ['node:net']],
  [
    'src/modules/monitor-hosts/offline-package.ts',
    ['node:crypto', 'node:fs', 'node:stream', 'node:zlib'],
  ],
  ['src/modules/notifications/delivery/request.ts', ['node:crypto']],
  ['src/modules/notifications/delivery/smtp.ts', ['node:net', 'node:crypto', 'nodemailer']],
  ['src/modules/proxy/service.ts', ['node:net']],
];
const VM_METRICS_PROCESS_ENV = ['src/modules/vm-metrics/config.ts'];
const EXTRA_NODE_IMPORTS = [
  ...PLUGIN_HOST_NODE_IMPORTS,
  ...AI_WORKBENCH_NODE_IMPORTS,
  ...BACKUP_NODE_IMPORTS,
  ...TVBOX_NODE_IMPORTS,
  ...MONITOR_BATCH_NODE_IMPORTS,
];

// 既有 node:* 导入逐文件冻结：164 文件之外（含负向探针）一律只允许相对 import。
// 批次 5a：b4 三处既有 node 内置（agent/assets、hosts/service、status-page/service）逐文件登记。
// modules 既有 node:* 导入逐文件登记（批次 4a 起累积；批次 6 无新增——rules-audit 为纯本地计算无 node 内置）。
const NODE_IMPORTS_BY_FILE = new Map([
  ['src/modules/auth/core/session-store.ts', ['node:crypto']],
  ['src/modules/auth/core/totp.ts', ['node:crypto']],
  ['src/modules/auth/core/two-factor.ts', ['node:crypto']],
  ['src/modules/auth/core/service.ts', ['node:fs', 'node:path']],
  ['src/modules/auth/pat/format.ts', ['node:crypto']],
  ['src/modules/b4/agent/assets.ts', ['node:crypto', 'node:fs', 'node:path']],
  ['src/modules/b4/hosts/service.ts', ['node:fs']],
  ['src/modules/b4/status-page/service.ts', ['node:crypto']],
  // 批次 5b：b3b 既有 node 内置逐文件登记（node:net 只在 subscriptions/input.ts 放行）。
  ['src/modules/b3b/crypto.ts', ['node:crypto']],
  ['src/modules/b3b/subscription-id.ts', ['node:crypto']],
  ['src/modules/b3b/notifications/delivery/request.ts', ['node:crypto']],
  ['src/modules/b3b/subscriptions/input.ts', ['node:net']],
  ['src/modules/b3b/subscriptions/host-model.ts', ['node:crypto']],
  // 批次 5c：aggregates 3 处既有 node:crypto 逐文件登记。
  ['src/modules/b3b/aggregates/access-keys/auth.ts', ['node:crypto']],
  ['src/modules/b3b/aggregates/content.ts', ['node:crypto']],
  ['src/modules/b3b/aggregates/normalize.ts', ['node:crypto']],
  // 批次 5d：node-stats/sequence.ts 的成员序列指纹（sha256）既有 node:crypto。
  ['src/modules/b3b/aggregates/node-stats/sequence.ts', ['node:crypto']],
  // 批次 5f：版本 payload 的 sha256（既有导入，逐文件登记，不全局放行）。
  ['src/modules/b3b/resources/versions/payload.ts', ['node:crypto']],
  // 批次 5h：b3c 仅两处既有 node 内置（regex 把 node:dns/promises 截为 node:dns），逐文件登记。
  ['src/modules/b3c/hash.ts', ['node:crypto']],
  ['src/modules/b3c/safe-url.ts', ['node:dns/promises', 'node:dns']],
  ...B5A_GATEWAY_NODE_IMPORTS,
  // 批次 6b：b5b/mcp 顶层仅两处既有 node 内置（逐文件登记，不全局放行）。
  ['src/modules/b5b/mcp/token-service.ts', ['node:crypto']],
  ['src/modules/b5b/mcp/normalize-validation.ts', ['node:fs', 'node:net', 'node:path']],
  // 批次 6c：gateway/upstream 仅两处既有 node 内置（逐文件登记，不全局放行）。
  ['src/modules/b5b/mcp/upstream/index.ts', ['node:child_process']],
  ['src/modules/b5b/mcp/upstream/session-stdio.ts', ['node:fs', 'node:path']],
  ['src/modules/b6a/lifecycle.ts', ['node:fs']],
  ...AI_GATEWAY_NODE_IMPORTS,
  ...AI_WORKBENCH_NODE_IMPORTS,
  ['src/modules/b6a/public/util.ts', ['node:crypto']],
  ['src/modules/b6a/public/plugin.ts', ['node:crypto', '@fastify/cors', '@fastify/etag']],
  ...EXTRA_NODE_IMPORTS,
]);

// modules 侧 process.env 白名单：只有 auth/settings 的 3 处与 b3b substore-client 的 SUBSTORE_API_URL 读取（既有默认），其余一律禁止。
const PROCESS_ENV_ALLOWED = new Set([
  'src/modules/auth/core/service.ts',
  'src/modules/settings/core/read-service.ts',
  'src/modules/settings/core/service.ts',
  'src/modules/b3b/substore-client.ts',
  // 批次 6a：b5a 仅 runtime 的 thinking 两键（AI_THINKING_MODE / AI_THINKING_MIN_MAX_TOKENS）。
  'src/modules/b5a/gateway/runtime.ts',
  // 批次 6c：b5b/mcp/upstream/session-stdio 的既有 TZ（1 处）。
  'src/modules/b5b/mcp/upstream/session-stdio.ts',
  ...['src/modules/b6a/lifecycle.ts', 'src/modules/b6a/tasks.ts'],
  // 批次 5：旧助手 budgets（SUB_DECK_AI_PROXY_TIMEOUT_CONFIRMED）随目录删除，白名单条目移除。
  ...[...BACKUP_PROCESS_ENV, ...VM_METRICS_PROCESS_ENV],
]);

test('src/modules auth 10 + settings 9 + audit-detail 6 + logs 13 + profile 14 + holidays 14 + b4 21 + b3b 144 + b3c 52 + b5a 8 + b5b/mcp 递归 53 + b6a 递归 30 + ai-gateway 62 + ai-workbench 241 + ai-tools 42 + backup 18 + tvbox 17 + vm-metrics 9 + monitor-services 9 + legado 6 + notifications 5 + monitor-hosts 5 + rule-formats 1 + proxy 1 个 .ts 在运行时扫描集合，且只允许既有相对 import 与逐文件登记的 node 内置（批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a/6b/6c/6d/6e/10b/10c/10d/10e/10f/10g/10h；mcp-server 兜底常量已于 2026-12-22 删除）', () => {
  const runtime = new Set(
    listRuntimeSourceFiles(root).map((file) => path.relative(root, file).split(path.sep).join('/')),
  );
  const scanned = assertModules4aRuntimeDeps(runtime, PROCESS_ENV_ALLOWED, NODE_IMPORTS_BY_FILE);
  assert.equal(
    scanned.length,
    // Phase 4 批 4：834 + 27 ai-workbench（179→206）= 861；批次 5：+13 = 874；
    // 批次 6：+22 ai-workbench（plans/tvbox/forensics 等）= 896；
    // Phase 4 批 7：+18（external 12 + runtime 2 + service-external 1 + dispatch 2 + b5b external-port 1）= 914；
    // 4.39.0 遗留批次返工：+ roles/role-budget-sync.ts = 915；完整配置订阅：+10（b3b 2 + b6a 6 + proxy 1 + rule-formats 1）= 925。
    925,
    '925 个 modules .ts 必须全部纳入运行时依赖扫描（数量从目录实测，基线派生断言为准）',
  );
});

test('依赖治理负向自测：未声明/devDependency 运行时 import 与 lockfile 不一致必须拒绝', () => {
  const fakePkg = { dependencies: { fastify: '5.0.0' }, devDependencies: { zod: '4.0.0' } };
  assertRuntimeDependencyGovernance(fakePkg);
  const allowed = runtimeDependencyKeys(fakePkg);
  // 未声明运行时依赖被拒绝。
  assert.deepEqual(findRuntimeImportViolations("import x from 'undeclared';", allowed), [
    'undeclared',
  ]);
  // devDependency 被运行时 import 同样拒绝（只认 dependencies）。
  assert.deepEqual(findRuntimeImportViolations("import { z } from 'zod';", allowed), ['zod']);
  // 已声明运行时依赖与 node: 内置放行。
  assert.deepEqual(findRuntimeImportViolations("import fastify from 'fastify';", allowed), []);
  assert.deepEqual(findRuntimeImportViolations("import { z } from 'zod';", ['zod']), []);
  assert.deepEqual(findRuntimeImportViolations("import fs from 'node:fs';", []), []);
  // package.json 与 lockfile 根依赖不一致被拒绝。
  assert.throws(
    () =>
      assertLockfileDependencies(
        fakePkg,
        { packages: { '': { dependencies: { fastify: '5.0.0', zod: '4.0.0' } } } },
        'test-lock',
      ),
    /根 dependencies 必须与 package\.json dependencies 一致/,
  );
  assert.throws(
    () =>
      assertLockfileDependencies(
        fakePkg,
        { packages: { '': { dependencies: { fastify: '4.0.0' } } } },
        'test-lock',
      ),
    /spec 与 package\.json 不一致/,
  );
  assert.throws(
    () => assertLockfileDependencies(fakePkg, { packages: {} }, 'test-lock'),
    /缺少 packages\[""\]/,
  );
  // 依赖声明本身必须合法且不得与 devDependencies 重复。
  assert.throws(() => assertRuntimeDependencyGovernance({ dependencies: {} }), /不能为空/);
  assert.throws(
    () => assertRuntimeDependencyGovernance({ dependencies: { 'Bad Name': '1.0.0' } }),
    /依赖名非法/,
  );
  assert.throws(
    () => assertRuntimeDependencyGovernance({ dependencies: { fastify: '' } }),
    /版本 spec 无效/,
  );
  assert.throws(
    () =>
      assertRuntimeDependencyGovernance({
        dependencies: { fastify: '5.0.0' },
        devDependencies: { fastify: '5.0.0' },
      }),
    /不得同时出现在 dependencies 与 devDependencies/,
  );
});

test('Docker 运行镜像：deps 阶段生产依赖、运行阶段复制 node_modules', () => {
  assertDockerRuntimeContract(read('Dockerfile'));
});
