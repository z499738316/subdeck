import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPluginHostAuditLogger } from '../src/modules/plugin-host/audit.js';
import { dispatchHostApi } from '../src/modules/plugin-host/host-api.js';
import type { HostApiContext } from '../src/modules/plugin-host/host-api.js';
import { handleHostCall } from '../src/modules/plugin-host/ipc-child-messages.js';
import { validateHostCall } from '../src/modules/plugin-host/ipc-child-utils.js';
import {
  configPatternMatches,
  isSafeConfigPattern,
} from '../src/modules/plugin-host/manifest-fields.js';
import { downloadGitArchive, parseGitSource } from '../src/modules/plugin-host/git-source.js';
import { validateManifest } from '../src/modules/plugin-host/manifest.js';
import { createBaseContext } from '../src/modules/plugin-host/service-context.js';
import { getHostRecord, insertHostPlugin } from '../src/modules/plugin-host/store.js';
import { uninstallPlugin } from '../src/modules/plugin-host/service-lifecycle.js';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createLogManager } from '../src/modules/plugin-host/log-manager.js';
import {
  queryLogs,
  readLogDownload,
  rotateIfNeeded,
  trimLogDirectory,
} from '../src/modules/plugin-host/log-store.js';
import {
  projectSubscription,
  subscriptionRevision,
} from '../src/modules/b3b/subscriptions/host-model.js';
import {
  extractEmbeddedIpv4,
  isKnownNat64Prefix,
  isPrivateIp,
  parseIpv6,
} from '../src/shared/net-guard.js';
import { spawn as realSpawn } from 'node:child_process';
import {
  APP_VERSION,
  baseManifest,
  buildMultipart,
  buildTarGz,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  previewUpload,
  uiManifest,
} from './helpers/plugin-host-fixtures.ts';

let nextTestIp = 20;

async function previewZipFresh(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  bytes: Buffer,
  fileName = 'plugin.zip',
): Promise<{ statusCode: number; payload: string }> {
  nextTestIp += 1;
  const form = buildMultipart(
    { sourceKind: 'upload' },
    { name: 'package', filename: fileName, data: bytes },
  );
  return ctx.request('POST', '/api/v1/extensions/plugins/preview', {
    rawPayload: form.payload,
    headers: { 'content-type': form.contentType },
    remoteAddress: `198.51.100.${(nextTestIp % 200) + 20}`,
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

const NPM_REGISTRY = 'http://127.0.0.1:4873/';
const GOOD_RESOLVED = `${NPM_REGISTRY}left-pad/-/left-pad-1.0.0.tgz`;

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

function errorOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { error: JsonRecord }).error;
}

function depZip(id: string, lockfile: Record<string, unknown>) {
  const manifest = baseManifest({ id });
  return filesToZip(
    pluginFiles({
      manifest,
      packageJson: { name: id, version: '1.0.0', dependencies: { 'left-pad': '1.0.0' } },
      lockfile,
    }),
  );
}

function v1LockWithNested(nested: Record<string, unknown>): Record<string, unknown> {
  return {
    lockfileVersion: 1,
    dependencies: {
      'left-pad': {
        version: '1.0.0',
        resolved: GOOD_RESOLVED,
        integrity: 'sha512-abcdefghijklmnopqrstuv',
        dependencies: { evil: nested },
      },
    },
  };
}

async function expectLockRejected(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  label: string,
  lockfile: Record<string, unknown>,
  id: string,
): Promise<void> {
  const preview = await previewZipFresh(ctx, depZip(id, lockfile));
  assert.equal(preview.statusCode, 422, `${label}: ${preview.payload}`);
  assert.equal(errorOf(preview).code, 'dependency_install_failed', label);
}

const BAD_V2_LOCKS: Array<[string, Record<string, unknown>]> = [
  [
    'v3 packages 非受控 resolved',
    {
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { 'left-pad': '1.0.0' } },
        'node_modules/left-pad': {
          version: '1.0.0',
          resolved: GOOD_RESOLVED,
          integrity: 'sha512-abcdefghijklmnopqrstuv',
        },
        'node_modules/evil': {
          version: '1.0.0',
          resolved: 'http://evil.example/evil.tgz',
          integrity: 'sha512-abcdefghijklmnopqrstuv',
        },
      },
    },
  ],
  ['v3 packages link', { lockfileVersion: 3, packages: { 'node_modules/evil': { link: true } } }],
  [
    'v3 packages bundled',
    {
      lockfileVersion: 3,
      packages: {
        'node_modules/evil': {
          version: '1.0.0',
          resolved: GOOD_RESOLVED,
          integrity: 'sha512-abcdefghijklmnopqrstuv',
          inBundle: true,
        },
      },
    },
  ],
  [
    'v2 dependencies 非法 resolved',
    {
      lockfileVersion: 2,
      dependencies: {
        evil: {
          version: '1.0.0',
          resolved: 'https://evil.example/evil.tgz',
          integrity: 'sha512-abcdefghijklmnopqrstuv',
        },
      },
    },
  ],
  [
    'v2 dependencies file 版本',
    {
      lockfileVersion: 2,
      dependencies: {
        evil: {
          version: 'file:../evil',
          resolved: GOOD_RESOLVED,
          integrity: 'sha512-abcdefghijklmnopqrstuv',
        },
      },
    },
  ],
  ['未知 lockfileVersion', { lockfileVersion: 4, packages: {} }],
  ['字符串 lockfileVersion', { lockfileVersion: '3', packages: {} }],
];

test('F4 lockfile 递归校验：v1 嵌套依赖非法来源拒绝，合法嵌套通过', async (t) => {
  const ctx = await createPluginHostContext(t, { npmRegistry: NPM_REGISTRY });
  const bad = [
    [
      'v1 嵌套非受控 resolved',
      v1LockWithNested({
        version: '1.0.0',
        resolved: 'https://evil.example/evil-1.0.0.tgz',
        integrity: 'sha512-abcdefghijklmnopqrstuv',
      }),
    ],
    [
      'v1 嵌套 git+ version',
      v1LockWithNested({
        version: 'git+https://evil.example/repo.git',
        resolved: GOOD_RESOLVED,
        integrity: 'sha512-abcdefghijklmnopqrstuv',
      }),
    ],
    ['v1 嵌套缺 integrity', v1LockWithNested({ version: '1.0.0', resolved: GOOD_RESOLVED })],
  ] as Array<[string, Record<string, unknown>]>;
  for (const [index, [label, lock]] of bad.entries()) {
    await expectLockRejected(ctx, label, lock, `zz-lock-${index}`);
  }
  const valid = v1LockWithNested({
    version: '1.0.0',
    resolved: `${NPM_REGISTRY}nested/-/nested-1.0.0.tgz`,
    integrity: 'sha512-abcdefghijklmnopqrstuv',
  });
  const ok = await previewZipFresh(ctx, depZip('zz-lock-ok', valid));
  assert.equal(ok.statusCode, 200, ok.payload);
});

test('F4 lockfile 递归校验：v2/v3 packages 与 dependencies 段及 lockfileVersion 拒绝', async (t) => {
  const ctx = await createPluginHostContext(t, { npmRegistry: NPM_REGISTRY });
  for (const [index, [label, lock]] of BAD_V2_LOCKS.entries()) {
    await expectLockRejected(ctx, label, lock, `zz-lock-v2-${index}`);
  }
});

test('N-04b lockfile v1 顶层 dependencies 键名校验', async (t) => {
  const ctx = await createPluginHostContext(t, { npmRegistry: NPM_REGISTRY });
  const goodEntry = {
    version: '1.0.0',
    resolved: GOOD_RESOLVED,
    integrity: 'sha512-abcdefghijklmnopqrstuv',
  };
  for (const [index, key] of ['../evil', '/absolute', 'bad name', 'a\\b', '.hidden'].entries()) {
    await expectLockRejected(
      ctx,
      `v1 顶层键 ${key}`,
      { lockfileVersion: 1, dependencies: { [key]: goodEntry } },
      `zz-n04b-${index}`,
    );
  }
  const ok = await previewZipFresh(
    ctx,
    depZip('zz-n04b-ok', { lockfileVersion: 1, dependencies: { 'left-pad': goodEntry } }),
  );
  assert.equal(ok.statusCode, 200, ok.payload);
});

test('A1 ssri integrity 校验：畸形/未知算法拒绝、合法多摘要通过', async (t) => {
  const ctx = await createPluginHostContext(t, { npmRegistry: NPM_REGISTRY });
  const goodEntry = q4bGoodEntry();
  const badIntegrity = ['foo', 'sha512-', 'sha512-not base64!!', 'md5-abc==', 'sha512-abc def'];
  for (const [index, integrity] of badIntegrity.entries()) {
    const lock = {
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { 'left-pad': '1.0.0' } },
        'node_modules/left-pad': { ...goodEntry, integrity },
      },
    };
    await expectLockRejected(ctx, `integrity ${integrity}`, lock, `zz-int-${index}`);
  }
  const multi = {
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { 'left-pad': '1.0.0' } },
      'node_modules/left-pad': {
        ...goodEntry,
        integrity: 'sha512-abcdefghijklmnopqrstuv sha256-abcdefghijklmnopqrstuv',
      },
    },
  };
  const ok = await previewZipFresh(ctx, depZip('zz-int-ok', multi));
  assert.equal(ok.statusCode, 200, ok.payload);
});

test('N-03r 卸载插件清理 secrets 缓存：删除后不再返回旧密码明文', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-sec-cache-uninstall-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const { db } = initDb({ dataDir });
  t.after(() => db.close());
  const manifest = baseManifest({
    id: 'zz-sec-uninstall',
    configSchema: [{ key: 'token', label: '令牌', type: 'password' }],
  });
  const result = validateManifest(manifest, { currentVersion: APP_VERSION });
  if (!result.ok) throw new Error('manifest should be valid');
  insertHostPlugin(db, {
    manifest: result.manifest,
    enabled: false,
    sourceKind: 'upload',
    now: '2026-01-01T00:00:00.000Z',
  });
  const ctx = createBaseContext({ db, dataDir, appVersion: APP_VERSION });
  const record = getHostRecord(db, 'zz-sec-uninstall');
  assert.ok(record);
  ctx.saveConfig(record, { values: {}, secrets: { token: 'UNINSTALL-SECRET-PW' } });
  assert.deepEqual(ctx.getSecrets('zz-sec-uninstall'), ['UNINSTALL-SECRET-PW']);
  // 卸载路径：stop 后删除元数据并清理内存缓存；若未清理，getSecrets 会直接命中旧缓存。
  const ctxWithRuntime = ctx as typeof ctx & {
    runtime: {
      runExclusive<T>(id: string, fn: () => Promise<T>): Promise<T>;
      statusOf(): string;
      setOperation(): void;
    };
  };
  ctxWithRuntime.runtime = {
    runExclusive: async (_id, fn) => fn(),
    statusOf: () => 'stopped',
    setOperation: () => undefined,
  };
  await uninstallPlugin(ctxWithRuntime as never, 'zz-sec-uninstall', {
    confirmName: String(manifest.name),
    deleteData: false,
  });
  assert.equal(getHostRecord(db, 'zz-sec-uninstall'), null);
  assert.deepEqual(ctx.getSecrets('zz-sec-uninstall'), []);
});

function q4bGoodEntry() {
  return {
    version: '1.0.0',
    resolved: GOOD_RESOLVED,
    integrity: 'sha512-abcdefghijklmnopqrstuv',
  };
}

test('Q-4b lockfile packages 键形状：仅允许 node_modules 合法形状', async (t) => {
  const ctx = await createPluginHostContext(t, { npmRegistry: NPM_REGISTRY });
  const goodEntry = q4bGoodEntry();
  const badKeys = [
    '../evil',
    '/node_modules/evil',
    'node_modules/../evil',
    'packages/evil',
    'node_modules/',
    'node_modules//evil',
    'node_modules/a/b',
    'node_modules/a\\b',
    'node_modules/.hidden',
    'node_modules/@scope',
    'node_modules/@scope/',
    './node_modules/evil',
  ];
  for (const [index, key] of badKeys.entries()) {
    const lock = { lockfileVersion: 3, packages: { [key]: goodEntry } };
    await expectLockRejected(ctx, `packages 键 ${key}`, lock, `zz-q4b-key-${index}`);
  }
});

test('Q-4b lockfile packages 依赖字段校验与合法嵌套/作用域键通过', async (t) => {
  const ctx = await createPluginHostContext(t, { npmRegistry: NPM_REGISTRY });
  const good = q4bGoodEntry();
  const bad: Array<[string, Record<string, unknown>]> = [
    [
      'dependencies 非对象',
      { lockfileVersion: 3, packages: { 'node_modules/evil': { ...good, dependencies: ['x'] } } },
    ],
    [
      'dependencies 非法来源',
      {
        lockfileVersion: 3,
        packages: { 'node_modules/evil': { ...good, dependencies: { nested: 'file:../x' } } },
      },
    ],
    [
      'dependencies 非法名称',
      {
        lockfileVersion: 3,
        packages: { 'node_modules/evil': { ...good, dependencies: { '../nested': '1.0.0' } } },
      },
    ],
    [
      'peerDependencies 非法来源',
      {
        lockfileVersion: 3,
        packages: {
          'node_modules/evil': {
            ...good,
            peerDependencies: { nested: 'git+https://evil.example/repo.git' },
          },
        },
      },
    ],
  ];
  for (const [index, [label, lock]] of bad.entries()) {
    await expectLockRejected(ctx, label, lock, `zz-q4b-dep-${index}`);
  }
  const okLock = {
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { 'left-pad': '1.0.0' } },
      'node_modules/left-pad': { ...good, dependencies: { nested: '^1.0.0' } },
      'node_modules/@scope/pkg': good,
      'node_modules/a/node_modules/@scope/b': good,
    },
  };
  const ok = await previewZipFresh(ctx, depZip('zz-q4b-ok', okLock));
  assert.equal(ok.statusCode, 200, ok.payload);
});

test('Q-4 供应链边界：workspaces / overrides / 嵌套 .npmrc 拒绝', async (t) => {
  const ctx = await createPluginHostContext(t);
  const cases: Array<[string, ReturnType<typeof pluginFiles>]> = [
    [
      'workspaces',
      pluginFiles({
        manifest: baseManifest({ id: 'zz-ws' }),
        packageJson: { name: 'zz-ws', workspaces: ['packages/*'] },
      }),
    ],
    [
      'overrides',
      pluginFiles({
        manifest: baseManifest({ id: 'zz-ov' }),
        packageJson: { name: 'zz-ov', overrides: { x: '1.0.0' } },
      }),
    ],
    [
      'nested .npmrc',
      pluginFiles({
        manifest: baseManifest({ id: 'zz-nrc-nested' }),
        extraFiles: { 'nested/dir/.npmrc': 'registry=https://evil.example/' },
      }),
    ],
  ];
  for (const [label, files] of cases) {
    const res = await previewUpload(ctx, filesToZip(files));
    assert.equal(res.statusCode, 422, `${label}: ${res.payload}`);
  }
});

function observeNpmEnv(observed: Array<Record<string, unknown>>) {
  return (cmd: string, args: string[], options: Record<string, unknown>) => {
    if (args[1] !== 'ci') return realSpawn(cmd, args, options as never);
    const env = options.env as Record<string, string>;
    const statOf = (file: string) => {
      try {
        const stat = fs.lstatSync(file);
        return { exists: true, size: stat.size, mode: stat.mode & 0o777 };
      } catch {
        return { exists: false, size: -1, mode: -1 };
      }
    };
    observed.push({
      user: env.npm_config_userconfig,
      global: env.npm_config_globalconfig,
      userFile: statOf(env.npm_config_userconfig),
      globalFile: statOf(env.npm_config_globalconfig),
      home: fs.existsSync(env.HOME),
      tmp: fs.existsSync(env.TMPDIR),
      cache: fs.existsSync(env.npm_config_cache),
    });
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => true;
    setImmediate(() => {
      const target = path.join(String(options.cwd), 'node_modules', 'left-pad');
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'index.js'), 'module.exports = 1;\n');
      child.emit('close', 0);
    });
    return child;
  };
}

test('F6 npm ci 环境：user/global npmrc 拆分为两个不同空文件且临时目录存在', async (t) => {
  const observed: Array<Record<string, unknown>> = [];
  const ctx = await createPluginHostContext(t, {
    npmRegistry: NPM_REGISTRY,
    spawnImpl: observeNpmEnv(observed),
  });
  const lockfile = {
    name: 'zz-env',
    version: '1.0.0',
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { 'left-pad': '1.0.0' } },
      'node_modules/left-pad': {
        version: '1.0.0',
        resolved: GOOD_RESOLVED,
        integrity: 'sha512-abcdefghijklmnopqrstuv',
      },
    },
  };
  const zip = filesToZip(
    pluginFiles({
      manifest: baseManifest({ id: 'zz-env' }),
      packageJson: { name: 'zz-env', version: '1.0.0', dependencies: { 'left-pad': '1.0.0' } },
      lockfile,
    }),
  );
  const res = await installUpload(ctx, zip);
  assert.equal(res.statusCode, 201, res.payload);
  assert.equal(observed.length, 1);
  const call = observed[0];
  assert.notEqual(call.user, call.global);
  assert.equal(String(call.user).endsWith('.npmrc'), true);
  assert.equal(String(call.global).endsWith('.npmrc'), true);
  assert.deepEqual(call.userFile, { exists: true, size: 0, mode: 0o600 });
  assert.deepEqual(call.globalFile, { exists: true, size: 0, mode: 0o600 });
  assert.equal(call.home, true);
  assert.equal(call.tmp, true);
  assert.equal(call.cache, true);
});

const METADATA_VARIANTS = [
  '169.254.169.254',
  [169, 254, 1, 1].join('.'),
  '100.100.100.200',
  '100.100.100.201',
  '::ffff:169.254.169.254',
  '::ffff:a9fe:a9fe',
  '::ffff:100.100.100.200',
  '64:ff9b::169.254.169.254',
  'fd00:ec2::254',
  'fd00:0ec2:0:0:0:0:0:254',
  '2002:a9fe:a9fe::1',
  ['', '', 'ffff', '0', 'a9fe', 'a9fe'].join(':'),
  ['', '', 'ffff', '0', '6464', '64c8'].join(':'),
  // RFC 8215 64:ff9b:1::/48 按 RFC 6052 /48 布局内嵌 169.254.169.254 与 100.100.100.200
  '64:ff9b:1:a9fe:a9:fe00::',
  '64:ff9b:1:6464:64:c800::',
  // 其余 64:ff9b::/32 未知转换前缀 fail-closed（/32 布局内嵌元数据）
  '64:ff9b:a9fe:a9fe::',
];

async function expectMetadataRejected(
  address: string,
  createClient: typeof import('../src/modules/plugin-host/outbound-client.js').createPluginHttpClient,
  onFetch: () => void,
): Promise<void> {
  const client = createClient({
    lookup: async () => [{ address, family: address.includes(':') ? 6 : 4 }],
    fetchPinned: async () => {
      onFetch();
      return new Response('leaked');
    },
  });
  await assert.rejects(
    () =>
      client.request(
        { network: ['*'], allowPrivateNetwork: true, hostApi: ['http.request'], publicHttp: false },
        { url: 'https://meta.example/' },
      ),
    (err: unknown) => (err as { extra?: { code?: string } })?.extra?.code === 'network_denied',
    address,
  );
}

test('F3/S-02 云元数据始终拒绝：IPv6 映射/NAT64/展开/链路本地与常见元数据段', async () => {
  let fetchCalls = 0;
  const { createPluginHttpClient: createClient } =
    await import('../src/modules/plugin-host/outbound-client.js');
  for (const address of METADATA_VARIANTS) {
    await expectMetadataRejected(address, createClient, () => {
      fetchCalls += 1;
    });
  }
  assert.equal(fetchCalls, 0);
  const literal = createClient({
    lookup: async () => [],
    fetchPinned: async () => {
      fetchCalls += 1;
      return new Response('leaked');
    },
  });
  await assert.rejects(
    () =>
      literal.request(
        { network: ['*'], allowPrivateNetwork: true, hostApi: ['http.request'], publicHttp: false },
        { url: 'https://[::ffff:169.254.169.254]/' },
      ),
    (err: unknown) => (err as { extra?: { code?: string } })?.extra?.code === 'network_denied',
  );
  assert.equal(fetchCalls, 0);
  const privateClient = createClient({
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    fetchPinned: async () => new Response('ok'),
  });
  const allowed = await privateClient.request(
    { network: ['*'], allowPrivateNetwork: true, hostApi: ['http.request'], publicHttp: false },
    { url: 'https://private.example/' },
  );
  assert.equal(allowed.status, 200);
});

const S04_ADVERSARIAL_PATTERNS = [
  '(a|aa)+$',
  '(a|a?)+$',
  '(a+)+$',
  '(a*)*b',
  'a+a+',
  'a*a*',
  '.*.*',
  '(?:a|b)+$',
  '([a-z]+)+',
  'a{1,100}{1,100}',
  '^(a+)+$',
  '(a|aa){1,200}$',
  '(a+){200}b',
  '(a?)+$',
  '([A-Za-z0-9+/=]+){200}~',
  '((a+){2}){200}b',
  '(a+)?(a+)?(a+)?(a+)?(a+)?b',
  '(a+)?(a+)?(a+)?b',
  '(?:a+)?$',
  'a++',
  'a+?',
  'a{2,1}',
  'a{201}',
  '\\D+a\\D+a\\D+a\\D+a\\D+a$',
  '[^\\s]+a[^\\s]+a[^\\s]+a[^\\s]+a$',
  '[^\\S]+a[^\\S]+a$',
  '[^\\D]+a$',
  '\\W+a\\W+a$',
  '\\S+a\\S+a$',
  '[^a]+a[^a]+a$',
  '\\p{L}+a',
  '\\bfoo\\b',
  '\\x41+a',
  '\\u0041+a',
];

const S04_SAFE_CASES: Array<[string, string, boolean]> = [
  ['^[a-z-]+$', 'abc-def', true],
  ['^[a-z-]+$', 'ABC', false],
  ['^\\d+\\.\\d+\\.\\d+$', '1.2.3', true],
  ['^[A-Za-z0-9._-]{1,64}$', 'a'.repeat(64), true],
  ['^https?://', ['https', '://x'].join(''), true],
  ['^https?://', ['http', '://x'].join(''), true],
  ['^\\s+$', ' \t', true],
  ['^\\w+$', 'a_1', true],
  ['[\\d\\s]+a', '1 a', true],
];

test('S-04 安全正则子集：歧义分支/嵌套量词/下近似转义拒绝且快速返回', () => {
  for (const pattern of S04_ADVERSARIAL_PATTERNS) {
    assert.equal(isSafeConfigPattern(pattern), false, pattern);
    const started = Date.now();
    assert.equal(configPatternMatches(pattern, 'a'.repeat(1000)), false, pattern);
    assert.ok(Date.now() - started < 100, pattern);
  }
  assert.equal(isSafeConfigPattern('a'.repeat(201)), false);
  for (const [pattern, value, expected] of S04_SAFE_CASES) {
    assert.equal(isSafeConfigPattern(pattern), true, pattern);
    assert.equal(configPatternMatches(pattern, value), expected, `${pattern} ~ ${value}`);
  }
  for (const bad of ['\\D', '\\W', '\\S', '[^a]', '[^\\s]', '[\\d-a]', '[]', '[z-a]']) {
    assert.equal(isSafeConfigPattern(bad), false, bad);
  }
  // B-01d：`.` 结构重叠集合必须排除 LS/PS（U+2028/U+2029），不再误包含 U+2029。
  const ls = String.fromCharCode(0x2028);
  const ps = String.fromCharCode(0x2029);
  assert.equal(isSafeConfigPattern(`[${ps}]+.`), true);
  assert.equal(isSafeConfigPattern(`[${ls}]+.`), true);
  assert.equal(configPatternMatches(`[${ps}]+.`, `${ps}a`), true);
});

test('S-04/S-11 manifest 拒绝对抗 pattern 与 password 默认值', async (t) => {
  const ctx = await createPluginHostContext(t);
  const badPattern = baseManifest({
    id: 'zz-bad-pattern',
    configSchema: [{ key: 'x', label: 'X', type: 'string', pattern: '(a|aa)+$' }],
  });
  const r1 = await previewUpload(ctx, filesToZip(pluginFiles({ manifest: badPattern })));
  assert.equal(r1.statusCode, 422, r1.payload);
  const f1 = errorOf(r1).fieldErrors as Array<{ path: string; message: string }>;
  assert.ok(f1.some((item) => /pattern/.test(item.message)));

  const badDefault = baseManifest({
    id: 'zz-pw-default',
    configSchema: [{ key: 'token', label: '令牌', type: 'password', default: 'PLAINTEXT-PW' }],
  });
  const r2 = await previewUpload(ctx, filesToZip(pluginFiles({ manifest: badDefault })));
  assert.equal(r2.statusCode, 422, r2.payload);
  assert.equal(r2.payload.includes('PLAINTEXT-PW'), false);
  const f2 = errorOf(r2).fieldErrors as Array<{ path: string; message: string }>;
  assert.ok(f2.some((item) => /默认值/.test(item.message)));

  const ok = baseManifest({
    id: 'zz-pw-ok',
    configSchema: [{ key: 'token', label: '令牌', type: 'password' }],
  });
  const r3 = await previewUpload(ctx, filesToZip(pluginFiles({ manifest: ok })));
  assert.equal(r3.statusCode, 200, r3.payload);
  assert.equal(r3.payload.includes('default'), false);
});

function gitAcceptFetch(accepts: string[], hangSecond = false) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers || {}) as Record<string, string>;
    accepts.push(String(headers.accept || ''));
    if (String(headers.accept || '').includes('application/x-gzip')) {
      return new Response('Must accept application/json', { status: 415 });
    }
    if (url.includes('/tarball/')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://codeload.github.com/example/plugin-repo/tar.gz/abc' },
      });
    }
    if (url.startsWith('https://codeload.github.com/')) {
      if (hangSecond) return new Response(new ReadableStream({ start() {} }), { status: 200 });
      return new Response(new Uint8Array(Buffer.from('ARCHIVE-DATA')), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
}

test('F5/S-09 Git 归档下载 Accept 头与重定向真实语义', async () => {
  const source = parseGitSource({ repoUrl: 'https://github.com/example/plugin-repo' });
  const commit = 'a'.repeat(40);
  const accepts: string[] = [];
  const bytes = await downloadGitArchive(source, commit, gitAcceptFetch(accepts), {
    timeoutMs: 1000,
  });
  assert.equal(bytes.toString('utf8'), 'ARCHIVE-DATA');
  assert.deepEqual(accepts, ['*/*', '*/*']);
  const failing = async (_url: string, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers || {}) as Record<string, string>;
    return String(headers.accept || '').includes('application/x-gzip')
      ? new Response('Must accept application/json', { status: 415 })
      : new Response(new Uint8Array(Buffer.from('ok')), { status: 200 });
  };
  const ok = await downloadGitArchive(source, commit, failing, { timeoutMs: 1000 });
  assert.equal(ok.toString('utf8'), 'ok');
});

test('F5/S-09 Git 慢响应体中止：超时覆盖到正文读取与重定向后续跳', async () => {
  const source = parseGitSource({ repoUrl: 'https://github.com/example/plugin-repo' });
  const commit = 'a'.repeat(40);
  const hanging = new ReadableStream({ start() {} });
  const slowFetch = async (): Promise<Response> => new Response(hanging, { status: 200 });
  const started = Date.now();
  await assert.rejects(
    () => downloadGitArchive(source, commit, slowFetch, { timeoutMs: 80 }),
    (err: unknown) => (err as { extra?: { code?: string } })?.extra?.code === 'download_failed',
  );
  assert.ok(Date.now() - started < 1500);
  const started2 = Date.now();
  await assert.rejects(
    () => downloadGitArchive(source, commit, gitAcceptFetch([], true), { timeoutMs: 80 }),
    (err: unknown) => (err as { extra?: { code?: string } })?.extra?.code === 'download_failed',
  );
  assert.ok(Date.now() - started2 < 1500);
});

async function installUiPluginForApi(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  id: string,
): Promise<string> {
  const manifest = uiManifest({ id });
  assert.equal((await installUpload(ctx, filesToZip(pluginFiles({ manifest })))).statusCode, 201);
  const res = await ctx.request('GET', `/api/v1/extensions/plugins/${id}/ui-token`);
  assert.equal(res.statusCode, 200, res.payload);
  return String(dataOf(res).token);
}

test('S-05/Q-8 plugin-api 错误响应 CORS、PAT 无效与 plugin-ui 404 安全头', async (t) => {
  const ctx = await createPluginHostContext(t);
  const token = await installUiPluginForApi(ctx, 'zz-api-sec');
  const nullErr = await ctx.request('GET', '/plugin-api/zz-api-sec/echo', {
    noCookie: true,
    headers: { origin: 'null' },
    remoteAddress: '198.51.100.200',
  });
  assert.equal(nullErr.statusCode, 401, nullErr.payload);
  assert.equal(nullErr.headers['access-control-allow-origin'], 'null');
  assert.equal(nullErr.headers['access-control-allow-credentials'], undefined);
  assert.match(String(nullErr.headers['access-control-allow-headers']), /Authorization/);
  assert.equal(nullErr.headers['vary'], 'Origin');
  const evilOrigin = await ctx.request('GET', '/plugin-api/zz-api-sec/echo', {
    noCookie: true,
    headers: { origin: 'https://evil.example' },
    token,
    remoteAddress: '198.51.100.201',
  });
  assert.equal(evilOrigin.statusCode, 403, evilOrigin.payload);
  assert.equal(evilOrigin.headers['access-control-allow-origin'], undefined);
  assert.equal(evilOrigin.headers['vary'], 'Origin');
  const patLike = await ctx.request('GET', '/plugin-api/zz-api-sec/echo', {
    noCookie: true,
    token: 'pat_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    remoteAddress: '198.51.100.202',
  });
  assert.equal(patLike.statusCode, 401, patLike.payload);
  assert.equal(
    ctx
      .audit('pat.write_denied')
      .filter((row) => String(JSON.stringify(row)).includes('zz-api-sec')).length,
    0,
  );
  const unsupported = await ctx.request('POST', '/plugin-api/zz-api-sec/echo', {
    noCookie: true,
    rawPayload: 'x',
    headers: { origin: 'null', 'content-type': 'application/xml' },
    remoteAddress: '198.51.100.203',
  });
  assert.equal(unsupported.statusCode, 415, unsupported.payload);
  assert.equal(unsupported.headers['access-control-allow-origin'], 'null');
  const missingUi = await ctx.request('GET', '/plugin-ui/zz-api-sec/ui/missing.html', {
    noCookie: true,
  });
  assert.equal(missingUi.statusCode, 404);
  assert.equal(missingUi.headers['x-frame-options'], 'DENY');
  // Q-ui404：未匹配 /plugin-ui 路径与方法错误兜底同样带 XFO DENY / nosniff。
  const unmatchedUi = await ctx.request('GET', '/plugin-ui/zz-api-sec', { noCookie: true });
  assert.equal(unmatchedUi.statusCode, 404);
  assert.equal(unmatchedUi.headers['x-frame-options'], 'DENY');
  assert.equal(unmatchedUi.headers['x-content-type-options'], 'nosniff');
  const wrongMethodUi = await ctx.request('POST', '/plugin-ui/zz-api-sec/index.html', {
    noCookie: true,
  });
  assert.ok([404, 405].includes(wrongMethodUi.statusCode));
  assert.equal(wrongMethodUi.headers['x-frame-options'], 'DENY');
});

test('S-05 匿名/错误 token 洪泛：拒绝审计限频且触发 IP 限流', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installUiPluginForApi(ctx, 'zz-api-flood');
  let firstStatus = 0;
  let saw429 = false;
  for (let i = 0; i < 140; i += 1) {
    const res = await ctx.request('GET', '/plugin-api/zz-api-flood/echo', {
      noCookie: true,
      token: `bad-${i}`,
      remoteAddress: '198.51.100.250',
    });
    if (i === 0) firstStatus = res.statusCode;
    if (res.statusCode === 429) saw429 = true;
  }
  assert.equal(firstStatus, 401);
  assert.equal(saw429, true);
  const denied = ctx.audit('plugin_host.api_denied');
  const invalidTokenRows = denied.filter(
    (row) => (row.detail as JsonRecord).reason === 'invalid_token',
  );
  assert.ok(invalidTokenRows.length <= 2, `audit rows=${invalidTokenRows.length}`);
  assert.equal(JSON.stringify(denied.map((row) => row.detail)).includes('bad-'), false);
});

function makeUnknownMethodHarness(ctx: Awaited<ReturnType<typeof createPluginHostContext>>) {
  const audits: JsonRecord[] = [];
  const audit = createPluginHostAuditLogger({
    auditWriter: { write: (entry) => audits.push(entry as JsonRecord) },
    clock: ctx.clock.now,
  });
  const hostCtx = {
    db: ctx.db,
    dataDir: ctx.dataDir,
    clock: ctx.clock.now,
    audit,
    logManager: { write: () => true },
    getStoredConfig: () => ({ values: {}, secrets: {} }),
    httpClient: { request: async () => ({ status: 200 }) },
    notify: null,
    rateBuckets: new Map(),
    auditThrottle: new Map(),
    httpInflight: new Map(),
  } as unknown as HostApiContext;
  const identity = {
    id: 'zz-unknown-flood',
    version: '1.0.0',
    permissions: { network: [], allowPrivateNetwork: false, hostApi: [], publicHttp: false },
  };
  return { hostCtx, identity, audits };
}

test('S-06 未知方法审计放大与节流表上限；ipc 方法字符集校验', async (t) => {
  const ctx = await createPluginHostContext(t);
  const { hostCtx, identity, audits } = makeUnknownMethodHarness(ctx);
  for (const bad of ['Bad.Method', 'a b', 'a/b', '']) {
    await assert.rejects(
      () => dispatchHostApi(hostCtx, identity, bad, {}),
      (err: unknown) => (err as { extra?: { code?: string } })?.extra?.code === 'permission_denied',
    );
  }
  const audit2 = audits.filter((row) => row.action === 'plugin_host.api_denied');
  assert.equal(audit2.length, 1);
  assert.equal(audit2[0].detail.method, 'unknown');
  assert.equal(audit2[0].detail.reason, 'invalid_method');
  let rateLimited = 0;
  for (let i = 0; i < 150; i += 1) {
    try {
      await dispatchHostApi(hostCtx, identity, `raw.evil${i}`, {});
    } catch (err) {
      if ((err as { status?: number }).status === 429) rateLimited += 1;
    }
  }
  assert.ok(rateLimited > 0, 'unknown method flood should hit per-plugin rate limit');
  const denied = audits.filter((row) => row.action === 'plugin_host.api_denied');
  assert.equal(denied.length, 1);
  assert.equal(denied[0].detail.method, 'unknown');
  assert.ok(JSON.stringify(denied[0]).includes('evil') === false);
  assert.equal(validateHostCall({ id: 'c1', method: 'Bad.Method', params: {} }), 'bad method');
  assert.equal(validateHostCall({ id: 'c1', method: 'a b', params: {} }), 'bad method');
  assert.equal(
    validateHostCall({ id: 'c1', method: 'subscriptions.triggerSync', params: {} }),
    null,
  );
  const throttle = hostCtx.auditThrottle as Map<string, number>;
  for (let i = 0; i < 3000; i += 1) throttle.set(`old-${i}`, 0);
  ctx.clock.advance(60_001);
  await assert.rejects(() => dispatchHostApi(hostCtx, identity, 'raw.again', {}));
  assert.ok(throttle.size <= 2001, `throttle size=${throttle.size}`);
});

function makeChildHostCtx(responses: JsonRecord[], onHostCall: () => Promise<unknown>) {
  const child = {
    connected: true,
    send: (message: JsonRecord) => {
      responses.push(message);
      return true;
    },
    on: () => undefined,
    kill: () => true,
  };
  return {
    options: { onHostCall },
    state: {
      child,
      pendingHost: new Map(),
      pendingCalls: new Map(),
      pendingChunks: new Map(),
      timer: null,
      rssTimer: null,
      closeWaiters: [],
      stopping: false,
      exited: false,
      startedAt: 0,
      readyResolved: true,
      resolveReady: null,
      rejectReady: null,
      exitReason: null,
    },
    ready: Promise.resolve(),
    sawReady: true,
    seq: 1,
    exitNotified: false,
    seenHostIds: new Set<string>(),
    runner: '',
  } as never;
}

test('S-10 宿主原生异常不向插件透传路径/SQL，仅白名单安全类别与固定文案', async () => {
  const responses: JsonRecord[] = [];
  handleHostCall(
    makeChildHostCtx(responses, async () => {
      throw new Error('/srv/host/subdeck.db SQLITE_CONSTRAINT: UNIQUE failed');
    }),
    { id: 'c1', method: 'config.get', params: {} },
  );
  await new Promise((resolve) => setImmediate(resolve));
  const first = responses[0] as { ok: boolean; error: { code: string; message: string } };
  assert.equal(first.ok, false);
  assert.equal(first.error.code, 'internal');
  assert.equal(first.error.message, '服务暂时不可用');
  assert.equal(JSON.stringify(first).includes('/srv/host'), false);
  assert.equal(JSON.stringify(first).includes('SQLITE'), false);
});

test('S-10 白名单领域错误透传安全类别与固定文案，不回显原始 message', async () => {
  const responses: JsonRecord[] = [];
  const { pluginError } = await import('../src/modules/plugin-host/errors.js');
  handleHostCall(
    makeChildHostCtx(responses, async () => {
      throw pluginError('not_found', { message: 'secret /srv/host/internal' });
    }),
    { id: 'c2', method: 'storage.kv.get', params: {} },
  );
  await new Promise((resolve) => setImmediate(resolve));
  const second = responses[0] as { ok: boolean; error: { code: string; message: string } };
  assert.equal(second.ok, false);
  assert.equal(second.error.code, 'not_found');
  assert.equal(second.error.message, '对象不存在');
  assert.equal(JSON.stringify(second).includes('/srv/host'), false);
});

test('S-12 输出洪泛：超限 chunk 在解码/清洗前丢弃，单 chunk 行数受限且宿主快速返回', async (t) => {
  const host = await createPluginHostContext(t);
  const manager = createLogManager({ dataDir: host.dataDir, clock: host.clock.now });
  const id = 'zz-flood';
  const huge = Buffer.alloc(2 * 1024 * 1024 + 64, 0x61);
  const started = Date.now();
  for (let i = 0; i < 200; i += 1) manager.feed(id, 'stdout', huge, []);
  assert.ok(Date.now() - started < 500, 'over-limit chunks must be dropped cheaply');
  assert.equal(manager.logBytes(id), 0);

  const manyLines = Buffer.from(`${'x\n'.repeat(200_000)}`);
  const started2 = Date.now();
  for (let i = 0; i < 20; i += 1) manager.feed('zz-flood2', 'stdout', manyLines, []);
  assert.ok(Date.now() - started2 < 1500, 'single chunk line flood must be bounded');
  const entries = manager.query('zz-flood2', { limit: 1000 });
  assert.ok(entries.length <= 20 * 128);
  assert.ok(manager.logBytes('zz-flood2') <= 2 * 1024 * 1024 + 4096);
  void fs;
  void os;
  void path;
});

test('S-13 日志目录/文件防符号链接：读写轮转不跟随、不删除外部目标、超限文件不整读', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-log-sym-'));
  const dataDir = path.join(root, 'data');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(dataDir, 'plugins-data', 'zz-log-sym'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(outside, { recursive: true, mode: 0o700 });
  const outsideLog = path.join(outside, 'plugin.log');
  fs.writeFileSync(outsideLog, 'OUTSIDE-SECRET\n');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logsPath = path.join(dataDir, 'plugins-data', 'zz-log-sym', 'logs');
  fs.symlinkSync(outside, logsPath);
  const manager = createLogManager({ dataDir, clock: () => 1_700_000_000_000 });
  assert.throws(() => queryLogs(dataDir, 'zz-log-sym', {}));
  assert.throws(() => readLogDownload(dataDir, 'zz-log-sym'));
  assert.equal(manager.write('zz-log-sym', 'info', 'stdout', 'line'), false);
  assert.throws(() => rotateIfNeeded(dataDir, 'zz-log-sym', 1024 * 1024, () => 1_700_000_000_000));
  trimLogDirectory(dataDir, 'zz-log-sym', () => 1_700_000_000_000);
  assert.equal(fs.readFileSync(outsideLog, 'utf8'), 'OUTSIDE-SECRET\n');

  fs.unlinkSync(logsPath);
  fs.mkdirSync(logsPath, { mode: 0o700 });
  const fileLink = path.join(logsPath, 'plugin.log');
  fs.symlinkSync(outsideLog, fileLink);
  assert.deepEqual(queryLogs(dataDir, 'zz-log-sym', {}), []);
  assert.equal(readLogDownload(dataDir, 'zz-log-sym').toString('utf8'), '');
  rotateIfNeeded(dataDir, 'zz-log-sym', 1024 * 1024, () => 1_700_000_000_000);
  assert.equal(fs.readFileSync(outsideLog, 'utf8'), 'OUTSIDE-SECRET\n');
  assert.equal(fs.existsSync(fileLink), false);
  assert.equal(manager.write('zz-log-sym', 'info', 'stdout', 'after-rotation'), true);
  assert.equal(fs.readFileSync(outsideLog, 'utf8'), 'OUTSIDE-SECRET\n');
  const big = path.join(logsPath, 'plugin.log');
  fs.writeFileSync(big, 'a');
  fs.truncateSync(big, 6 * 1024 * 1024);
  t.after(() => {
    try {
      fs.chmodSync(big, 0o600);
    } catch {
      /* ignore */
    }
  });
  assert.throws(() => readLogDownload(dataDir, 'zz-log-sym'));
});

const S15_RAW = {
  name: 'zz-sub-a',
  displayName: '显示名',
  remark: '备注',
  tag: ['标签'],
  source: 'remote',
  url: 'https://sub.example.test:8443/path?q=1',
  content: 'SECRET-CONTENT-SENTINEL',
  ua: 'SECRET-UA-SENTINEL',
  subUserinfo: 'SECRET-USERINFO-SENTINEL',
  process: [{ type: 'script', args: ['SECRET-PROCESS-SENTINEL'] }],
  noCache: true,
  noFlow: false,
  mergeSources: '',
};

function assertS15Projection(): void {
  const view = projectSubscription(S15_RAW, true, {
    gen: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  assert.deepEqual(Object.keys(view).sort(), [
    'displayName',
    'enabled',
    'host',
    'id',
    'mergeSources',
    'name',
    'noCache',
    'noFlow',
    'processCount',
    'remark',
    'revision',
    'source',
    'tag',
    'updatedAt',
    'urlCount',
  ]);
  assert.match(view.id, /^sub_[A-Za-z0-9_-]{43}$/);
  assert.equal(view.host, 'sub.example.test');
  assert.equal(view.urlCount, 1);
  assert.equal(view.processCount, 1);
  assert.match(view.revision, /^rev_[A-Za-z0-9_-]{43}$/);
  const text = JSON.stringify(view);
  for (const sentinel of [
    'SECRET-CONTENT-SENTINEL',
    'SECRET-UA-SENTINEL',
    'SECRET-USERINFO-SENTINEL',
    'SECRET-PROCESS-SENTINEL',
    '/path',
    'q=1',
    '8443',
  ]) {
    assert.equal(text.includes(sentinel), false, `projection leaked ${sentinel}`);
  }
  const credential = projectSubscription(
    { name: 'zz-sub-b', source: 'remote', url: 'https://user:pass@sub.example.test/x' },
    true,
    { gen: 0, updatedAt: null },
  );
  assert.equal(credential.host, '');
  assert.equal(JSON.stringify(credential).includes('pass'), false);
}

function assertS15RevisionStability(): void {
  const original = Math.random;
  Math.random = () => {
    throw new Error('Math.random must not be used');
  };
  try {
    assert.equal(
      subscriptionRevision(S15_RAW, true, 1),
      subscriptionRevision({ ...S15_RAW }, true, 1),
    );
    assert.notEqual(
      subscriptionRevision(S15_RAW, true, 1),
      subscriptionRevision(S15_RAW, true, 2),
      '删除重建代次变化必改 revision',
    );
    assert.notEqual(
      subscriptionRevision(S15_RAW, true, 1),
      subscriptionRevision({ ...S15_RAW, displayName: '新显示名' }, true, 1),
    );
  } finally {
    Math.random = original;
  }
}

test('S-15 宿主订阅投影正向白名单、revision 不透明且不含内容/凭据/原文', async (t) => {
  const ctx = await createPluginHostContext(t);
  assertS15Projection();
  assertS15RevisionStability();
  const aggregates = ctx.db.prepare('SELECT COUNT(*) AS n FROM aggregates').get() as {
    n: number;
  };
  assert.equal(Number(aggregates.n), 0);
});

function paxRecord(key: string, value: string): Buffer {
  const suffix = Buffer.from(` ${key}=${value}\n`, 'utf8');
  let length = suffix.length + 1;
  while (String(length).length + suffix.length !== length) {
    length = String(length).length + suffix.length;
  }
  return Buffer.concat([Buffer.from(String(length), 'ascii'), suffix]);
}

function paxGoodHeader() {
  return {
    name: 'pax_global_header',
    type: 'g' as const,
    data: Buffer.concat([paxRecord('comment', 'a'.repeat(40))]),
  };
}

function paxRegularFiles(manifest: Record<string, unknown>) {
  return Object.entries(pluginFiles({ manifest })).map(([name, data]) => ({
    name,
    data,
    type: '0' as const,
  }));
}

function paxBadCasesA(
  regular: ReturnType<typeof paxRegularFiles>,
  goodPax: ReturnType<typeof paxGoodHeader>,
): Array<[string, Buffer]> {
  return [
    [
      'path 覆盖键',
      buildTarGz([
        { name: 'pax_global_header', type: 'g', data: paxRecord('path', '../escape') },
        ...regular,
      ]),
    ],
    [
      'linkpath 覆盖键',
      buildTarGz([
        { name: 'pax_global_header', type: 'g', data: paxRecord('linkpath', '/etc/passwd') },
        ...regular,
      ]),
    ],
    [
      '伪造长度',
      buildTarGz([
        { name: 'pax_global_header', type: 'g', data: Buffer.from('99 comment=abc\n') },
        ...regular,
      ]),
    ],
    [
      '截断记录',
      buildTarGz([
        { name: 'pax_global_header', type: 'g', data: Buffer.from('10 comment=abc\n') },
        ...regular,
      ]),
    ],
    [
      '前导零长度',
      buildTarGz([
        {
          name: 'pax_global_header',
          type: 'g',
          data: Buffer.from(`052 comment=${'a'.repeat(40)}\n`),
        },
        ...regular,
      ]),
    ],
    [
      'PAX 头超限',
      buildTarGz([
        { name: 'pax_global_header', type: 'g', data: Buffer.alloc(16 * 1024 + 1, 0x61) },
        ...regular,
      ]),
    ],
    ['PAX 头数量超限', buildTarGz([goodPax, goodPax, goodPax, goodPax, goodPax, ...regular])],
  ];
}

function paxBadCasesB(
  regular: ReturnType<typeof paxRegularFiles>,
  goodPax: ReturnType<typeof paxGoodHeader>,
): Array<[string, Buffer]> {
  return [
    [
      'PAX 扩展头拒绝',
      buildTarGz([{ name: 'PaxHeader', type: 'x', data: paxRecord('comment', 'x') }, ...regular]),
    ],
    [
      'PAX 后仍拒绝符号链接',
      buildTarGz([goodPax, ...regular, { name: 'link', type: '2', linkname: '/etc/passwd' }]),
    ],
  ];
}

function paxGitFetch(archiveRef: { value: Buffer }) {
  return async (url: string): Promise<Response> => {
    if (url === 'https://api.github.com/repos/example/plugin-repo') {
      return new Response(JSON.stringify({ default_branch: 'main' }), { status: 200 });
    }
    if (url.endsWith('/commits/main')) {
      return new Response(JSON.stringify({ sha: 'a'.repeat(40) }), { status: 200 });
    }
    if (url.endsWith('/branches/main')) {
      return new Response(JSON.stringify({ name: 'main' }), { status: 200 });
    }
    if (url.includes('/tarball/')) {
      return new Response(new Uint8Array(archiveRef.value), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
}

test('B1 GitHub PAX 全局头：真实形态安全跳过并进入 manifest 校验', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-pax' });
  const regular = paxRegularFiles(manifest);
  const goodPax = paxGoodHeader();
  const ok = await previewZipFresh(ctx, buildTarGz([goodPax, ...regular]), 'plugin.tar.gz');
  assert.equal(ok.statusCode, 200, ok.payload);
  const archiveRef = {
    value: buildTarGz([goodPax, { name: 'repo-main/README.md', data: '# no manifest', type: '0' }]),
  };
  const gitCtx = await createPluginHostContext(t, { gitFetchImpl: paxGitFetch(archiveRef) });
  const missing = await gitCtx.request('POST', '/api/v1/extensions/plugins/preview', {
    body: { sourceKind: 'git', repoUrl: 'https://github.com/example/plugin-repo' },
    remoteAddress: '198.51.100.230',
  });
  assert.equal(missing.statusCode, 422, missing.payload);
  assert.equal(errorOf(missing).code, 'manifest_invalid');
  archiveRef.value = buildTarGz([
    goodPax,
    ...regular.map((entry) => ({ ...entry, name: `repo-main/${entry.name}` })),
  ]);
  const gitOk = await gitCtx.request('POST', '/api/v1/extensions/plugins/preview', {
    body: { sourceKind: 'git', repoUrl: 'https://github.com/example/plugin-repo' },
    remoteAddress: '198.51.100.231',
  });
  assert.equal(gitOk.statusCode, 200, gitOk.payload);
});

test('B1 恶意/扩展 PAX 全局头与链接/超限仍拒绝且无副作用', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-pax-bad' });
  const regular = paxRegularFiles(manifest);
  const goodPax = paxGoodHeader();
  const badCases = [...paxBadCasesA(regular, goodPax), ...paxBadCasesB(regular, goodPax)];
  for (const [label, archive] of badCases) {
    const res = await previewZipFresh(ctx, archive, 'plugin.tar.gz');
    assert.equal(res.statusCode, 422, `${label}: ${res.payload}`);
    assert.equal(errorOf(res).code, 'invalid_package', label);
  }
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins')), false);
});

test('N-08 tar 目录条目计入总条目上限：目录炸弹拒绝且无副作用', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-dir-bomb' });
  const regular = paxRegularFiles(manifest);
  const dirs = Array.from({ length: 1999 }, (_, index) => ({
    name: `dirs/d${index}`,
    type: '5' as const,
  }));
  const bomb = await previewZipFresh(ctx, buildTarGz([...regular, ...dirs]), 'plugin.tar.gz');
  assert.equal(bomb.statusCode, 422, bomb.payload);
  assert.equal(errorOf(bomb).code, 'invalid_package');
  assert.match(String(errorOf(bomb).message), /数量超限/);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins')), false);
  // 边界：2 个文件 + 1998 个目录 = 2000 总条目仍允许解析。
  const boundaryDirs = dirs.slice(0, 1998);
  const ok = await previewZipFresh(ctx, buildTarGz([...regular, ...boundaryDirs]), 'plugin.tar.gz');
  assert.equal(ok.statusCode, 200, ok.payload);
});

function patternManifest(pattern: string): Record<string, unknown> {
  return baseManifest({
    id: 'zz-pattern-bad',
    configSchema: [{ key: 'v', label: 'V', type: 'string', pattern }],
  });
}

test('B2 S-04 对抗 pattern：manifest 校验与匹配快速拒绝，允许安全子集', () => {
  const patterns = [
    '(a+){200}b',
    '(a?)+$',
    '([A-Za-z0-9+/=]+){200}~',
    '((a+){2}){200}b',
    '(a+)?(a+)?(a+)?(a+)?(a+)?b',
    '\\D+a\\D+a\\D+a\\D+a\\D+a$',
    '[^\\s]+a[^\\s]+a[^\\s]+a[^\\s]+a$',
    '[^\\S]+a[^\\S]+a$',
    '[^\\D]+a$',
    '\\W+a\\W+a$',
    '\\S+a\\S+a$',
  ];
  const longInput = `${'a'.repeat(999)}0`;
  for (const pattern of patterns) {
    const started = Date.now();
    const result = validateManifest(patternManifest(pattern), { currentVersion: APP_VERSION });
    assert.equal(result.ok, false, pattern);
    assert.ok(Date.now() - started < 100, `${pattern} manifest validation slow`);
    const matchStarted = Date.now();
    assert.equal(configPatternMatches(pattern, 'a'.repeat(1000)), false, pattern);
    assert.equal(configPatternMatches(pattern, longInput), false, pattern);
    assert.ok(Date.now() - matchStarted < 100, `${pattern} match slow`);
  }
  assert.equal(isSafeConfigPattern('^[a-z]+-[a-z]+$'), true);
  assert.equal(isSafeConfigPattern('^\\d{4}-\\d{2}-\\d{2}$'), true);
  assert.equal(isSafeConfigPattern('(\\d{4})'), false);
  assert.equal(configPatternMatches('^[a-z]+-[a-z]+$', 'abc-def'), true);
});

test('B2 S-04 对抗 pattern：HTTP manifest 预览 422', async (t) => {
  const ctx = await createPluginHostContext(t);
  for (const pattern of [
    '(a+){200}b',
    '(a?)+$',
    '([A-Za-z0-9+/=]+){200}~',
    '\\D+a\\D+a\\D+a\\D+a\\D+a$',
    '[^\\s]+a[^\\s]+a$',
    '[^\\S]+a$',
  ]) {
    const res = await previewZipFresh(
      ctx,
      filesToZip(pluginFiles({ manifest: patternManifest(pattern) })),
    );
    assert.equal(res.statusCode, 422, `${pattern}: ${res.payload}`);
    assert.equal(errorOf(res).code, 'manifest_invalid', pattern);
  }
});

function translatedAddresses() {
  return {
    meta: ['', '', 'ffff', '0', 'a9fe', 'a9fe'].join(':'),
    metaExpanded: ['0', '0', '0', '0', 'ffff', '0', 'a9fe', 'a9fe'].join(':'),
    loop: ['', '', 'ffff', '0', '7f00', '1'].join(':'),
  };
}

test('B3 IPv4-translated 等异形 IPv6：lookup 元数据始终拒绝、回环按策略', async () => {
  const { createPluginHttpClient: createClient } =
    await import('../src/modules/plugin-host/outbound-client.js');
  const { meta, metaExpanded, loop } = translatedAddresses();
  let fetchCalls = 0;
  const denied = async (address: string, allowPrivateNetwork: boolean) => {
    const client = createClient({
      lookup: async () => [{ address, family: 6 }],
      fetchPinned: async () => {
        fetchCalls += 1;
        return new Response('leaked');
      },
    });
    await assert.rejects(
      () =>
        client.request(
          { network: ['*'], allowPrivateNetwork, publicHttp: false, hostApi: ['http.request'] },
          { url: 'https://meta.example/' },
        ),
      (err: unknown) => (err as { extra?: { code?: string } })?.extra?.code === 'network_denied',
      `${address} allow=${allowPrivateNetwork}`,
    );
  };
  for (const address of [meta, metaExpanded]) {
    await denied(address, false);
    await denied(address, true);
  }
  await denied(loop, false);
  assert.equal(fetchCalls, 0);
  const allowed = await createClient({
    lookup: async () => [{ address: loop, family: 6 }],
    fetchPinned: async () => new Response('ok'),
  }).request(
    { network: ['*'], allowPrivateNetwork: true, hostApi: ['http.request'], publicHttp: false },
    { url: 'https://loop.example/' },
  );
  assert.equal(allowed.status, 200);
});

test('B3 IPv4-translated URL 字面量：元数据/回环按策略一致拒绝或放行', async () => {
  const { createPluginHttpClient: createClient } =
    await import('../src/modules/plugin-host/outbound-client.js');
  const { meta, metaExpanded, loop } = translatedAddresses();
  let literalFetchCalls = 0;
  const literal = createClient({
    lookup: async () => [],
    fetchPinned: async () => {
      literalFetchCalls += 1;
      return new Response('ok');
    },
  });
  const cases: Array<[string, boolean]> = [
    [loop, false],
    [meta, false],
    [meta, true],
    [metaExpanded, true],
  ];
  for (const [address, allowPrivateNetwork] of cases) {
    await assert.rejects(
      () =>
        literal.request(
          { network: ['*'], allowPrivateNetwork, publicHttp: false, hostApi: ['http.request'] },
          { url: `https://[${address}]/` },
        ),
      (err: unknown) => (err as { extra?: { code?: string } })?.extra?.code === 'network_denied',
      `${address} literal allow=${allowPrivateNetwork}`,
    );
  }
  assert.equal(literalFetchCalls, 0);
  const literalAllowed = await literal.request(
    { network: ['*'], allowPrivateNetwork: true, hostApi: ['http.request'], publicHttp: false },
    { url: `https://[${loop}]/` },
  );
  assert.equal(literalAllowed.status, 200);
  assert.equal(literalFetchCalls, 1);
});

test('N-05r NAT64 RFC 6052 /48 与未知 /32 前缀：元数据始终拒绝、私网按策略', async () => {
  const meta48 = '64:ff9b:1:a9fe:a9:fe00::';
  const meta48Groups = parseIpv6(meta48);
  assert.ok(meta48Groups);
  assert.equal(isKnownNat64Prefix(meta48Groups), true);
  assert.ok(extractEmbeddedIpv4(meta48Groups).includes('169.254.169.254'));
  assert.equal(isPrivateIp(meta48), true);
  const loop48 = '64:ff9b:1:7f00:0:100::';
  const loop48Groups = parseIpv6(loop48);
  assert.ok(loop48Groups);
  assert.ok(extractEmbeddedIpv4(loop48Groups).includes('127.0.0.1'));
  const unknown = '64:ff9b:0:7f00:1::';
  const unknownGroups = parseIpv6(unknown);
  assert.ok(unknownGroups);
  assert.equal(isKnownNat64Prefix(unknownGroups), false);
  assert.equal(isPrivateIp(unknown), true);

  const { createPluginHttpClient: createClient } =
    await import('../src/modules/plugin-host/outbound-client.js');
  let fetchCalls = 0;
  const policy = async (address: string, allowPrivateNetwork: boolean, ok: boolean) => {
    const client = createClient({
      lookup: async () => [{ address, family: 6 }],
      fetchPinned: async () => {
        fetchCalls += 1;
        return new Response('ok');
      },
    });
    const request = () =>
      client.request(
        { network: ['*'], allowPrivateNetwork, publicHttp: false, hostApi: ['http.request'] },
        { url: 'https://nat64.example/' },
      );
    if (ok) {
      assert.equal((await request()).status, 200, `${address} allow=${allowPrivateNetwork}`);
    } else {
      await assert.rejects(
        request,
        (err: unknown) => (err as { extra?: { code?: string } })?.extra?.code === 'network_denied',
        `${address} allow=${allowPrivateNetwork}`,
      );
    }
  };
  await policy(meta48, false, false);
  await policy(meta48, true, false);
  await policy('64:ff9b:1:6464:64:c800::', true, false);
  await policy('64:ff9b:a9fe:a9fe::', true, false);
  // 未知 64:ff9b::/32 转换前缀 fail-closed：即使 allowPrivateNetwork=true 也拒绝。
  await policy(unknown, true, false);
  await policy(loop48, false, false);
  await policy(loop48, true, true);
  assert.equal(fetchCalls, 1);
});

test('N-06 Git 重定向每跳拒绝非 443 端口', async () => {
  const source = parseGitSource({ repoUrl: 'https://github.com/example/plugin-repo' });
  const commit = 'a'.repeat(40);
  let hops = 0;
  const redirecting = async (): Promise<Response> => {
    hops += 1;
    return new Response(null, {
      status: 302,
      headers: { location: 'https://codeload.github.com:8443/example/plugin-repo/tar.gz/abc' },
    });
  };
  await assert.rejects(
    () => downloadGitArchive(source, commit, redirecting, { timeoutMs: 1000 }),
    (err: unknown) => (err as { extra?: { code?: string } })?.extra?.code === 'download_failed',
  );
  assert.equal(hops, 1);
  const apiPort = async (): Promise<Response> => {
    hops += 1;
    return new Response(null, {
      status: 302,
      headers: { location: 'https://api.github.com:444/repos/example/plugin-repo' },
    });
  };
  await assert.rejects(
    () => downloadGitArchive(source, commit, apiPort, { timeoutMs: 1000 }),
    (err: unknown) => (err as { extra?: { code?: string } })?.extra?.code === 'download_failed',
  );
  assert.equal(hops, 2);
});

test('N-03 输出洪泛/限速丢弃 chunk 不触发解密；半行 flush 合并使用最新 secrets', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-log-lazy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manager = createLogManager({
    dataDir: path.join(root, 'data'),
    clock: () => 1_700_000_000_000,
  });
  let resolverCalls = 0;
  const resolver = () => {
    resolverCalls += 1;
    return ['SECRET-LAZY-A'];
  };
  const huge = Buffer.alloc(2 * 1024 * 1024 + 1, 0x61);
  manager.feed('zz-lazy', 'stdout', huge, resolver);
  assert.equal(resolverCalls, 0, 'dropped oversized chunk must not resolve secrets');
  manager.feed('zz-lazy', 'stdout', Buffer.from('line SECRET-LAZY-A\n'), resolver);
  assert.equal(resolverCalls, 1);
  const logged = manager.query('zz-lazy', {});
  assert.equal(logged.length, 1);
  assert.ok(logged[0].message.includes('[REDACTED]'), logged[0].message);
  assert.equal(logged[0].message.includes('SECRET-LAZY-A'), false);

  manager.feed('zz-partial', 'stdout', Buffer.from('partial SECRET-NEW-B'), () => ['SECRET-OLD-A']);
  manager.flushStreams('zz-partial', ['SECRET-NEW-B']);
  const partial = manager.query('zz-partial', {}).at(-1)?.message || '';
  assert.ok(partial.includes('[REDACTED]'), partial);
  assert.equal(partial.includes('SECRET-NEW-B'), false);
  assert.equal(partial.includes('SECRET-OLD-A'), false);
});

function createSecretsHarness(
  t: { after(fn: () => unknown): unknown },
  id: string,
  initialFail = false,
) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `subdeck-sec-cache-${id}-`));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const { db } = initDb({ dataDir });
  t.after(() => db.close());
  const result = validateManifest(
    baseManifest({ id, configSchema: [{ key: 'token', label: '令牌', type: 'password' }] }),
    { currentVersion: APP_VERSION },
  );
  if (!result.ok) throw new Error('manifest should be valid');
  insertHostPlugin(db, {
    manifest: result.manifest,
    enabled: false,
    sourceKind: 'upload',
    now: '2026-01-01T00:00:00.000Z',
  });
  const warnings: string[] = [];
  const logger = {
    child: () => ({ warn: (message: string) => warnings.push(message) }),
  };
  const ctx = createBaseContext({ db, dataDir, appVersion: APP_VERSION, logger });
  const original = ctx.getConfig.bind(ctx);
  let calls = 0;
  let fail = initialFail;
  ctx.getConfig = (record) => {
    calls += 1;
    if (fail) throw new Error('decrypt failed');
    return original(record);
  };
  return { ctx, db, warnings, calls: () => calls, setFail: (value: boolean) => (fail = value) };
}

test('N-03 服务上下文缓存解密 secrets，保存、刷新与失败保留上次有效值', (t) => {
  const { ctx, db, warnings, calls, setFail } = createSecretsHarness(t, 'zz-sec-cache');
  assert.deepEqual(ctx.getSecrets('zz-sec-cache'), []);
  assert.deepEqual(ctx.getSecrets('zz-sec-cache'), []);
  assert.equal(calls(), 1);
  const record = getHostRecord(db, 'zz-sec-cache');
  assert.ok(record);
  ctx.saveConfig(record, { values: {}, secrets: { token: 'SECRET-CACHE-NEW' } });
  assert.deepEqual(ctx.getSecrets('zz-sec-cache'), ['SECRET-CACHE-NEW']);
  assert.equal(calls(), 1);
  ctx.refreshSecrets('zz-sec-cache');
  assert.deepEqual(ctx.getSecrets('zz-sec-cache'), ['SECRET-CACHE-NEW']);
  assert.equal(calls(), 2);
  // 解密失败不缓存空数组：保留上次有效值并继续尝试，恢复后刷新缓存。
  setFail(true);
  ctx.refreshSecrets('zz-sec-cache');
  assert.deepEqual(ctx.getSecrets('zz-sec-cache'), ['SECRET-CACHE-NEW']);
  assert.equal(calls(), 3);
  assert.deepEqual(ctx.getSecrets('zz-sec-cache'), ['SECRET-CACHE-NEW']);
  assert.equal(calls(), 4);
  assert.ok(
    warnings.some((item) => item.includes('插件配置解密失败')),
    `${warnings}`,
  );
  setFail(false);
  assert.deepEqual(ctx.getSecrets('zz-sec-cache'), ['SECRET-CACHE-NEW']);
  assert.equal(calls(), 5);
  // 卸载/删除配置清理缓存：删除记录后不得继续返回旧密码明文。
  ctx.clearSecrets('zz-sec-cache');
  db.prepare('DELETE FROM host_plugins WHERE id = ?').run('zz-sec-cache');
  assert.deepEqual(ctx.getSecrets('zz-sec-cache'), []);
  assert.equal(calls(), 5);
});

test('N-03r 缓存未命中且解密失败不写入空缓存，成功后重试', (t) => {
  const { ctx, db, calls, setFail } = createSecretsHarness(t, 'zz-sec-fail', true);
  assert.deepEqual(ctx.getSecrets('zz-sec-fail'), []);
  assert.equal(calls(), 1);
  assert.deepEqual(ctx.getSecrets('zz-sec-fail'), []);
  assert.equal(calls(), 2);
  setFail(false);
  ctx.saveConfig(getHostRecord(db, 'zz-sec-fail')!, {
    values: {},
    secrets: { token: 'SECRET-RECOVERED' },
  });
  assert.deepEqual(ctx.getSecrets('zz-sec-fail'), ['SECRET-RECOVERED']);
});
