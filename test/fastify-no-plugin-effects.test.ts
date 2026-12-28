/*
 * AC-04 空转插件移除后的响应行为守卫：
 * - 带 Accept-Encoding: gzip, br 时服务端不得产生 content-encoding / vary: accept-encoding；
 * - /health 体仍恰为 {status, version}，无压力字段；
 * - 统一错误体/404/405 形状不变；
 * - 运行时源码不得 import/register 已移除的三个插件。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { closeB4, createB4App } from './helpers/b4-app.ts';
import { createStaticFixture } from './helpers/static-fixture.ts';
import { VERSION } from '../src/infra/config.js';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

type B4Context = Awaited<ReturnType<typeof createB4App>>;
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type HttpResult = { statusCode: number; payload: string; headers: Record<string, string> };
type Context = Omit<B4Context, 'app'> & {
  app: B4Context['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
};
type CreateB4AppOptions = Parameters<typeof createB4App>[0] & { staticRoot?: string };

const REMOVED_PLUGINS = ['@fastify/compress', '@fastify/sensible', '@fastify/under-pressure'];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runtimeSources() {
  const files = [path.join(root, 'server.ts')];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.ts')))
        files.push(full);
    }
  };
  walk(path.join(root, 'src'));
  return files;
}

function assertContractsScanned(scanned: Set<string>) {
  // 批次 7a/7b：contracts 50 个 .ts 必须进入空转插件扫描集合（纯常量、不注册插件）。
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
    assert.ok(scanned.has(rel), `${rel} 必须进入空转插件扫描集合`);
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const plugin of REMOVED_PLUGINS) {
      assert.equal(source.includes(plugin), false, `${rel} 不得 import ${plugin}`);
    }
  }
  // 批次 7c/7d：routes 42 个 .ts 必须进入空转插件扫描集合。
  const routesTs = fs
    .readdirSync(path.join(root, 'src/http/fastify/routes'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    routesTs.length,
    dirTs('src/http/fastify/routes'),
    'routes 必须恰为 46 个 .ts（含 L2 4 个）',
  );
  for (const name of routesTs) {
    const rel = `src/http/fastify/routes/${name}`;
    assert.ok(scanned.has(rel), `${rel} 必须进入空转插件扫描集合`);
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const plugin of REMOVED_PLUGINS) {
      assert.equal(source.includes(plugin), false, `${rel} 不得 import ${plugin}`);
    }
  }
  // 批次 7e：fastify 顶层 22 个 .ts 必须进入空转插件扫描集合（不得 import 已移除插件）。
  const fastifyTopTs = fs
    .readdirSync(path.join(root, 'src/http/fastify'), { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.startsWith('__probe'),
    )
    .map((entry) => entry.name)
    .sort();
  assert.equal(
    fastifyTopTs.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层必须恰为 22 个 .ts（批次 7e 收口）',
  );
  for (const name of fastifyTopTs) {
    const rel = `src/http/fastify/${name}`;
    assert.ok(scanned.has(rel), `${rel} 必须进入空转插件扫描集合`);
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const plugin of REMOVED_PLUGINS) {
      assert.equal(source.includes(plugin), false, `${rel} 不得 import ${plugin}`);
    }
  }
}

function assertModules4aScanned(scanned: Set<string>) {
  // 批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a/6b/6c/6d/6e/10b/10c/10d/10e/10f/10g/10h：auth 10 + settings 9 + audit-detail 6 + logs 13 + profile 14 + holidays 14 + b4 21 + b3b 151 + b3c 53 + b5a 8 + b5b/mcp 递归 53 + b6a 递归 22 + ai-gateway 62 + ai-tools 42 + backup 18 + tvbox 17 + vm-metrics 9 个 .ts 必须全部进入扫描集合（批次 5 删 ai-assistant）。
  for (const [dir, expected] of [
    ['auth', 10],
    ['settings', 9],
    ['audit-detail', 6],
    ['logs', 14],
    ['profile', 14],
    ['holidays', 14],
    ['b4', 21],
    // 批次 5：b3b 删 context/kind-info、b5a 8（删 ai-chat 2）、b5b/mcp 53（迁入 tool-data）、ai-assistant 目录删除；批次 6：b3b 151（新增 rules-audit）。
    // 批次 6：新增 rules-audit.ts（+1）。
    ['b3b', 151],
    ['b3c', 53],
    ['b5a', 8],
    ['b5b/mcp', 53],
    // 终审返工五：+tasks-runtime.ts。
    // 测试返工：+trigger-scheduler-seams.ts（三缝迁出）。
    ['b6a', 32],
    ['ai-gateway', 66],
    ['ai-tools', 42],
    ['backup', 19],
    ['tvbox', 17],
    ['vm-metrics', 9],
    ['monitor-services', 9],
    ['legado', 6],
    ['notifications', 5],
    ['monitor-hosts', 5],
    ['rule-formats', 1],
    ['proxy', 1],
    ['plugin-host', 85], // 013 显示名：+display-name.ts；Safari CSP：+plugin-ui-csp.ts
  ]) {
    const moduleTs = [...scanned]
      .filter(
        (rel) =>
          rel.startsWith(`src/modules/${dir}/`) &&
          rel.endsWith('.ts') &&
          !path.basename(rel).startsWith('__probe'),
      )
      .sort();
    assert.equal(
      moduleTs.length,
      expected,
      `src/modules/${dir} 必须 ${expected} 个 .ts 进入扫描集合`,
    );
  }
}

test('运行时源码不再 import/register compress/sensible/under-pressure', () => {
  for (const file of runtimeSources()) {
    const source = fs.readFileSync(file, 'utf8');
    for (const name of REMOVED_PLUGINS) {
      assert.equal(source.includes(name), false, `${path.relative(root, file)} 仍引用 ${name}`);
    }
  }
});

test('扫描集合覆盖 src/shared/ai protocol 18 + holidays 4 + pricing 9 个 .ts（批次 3a/3b 不得漏扫）', () => {
  const scanned = new Set(
    runtimeSources().map((file) => path.relative(root, file).split(path.sep).join('/')),
  );
  const protocolTs = fs
    .readdirSync(path.join(root, 'src/shared/ai/protocol'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    protocolTs.length,
    dirTs('src/shared/ai/protocol'),
    'src/shared/ai/protocol 必须 18 个 .ts',
  );
  for (const name of protocolTs) {
    assert.ok(
      scanned.has(`src/shared/ai/protocol/${name}`),
      `src/shared/ai/protocol/${name} 必须进入空转插件扫描集合`,
    );
  }
  // 批次 3b：holidays 4 + pricing 9 个 .ts 必须全部进入扫描集合。
  for (const [dir, expected] of [
    ['holidays', dirTs('src/shared/ai/holidays')],
    ['pricing', dirTs('src/shared/ai/pricing')],
  ] as Array<[string, number]>) {
    const nestedTs = fs
      .readdirSync(path.join(root, 'src/shared/ai', dir))
      .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
      .sort();
    assert.equal(nestedTs.length, expected, `src/shared/ai/${dir} 必须 ${expected} 个 .ts`);
    for (const name of nestedTs) {
      assert.ok(
        scanned.has(`src/shared/ai/${dir}/${name}`),
        `src/shared/ai/${dir}/${name} 必须进入空转插件扫描集合`,
      );
    }
  }
  // 批次 3c：ai 顶层 6 个 .ts 必须全部进入扫描集合。
  const aiTopLevelTs = fs
    .readdirSync(path.join(root, 'src/shared/ai'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(aiTopLevelTs.length, dirTopTs('src/shared/ai'), 'src/shared/ai 顶层必须 9 个 .ts');
  for (const name of aiTopLevelTs) {
    assert.ok(
      scanned.has(`src/shared/ai/${name}`),
      `src/shared/ai/${name} 必须进入空转插件扫描集合`,
    );
  }
  // 批次 4a：auth 10 + settings 9 + audit-detail 6 个 .ts 必须全部进入扫描集合。
  assertModules4aScanned(scanned);
  assertContractsScanned(scanned);
  assertInfraCompositionEntryPluginScanned(scanned);
});

// 批次 7f：infra 11 + composition 8 + entry 1 进入空转插件扫描集合。
function assertInfraCompositionEntryPluginScanned(scanned: Set<string>) {
  for (const [dir, expected] of [
    ['src/infra', 12],
    ['src/composition', 13],
    ['src/entry', 1],
  ] as Array<[string, number]>) {
    const files = fs
      .readdirSync(path.join(root, dir))
      .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
      .sort();
    assert.equal(files.length, expected, `${dir} 必须 ${expected} 个 .ts（批次 7f）`);
    for (const name of files) {
      const rel = `${dir}/${name}`;
      assert.ok(scanned.has(rel), `${rel} 必须进入空转插件扫描集合`);
      const source = fs.readFileSync(path.join(root, rel), 'utf8');
      for (const plugin of REMOVED_PLUGINS) {
        assert.equal(source.includes(plugin), false, `${rel} 不得 import ${plugin}`);
      }
    }
  }
}

test('Accept-Encoding: gzip, br 不产生 content-encoding / vary: accept-encoding', async (t) => {
  const fixture = createStaticFixture('subdeck-no-plugin-');
  fs.writeFileSync(path.join(fixture.root, 'big.txt'), 'x'.repeat(4096));
  const ctx = (await createB4App({ staticRoot: fixture.root } as CreateB4AppOptions)) as Context;
  t.after(async () => {
    await closeB4(ctx);
    fixture.cleanup();
  });
  const headers = { 'accept-encoding': 'gzip, br' };
  const cases = [
    ['GET', '/health', undefined, 200],
    ['GET', '/api/v1/auth/me', undefined, 200],
    ['POST', '/api/v1/auth/setup', '{}', 422],
    ['GET', '/api/v1/unknown', undefined, 404],
    ['GET', '/sub/unknown', undefined, 404],
    ['GET', '/sub/unknown.yaml', undefined, 404],
    ['GET', '/big.txt', undefined, 200],
    ['GET', '/', undefined, 200],
  ] as Array<[string, string, string | undefined, number]>;
  for (const [method, url, payload, status] of cases) {
    const response = await ctx.app.inject({
      method,
      url,
      headers: payload === undefined ? headers : { ...headers, 'content-type': 'application/json' },
      payload,
    });
    assert.equal(response.statusCode, status, `${method} ${url}`);
    assert.equal(
      response.headers['content-encoding'],
      undefined,
      `${method} ${url} content-encoding`,
    );
    assert.equal(
      /accept-encoding/i.test(String(response.headers.vary || '')),
      false,
      `${method} ${url} vary`,
    );
  }
});

test('/health 体恰为 {status, version}，错误体/404/405 形状不变', async (t) => {
  const fixture = createStaticFixture('subdeck-no-plugin-health-');
  const ctx = (await createB4App({ staticRoot: fixture.root } as CreateB4AppOptions)) as Context;
  t.after(async () => {
    await closeB4(ctx);
    fixture.cleanup();
  });
  const health = await ctx.app.inject({ method: 'GET', url: '/health' });
  assert.deepEqual(JSON.parse(health.payload), { status: 'ok', version: VERSION });
  assert.deepEqual(Object.keys(JSON.parse(health.payload)).sort(), ['status', 'version']);

  const notFound = await ctx.app.inject({ method: 'GET', url: '/api/v1/unknown' });
  assert.equal(notFound.statusCode, 404);
  const body = JSON.parse(notFound.payload);
  assert.equal(body.error.code, 'not_found');
  assert.deepEqual(Object.keys(body.error).sort(), ['code', 'fieldErrors', 'message', 'requestId']);

  const methodNotAllowed = await ctx.app.inject({ method: 'DELETE', url: '/health' });
  assert.equal(methodNotAllowed.statusCode, 405);
  assert.equal(methodNotAllowed.headers.allow, 'GET, HEAD');
  assert.equal(methodNotAllowed.headers['cache-control'], 'no-store');
});
