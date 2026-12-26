/*
 * 统一出站静态不变量（AC-09/AC-11/R04/R10）：
 * 生产代码不得绕过统一传输直接使用全局 fetch；undici 只在统一入口导入；
 * 不得引入代理/全局 dispatcher/关闭 TLS；不纳入路径保持原实现。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function listFiles(dir: string, suffixes: string[] = ['.js', '.ts']): string[] {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, suffixes));
    else if (entry.isFile() && suffixes.some((suffix) => entry.name.endsWith(suffix)))
      out.push(full);
  }
  return out;
}

function runtimeFiles() {
  return [path.join(ROOT, 'server.ts'), ...listFiles(path.join(ROOT, 'src'))];
}

function read(rel: string) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function scan(pattern: RegExp | string) {
  const regex = pattern instanceof RegExp ? pattern : new RegExp(pattern);
  const hits: Array<{ file: string; line: number; text: string }> = [];
  for (const file of runtimeFiles()) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (regex.test(line)) hits.push({ file: rel, line: index + 1, text: line.trim() });
    });
  }
  return hits;
}

test('生产代码不得使用 globalThis.fetch / 全局 fetch 默认值或回退', () => {
  const hits = scan(/globalThis\.fetch|\bglobalThis\s*\[['"]fetch['"]\]/);
  assert.deepEqual(hits, [], hits.map((hit) => `${hit.file}:${hit.line}`).join('\n'));
  const fallbacks = scan(/fetchImpl\s*(\|\||\?\?)\s*(globalThis\.)?fetch\b|=\s*fetch\b/);
  assert.deepEqual(fallbacks, [], fallbacks.map((hit) => `${hit.file}:${hit.line}`).join('\n'));
});

test('裸 fetch( 调用只允许固定 127.0.0.1 探活豁免文件', () => {
  const allowed = new Set(['src/infra/substore-embedded.ts']);
  const hits = scan(/(?<![\w.])fetch\s*\(/).filter((hit) => !allowed.has(hit.file));
  assert.deepEqual(hits, [], hits.map((hit) => `${hit.file}:${hit.line} ${hit.text}`).join('\n'));
});

test('undici 只在统一出站入口导入；无代理/全局 dispatcher/关闭 TLS', () => {
  const undici = scan(/from\s+['"]undici['"]|import\(\s*['"]undici['"]\s*\)/);
  assert.deepEqual(
    [...new Set(undici.map((hit) => hit.file))],
    ['src/infra/outbound-http.ts'],
    undici.map((hit) => `${hit.file}:${hit.line}`).join('\n'),
  );
  const forbidden = scan(
    /setGlobalDispatcher|ProxyAgent|EnvHttpProxyAgent|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|insecureHTTPParser|allowH2/,
  );
  assert.deepEqual(forbidden, [], forbidden.map((hit) => `${hit.file}:${hit.line}`).join('\n'));
});

test('不纳入路径保持原实现：服务探测/WebDAV/SMTP 不 import 统一出站', () => {
  const files = [
    'src/modules/monitor-services/probe-http.ts',
    'src/modules/backup/webdav/transport.ts',
    'src/modules/notifications/delivery/smtp.ts',
  ];
  for (const rel of files) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `${rel} 必须存在`);
    assert.equal(read(rel).includes('outbound-http'), false, `${rel} 不得改走统一出站`);
  }
});

test('私网/fake-IP 判定单一事实来源：统一入口复用 net-guard，不新增副本', () => {
  const outbound = read('src/infra/outbound-http.ts');
  assert.match(outbound, /from '\.\.\/shared\/net-guard\.js'/);
  assert.match(outbound, /isFakeIp/);
  const definitions = scan(/function\s+isFakeIp\s*\(/);
  assert.deepEqual(
    definitions.map((hit) => hit.file),
    ['src/shared/net-guard.ts'],
  );
  for (const rel of ['src/modules/tvbox/core/fetch.ts', 'src/modules/b3c/safe-url.ts']) {
    const source = read(rel);
    assert.equal(source.includes('resolveSafeTarget'), true, `${rel} 必须复用统一校验`);
    assert.equal(
      /function\s+isFakeIp\s*\(/.test(source),
      false,
      `${rel} 不得保留第二份 fake-IP 判定`,
    );
  }
});

test('扫描集合覆盖 src/shared 顶层 35 + protocol 18 + holidays 4 + pricing 9 个 .ts（批次 2/3a/3b 不得只扫 .js）', () => {
  const scanned = new Set(
    runtimeFiles().map((file) => path.relative(ROOT, file).split(path.sep).join('/')),
  );
  const sharedTs = fs
    .readdirSync(path.join(ROOT, 'src/shared'))
    .filter((name) => name.endsWith('.ts'))
    .sort();
  assert.equal(sharedTs.length, 35, 'src/shared 顶层必须 35 个 .ts');
  for (const name of sharedTs) {
    assert.ok(scanned.has(`src/shared/${name}`), `src/shared/${name} 必须进入出站扫描集合`);
  }
  const protocolTs = fs
    .readdirSync(path.join(ROOT, 'src/shared/ai/protocol'))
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
      `src/shared/ai/protocol/${name} 必须进入出站扫描集合`,
    );
  }
  // 批次 3b：holidays 4 + pricing 9 个 .ts 必须全部进入出站扫描集合（13 文件零外呼）。
  for (const [dir, expected] of [
    ['holidays', 4],
    ['pricing', 9],
  ] as Array<[string, number]>) {
    const nestedTs = fs
      .readdirSync(path.join(ROOT, 'src/shared/ai', dir))
      .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
      .sort();
    assert.equal(nestedTs.length, expected, `src/shared/ai/${dir} 必须 ${expected} 个 .ts`);
    for (const name of nestedTs) {
      assert.ok(
        scanned.has(`src/shared/ai/${dir}/${name}`),
        `src/shared/ai/${dir}/${name} 必须进入出站扫描集合`,
      );
    }
  }
  // 批次 3c：ai 顶层 6 个 .ts 必须全部进入出站扫描集合（8 文件零外呼）。
  const aiTopLevelTs = fs
    .readdirSync(path.join(ROOT, 'src/shared/ai'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(aiTopLevelTs.length, 10, 'src/shared/ai 顶层必须 10 个 .ts');
  for (const name of aiTopLevelTs) {
    assert.ok(scanned.has(`src/shared/ai/${name}`), `src/shared/ai/${name} 必须进入出站扫描集合`);
  }
  // 批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a：auth 10 + settings 9 + audit-detail 6 + logs 13 + profile 14
  // + holidays 14 + b4 20 + b3b 123 + b3c 51 + b5a 10 个 .ts 必须全部进入出站扫描集合。
  assertModules4aScanned(scanned);
  assertContractsScanned(scanned);
  assertInfraCompositionEntryScanned(scanned);
});

// 批次 7f：infra 11 + composition 8 + entry 1 全部进入出站扫描集合；
// 裸 fetch 仅 substore-embedded.ts 探活、undici 仅 outbound-http.ts（前两条用例已全局断言）。
function assertInfraCompositionEntryScanned(scanned: Set<string>) {
  const groups = [
    ['src/infra', 12],
    ['src/composition', 13],
    ['src/entry', 1],
  ] as Array<[string, number]>;
  for (const [dir, expected] of groups) {
    const files = fs
      .readdirSync(path.join(ROOT, dir))
      .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
      .sort();
    assert.equal(files.length, expected, `${dir} 必须 ${expected} 个 .ts（批次 7f）`);
    for (const name of files) {
      const rel = `${dir}/${name}`;
      assert.ok(scanned.has(rel), `${rel} 必须进入出站扫描集合`);
      const source = read(rel);
      if (rel === 'src/infra/substore-embedded.ts' || rel === 'src/infra/outbound-http.ts')
        continue;
      assert.doesNotMatch(
        source,
        /\bfetch\s*\(|globalThis\.fetch|globalThis\s*\[['"]fetch['"]\]|undici/,
        `${rel} 不得出现裸 fetch/undici（统一出站由 infra/outbound-http 提供）`,
      );
    }
  }
}

function assertContractsScanned(scanned: Set<string>) {
  // 批次 7a/7b：contracts 50 个 .ts 必须进入出站扫描集合（纯常量、0 外呼、0 裸 fetch）。
  const contractsTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/contracts'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(contractsTs.length, dirTs('src/http/fastify/contracts'), 'contracts 数量');
  assertHttpOutboundScanned(scanned, 'src/http/fastify/contracts', contractsTs, 'contracts');
  const routesTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/routes'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(routesTs.length, dirTs('src/http/fastify/routes'), 'routes 数量');
  assertHttpOutboundScanned(scanned, 'src/http/fastify/routes', routesTs, 'routes');
  const fastifyTopTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify'), { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.startsWith('__probe'),
    )
    .map((entry) => entry.name)
    .sort();
  assert.equal(fastifyTopTs.length, dirTopTs('src/http/fastify'), 'fastify 顶层数量');
  assertHttpOutboundScanned(scanned, 'src/http/fastify', fastifyTopTs, 'fastify 顶层');
}

function assertHttpOutboundScanned(
  scanned: Set<string>,
  dir: string,
  names: string[],
  label: string,
): void {
  for (const name of names) {
    const rel = `${dir}/${name}`;
    assert.ok(scanned.has(rel), `${rel} 必须进入出站扫描集合`);
    assert.doesNotMatch(
      read(rel),
      /\bfetch\s*\(|globalThis\.fetch|globalThis\s*\[['"]fetch['"]\]|undici/,
      `${rel} 不得出现裸 fetch/undici（${label}）`,
    );
  }
}

function assertModules4aScanned(scanned: Set<string>) {
  // 批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a/6b/6c/6d/6e/10b/10c/10d/10e/10f/10g/10h：533 个 modules .ts 必须全部进入出站扫描集合（仅统一出站，不裸 fetch）。
  for (const [dir, expected] of [
    ['auth', dirTs('src/modules/auth')],
    ['settings', dirTs('src/modules/settings')],
    ['audit-detail', dirTs('src/modules/audit-detail')],
    ['logs', dirTs('src/modules/logs')],
    ['profile', dirTs('src/modules/profile')],
    ['holidays', dirTs('src/modules/holidays')],
    ['b4', dirTs('src/modules/b4')],
    ['b3b', dirTs('src/modules/b3b')],
    ['b3c', dirTs('src/modules/b3c')],
    ['b5a', dirTs('src/modules/b5a')],
    ['b5b/mcp', dirTs('src/modules/b5b/mcp')],
    ['b6a', dirTs('src/modules/b6a')],
    ['ai-gateway', dirTs('src/modules/ai-gateway')],
    ['ai-workbench', dirTs('src/modules/ai-workbench')],
    ['ai-tools', dirTs('src/modules/ai-tools')],
    ['backup', dirTs('src/modules/backup')],
    ['tvbox', dirTs('src/modules/tvbox')],
    ['vm-metrics', dirTs('src/modules/vm-metrics')],
    ['monitor-services', dirTs('src/modules/monitor-services')],
    ['legado', dirTs('src/modules/legado')],
    ['notifications', dirTs('src/modules/notifications')],
    ['monitor-hosts', dirTs('src/modules/monitor-hosts')],
    ['rule-formats', dirTs('src/modules/rule-formats')],
    ['proxy', dirTs('src/modules/proxy')],
    ['plugin-host', dirTs('src/modules/plugin-host')],
  ] as Array<[string, number]>) {
    const moduleTs = listFiles(path.join(ROOT, 'src/modules', dir))
      .filter((file) => file.endsWith('.ts') && !path.basename(file).startsWith('__probe'))
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      .sort();
    assert.equal(moduleTs.length, expected, `src/modules/${dir} 必须 ${expected} 个 .ts`);
    for (const rel of moduleTs) {
      assert.ok(scanned.has(rel), `${rel} 必须进入出站扫描集合`);
    }
  }
}

test('trustedTarget 仅允许 3 个受信调用方；生产代码零 setOutboundFetchImpl 调用', () => {
  // trustedTarget 跳过私网/DNS 校验，只能用于管理员配置的受信端点。
  const allowed = new Set([
    'src/modules/b3b/substore-client.ts',
    'src/modules/vm-metrics/client.ts',
    // 批次 5：模型客户端迁入工作台运行时（受信目标绑定解析保持，T25-03）。
    'src/modules/ai-workbench/runtime/upstream-client.ts',
  ]);
  const callers = scan(/\btrustedTarget\s*\(/)
    .filter((hit) => hit.file !== 'src/shared/safe-target.ts')
    .map((hit) => hit.file);
  assert.deepEqual([...new Set(callers)].sort(), [...allowed].sort(), callers.join('\n'));

  // setOutboundFetchImpl 只允许测试 preload 调用；生产代码只保留定义本身。
  const calls = scan(/setOutboundFetchImpl\s*\(/).filter(
    (hit) => !/export function setOutboundFetchImpl/.test(hit.text),
  );
  assert.deepEqual(calls, [], calls.map((hit) => `${hit.file}:${hit.line}`).join('\n'));
});

test('组合根与模块默认 fetch 均指向统一实现，不存在全局 fetch 默认', () => {
  const files = [
    'src/composition/runtime-services.ts',
    'src/composition/b3b-services.ts',
    'src/composition/b3c-services.ts',
    'src/composition/b4-services.ts',
    'src/composition/b5a-services.ts',
    'src/composition/b5b-services.ts',
    'src/modules/tvbox/core/fetch.ts',
    'src/modules/ai-tools/io.ts',
    'src/modules/ai-workbench/runtime/upstream-client.ts',
    'src/modules/ai-gateway/internal/upstream-fetch.ts',
    'src/modules/b3b/substore-client.ts',
    'src/modules/vm-metrics/client.ts',
    'src/modules/b5b/mcp/gateway/index.ts',
    'src/modules/b5b/mcp/gateway/tools-call.ts',
    'src/modules/b5a/gateway/runtime.ts',
    'src/modules/b6a/notifications.ts',
    'src/modules/b3b/notifications/delivery.ts',
    'src/modules/holidays/fetch/document.ts',
  ];
  for (const rel of files) {
    const source = read(rel);
    assert.equal(source.includes('outboundFetch'), true, `${rel} 必须接入统一实现`);
    assert.equal(source.includes('globalThis.fetch'), false, `${rel} 不得默认全局 fetch`);
  }
});
