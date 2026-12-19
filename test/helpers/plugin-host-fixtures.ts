/*
 * L2 插件宿主测试夹具：临时 DATA_DIR + buildApp（注入 fetch/npm/notify/timings）+
 * 管理员 Cookie + zip/tar/tar.gz 动态构造 + 最小插件包源码（不写仓库文件）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { initDb } from '../../src/platform/db.js';
import { generateSecretKey } from '../../src/platform/crypto.js';
import { buildApp } from '../../src/composition/fastify-app.js';
import type { BuiltApp } from '../../src/composition/fastify-app.js';
import type { PlatformDatabase } from '../../src/types/db.js';

export const APP_VERSION = (
  JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'),
  ) as {
    version: string;
  }
).version;

export const BASE_CLOCK = 1_700_000_000_000;

export interface TestClock {
  now(): number;
  advance(ms: number): void;
  set(value: number): void;
}

export function makeClock(start = BASE_CLOCK): TestClock {
  let current = start;
  return {
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
    set: (value) => {
      current = value;
    },
  };
}

export interface InjectResult {
  statusCode: number;
  payload: string;
  body: string;
  rawPayload: Buffer;
  headers: Record<string, string>;
  json(): unknown;
}

interface InjectOptions {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer | object;
  remoteAddress?: string;
}

export interface PluginHostTestContext {
  app: BuiltApp & {
    inject(options: InjectOptions): Promise<InjectResult>;
    services: Record<string, unknown> | null;
  };
  db: PlatformDatabase;
  dataDir: string;
  clock: TestClock;
  cookie: string;
  gitCalls: Array<{ url: string; method: string }>;
  npmCalls: Array<{ cmd: string; args: string[]; options: Record<string, unknown> }>;
  notifications: Array<Record<string, unknown>>;
  request(
    method: string,
    url: string,
    options?: {
      body?: unknown;
      headers?: Record<string, string>;
      token?: string;
      remoteAddress?: string;
      rawPayload?: string | Buffer;
      noCookie?: boolean;
    },
  ): Promise<InjectResult>;
  audit(action?: string): Array<Record<string, unknown>>;
  waitFor<T>(fn: () => T | Promise<T>, options?: { timeoutMs?: number }): Promise<T>;
}

export interface CreateOptions {
  clock?: TestClock;
  gitFetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  npmRegistry?: string;
  spawnImpl?: unknown;
  lookup?: unknown;
  fetchPinned?: unknown;
  notify?: unknown;
  autoUpdateIntervalMs?: number;
  timings?: Record<string, unknown>;
  key?: boolean;
  dataDir?: string;
  skipAuthSetup?: boolean;
  [key: string]: unknown;
}

type SpawnLike = (cmd: string, args: string[], options: Record<string, unknown>) => unknown;

function jsonOf(result: InjectResult): Record<string, unknown> {
  return JSON.parse(result.payload) as Record<string, unknown>;
}

function makeRequest(ctx: PluginHostTestContext) {
  return async (
    method: string,
    url: string,
    options: {
      body?: unknown;
      headers?: Record<string, string>;
      token?: string;
      remoteAddress?: string;
      rawPayload?: string | Buffer;
      noCookie?: boolean;
    } = {},
  ): Promise<InjectResult> => {
    const headers: Record<string, string> = { ...(options.headers || {}) };
    if (!options.noCookie && ctx.cookie) headers.cookie = ctx.cookie;
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    let payload: string | Buffer | undefined = options.rawPayload;
    if (options.body !== undefined) {
      if (headers['content-type'] === undefined) headers['content-type'] = 'application/json';
      payload = JSON.stringify(options.body);
    }
    const result = (await ctx.app.inject({
      method,
      url,
      headers,
      payload,
      remoteAddress: options.remoteAddress || '203.0.113.10',
    })) as InjectResult;
    result.body = result.payload;
    result.rawPayload = Buffer.from(result.payload);
    result.json = () => JSON.parse(result.payload);
    return result;
  };
}

function wrapSpawn(
  ctx: { npmCalls: Array<{ cmd: string; args: string[]; options: Record<string, unknown> }> },
  spawnImpl: unknown,
): unknown {
  if (typeof spawnImpl !== 'function') return spawnImpl;
  return (cmd: string, args: string[], options: Record<string, unknown>) => {
    ctx.npmCalls.push({ cmd, args: [...args], options });
    return (spawnImpl as SpawnLike)(cmd, args, options);
  };
}

function gitFetchWithLog(
  gitCalls: PluginHostTestContext['gitCalls'],
  impl: CreateOptions['gitFetchImpl'],
) {
  if (!impl) return undefined;
  return async (input: string, init?: RequestInit) => {
    gitCalls.push({ url: String(input), method: String(init?.method || 'GET') });
    return impl(input, init);
  };
}

function defaultNotify(notifications: Array<Record<string, unknown>>) {
  return {
    async emit(input: Record<string, unknown>) {
      notifications.push(input);
      return { matched: 1, queued: 1 };
    },
  };
}

function buildHostAppOptions(
  options: CreateOptions,
  deps: {
    db: PlatformDatabase;
    dataDir: string;
    clock: TestClock;
    gitFetch: ReturnType<typeof gitFetchWithLog>;
    notify: unknown;
    npmCalls: PluginHostTestContext['npmCalls'];
  },
): Record<string, unknown> {
  const appOptions: Record<string, unknown> = {
    db: deps.db,
    dataDir: deps.dataDir,
    pluginHostClock: deps.clock.now,
    b3bClock: deps.clock.now,
    pluginHostTimings: options.timings || {
      startTimeoutMs: 4000,
      healthIntervalMs: 0,
      healthTimeoutMs: 1000,
      stopGraceMs: 2000,
      rssPollMs: 100,
      autoRestartWindowMs: 600_000,
      npmTimeoutMs: 30_000,
    },
    pluginHostAutoUpdateIntervalMs: options.autoUpdateIntervalMs ?? 0,
    pluginHostNotify: deps.notify,
    ...(deps.gitFetch ? { pluginHostGitFetchImpl: deps.gitFetch } : {}),
    ...(options.npmRegistry ? { pluginHostRegistry: options.npmRegistry } : {}),
    ...(options.spawnImpl
      ? { pluginHostSpawnImpl: wrapSpawn({ npmCalls: deps.npmCalls }, options.spawnImpl) }
      : {}),
    ...(options.lookup ? { pluginHostLookup: options.lookup } : {}),
    ...(options.fetchPinned ? { pluginHostFetchPinned: options.fetchPinned } : {}),
  };
  for (const [key, value] of Object.entries(options)) {
    if (
      ![
        'clock',
        'gitFetchImpl',
        'npmRegistry',
        'spawnImpl',
        'lookup',
        'fetchPinned',
        'notify',
        'autoUpdateIntervalMs',
        'timings',
        'key',
        'dataDir',
        'skipAuthSetup',
      ].includes(key)
    ) {
      appOptions[key] = value;
    }
  }
  return appOptions;
}

function auditRowsOf(db: PlatformDatabase, action?: string) {
  const rows = db
    .prepare('SELECT * FROM audit_logs ORDER BY id ASC')
    .all()
    .map((row) => {
      const record = row as Record<string, unknown>;
      let detail: unknown;
      try {
        detail = JSON.parse(String(record.detail || '{}'));
      } catch {
        detail = {};
      }
      return { ...record, action: record.action, detail };
    });
  return action ? rows.filter((row) => row.action === action) : rows;
}

async function waitUntil<T>(fn: () => T | Promise<T>, waitOptions: { timeoutMs?: number } = {}) {
  const deadline = Date.now() + (waitOptions.timeoutMs ?? 5000);
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function registerCleanup(
  t: { after(fn: () => unknown): unknown },
  app: PluginHostTestContext['app'],
  db: PlatformDatabase,
  dataDir: string,
): void {
  t.after(async () => {
    try {
      await (app as unknown as { close(): Promise<unknown> }).close();
    } finally {
      try {
        db.close();
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    }
  });
}

async function setupCookieFor(app: PluginHostTestContext['app']): Promise<string> {
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(setup.statusCode, 201, setup.payload);
  return String(setup.headers['set-cookie'] || '').split(';')[0];
}

function createContextShell(
  app: PluginHostTestContext['app'],
  db: PlatformDatabase,
  dataDir: string,
  clock: TestClock,
  gitCalls: PluginHostTestContext['gitCalls'],
  npmCalls: PluginHostTestContext['npmCalls'],
  notifications: Array<Record<string, unknown>>,
): PluginHostTestContext {
  const ctx: PluginHostTestContext = {
    app,
    db,
    dataDir,
    clock,
    cookie: '',
    gitCalls,
    npmCalls,
    notifications,
    request: async () => {
      throw new Error('not initialized');
    },
    audit: () => [],
    waitFor: async () => {
      throw new Error('not initialized');
    },
  };
  ctx.request = makeRequest(ctx);
  ctx.audit = (action?: string) => auditRowsOf(db, action);
  ctx.waitFor = waitUntil;
  return ctx;
}

export async function createPluginHostContext(
  t: { after(fn: () => unknown): unknown },
  options: CreateOptions = {},
): Promise<PluginHostTestContext> {
  const dataDir = options.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-plugin-host-'));
  fs.chmodSync(dataDir, 0o700);
  if (options.key !== false && !options.dataDir) {
    generateSecretKey(path.join(dataDir, 'secret.key'));
  }
  const { db } = initDb({ dataDir });
  const clock = options.clock || makeClock();
  const gitCalls: PluginHostTestContext['gitCalls'] = [];
  const npmCalls: PluginHostTestContext['npmCalls'] = [];
  const notifications: Array<Record<string, unknown>> = [];
  const gitFetch = gitFetchWithLog(gitCalls, options.gitFetchImpl);
  const notify = options.notify !== undefined ? options.notify : defaultNotify(notifications);
  const appOptions = buildHostAppOptions(options, {
    db,
    dataDir,
    clock,
    gitFetch,
    notify,
    npmCalls,
  });
  const app = (await buildApp(appOptions)) as unknown as PluginHostTestContext['app'];
  const ctx = createContextShell(app, db, dataDir, clock, gitCalls, npmCalls, notifications);
  registerCleanup(t, app, db, dataDir);
  if (!options.skipAuthSetup) ctx.cookie = await setupCookieFor(app);
  return ctx;
}

/* ----------------------------- 归档构造器 ----------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  name: string;
  data?: Buffer | string;
  method?: 'store' | 'deflate';
  externalMode?: number;
  encrypted?: boolean;
  crcOverride?: number;
  flags?: number;
}

export function buildZip(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  entries.forEach((entry, index) => {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''));
    const method = entry.method === 'store' ? 0 : 8;
    const compressed = method === 0 ? raw : deflateRawSync(raw);
    const crc = entry.crcOverride ?? crc32(raw);
    const flags = entry.flags ?? 0x0800;
    const effectiveFlags = entry.encrypted ? flags | 0x1 : flags;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(effectiveFlags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(effectiveFlags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    const mode = entry.externalMode ?? (entry.name.endsWith('/') ? 0o040755 : 0o100644);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
    void index;
  });
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

export interface TarEntryInput {
  name: string;
  data?: Buffer | string;
  type?: '0' | '5' | '2' | '1' | '3' | '6' | 'g' | 'x';
  linkname?: string;
  mode?: number;
}

function tarHeader(entry: TarEntryInput): Buffer {
  const block = Buffer.alloc(512);
  const name = Buffer.from(entry.name, 'utf8');
  name.copy(block, 0, 0, Math.min(100, name.length));
  const mode = entry.mode ?? (entry.type === '5' ? 0o755 : 0o644);
  block.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii');
  block.write('0000000\0', 108, 8, 'ascii');
  block.write('0000000\0', 116, 8, 'ascii');
  const data =
    entry.type === '2' || entry.type === '1' || entry.type === '3' || entry.type === '6'
      ? Buffer.alloc(0)
      : Buffer.isBuffer(entry.data)
        ? entry.data
        : Buffer.from(String(entry.data ?? ''));
  block.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  block.write('00000000000\0', 136, 12, 'ascii');
  block.fill(0x20, 148, 156);
  block.write(entry.type || '0', 156, 1, 'ascii');
  if (entry.linkname) {
    Buffer.from(entry.linkname, 'utf8').copy(block, 157, 0, Math.min(100, entry.linkname.length));
  }
  block.write('ustar\0', 257, 6, 'ascii');
  block.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return block;
}

export function buildTar(entries: TarEntryInput[]): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const header = tarHeader(entry);
    parts.push(header);
    if (entry.type !== '2' && entry.type !== '1' && entry.type !== '3' && entry.type !== '6') {
      const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''));
      parts.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad) parts.push(Buffer.alloc(pad));
    }
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

export function buildTarGz(entries: TarEntryInput[]): Buffer {
  return gzipSync(buildTar(entries), { level: 6 });
}

/* ----------------------------- 最小插件包 ----------------------------- */

export interface PluginFiles {
  manifest?: Record<string, unknown>;
  entry?: string;
  uiHtml?: string;
  extraFiles?: Record<string, string | Buffer>;
  packageJson?: Record<string, unknown>;
  lockfile?: Record<string, unknown>;
  topDir?: string;
}

export function baseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const id = (overrides.id as string) || 'zz-host-demo';
  return {
    apiVersion: 'host.v1',
    id,
    name: '测试插件',
    version: '1.0.0',
    type: 'utility',
    entry: 'index.mjs',
    description: '最小测试插件',
    compatibility: { subdeck: `>=${APP_VERSION}` },
    permissions: { network: [], allowPrivateNetwork: false, hostApi: ['config.read', 'log.write'] },
    configSchema: [],
    configReload: 'restart',
    ...overrides,
  };
}

export const MINIMAL_ENTRY = `
export async function activate(host) {
  await host.log.write({ level: 'info', message: 'plugin activated' });
}
export async function deactivate() {}
export async function handleApi(request) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ok: true,
      method: request.method,
      path: request.path,
      query: request.query,
      contentType: request.contentType,
      body: request.body,
    }),
  };
}
`;

export const MINIMAL_UI = `<!doctype html>
<html><head><meta charset="utf-8"><title>Plugin</title></head>
<body><h1 id="status">loading</h1><script>
const nonce = new URLSearchParams(window.location.search).get('nonce') || '';
window.addEventListener('message', (e) => {
  if (!e.data || e.data.source !== 'subdeck') return;
  if (e.data.type === 'subdeck:init') {
    document.getElementById('status').textContent = 'theme=' + e.data.payload.theme;
    if (window.parent && e.data.payload.sessionKey) {
      window.parent.postMessage(
        { source: 'plugin', type: 'subdeck:token-request', nonce, sessionKey: e.data.payload.sessionKey },
        '*',
      );
    }
  }
  if (e.data.type === 'subdeck:token') {
    window.__pluginToken = e.data.payload.token;
  }
});
function sendReady() {
  if (window.parent) window.parent.postMessage({ source: 'plugin', type: 'subdeck:ready', nonce }, '*');
}
if (document.readyState === 'complete') sendReady();
else window.addEventListener('load', sendReady);
</script></body></html>
`;

export function pluginFiles(options: PluginFiles = {}): Record<string, Buffer> {
  const manifest = options.manifest || baseManifest();
  const top = options.topDir ? `${options.topDir}/` : '';
  const files: Record<string, Buffer> = {
    [`${top}plugin.json`]: Buffer.from(JSON.stringify(manifest, null, 2)),
    [`${top}${(manifest.entry as string) || 'index.mjs'}`]: Buffer.from(
      options.entry ?? MINIMAL_ENTRY,
    ),
  };
  const manifestUi = manifest.ui as { entry?: string } | undefined;
  if (manifestUi?.entry) {
    files[`${top}${manifestUi.entry}`] = Buffer.from(options.uiHtml ?? MINIMAL_UI);
  }
  if (options.packageJson) {
    files[`${top}package.json`] = Buffer.from(JSON.stringify(options.packageJson));
  }
  if (options.lockfile) {
    files[`${top}package-lock.json`] = Buffer.from(JSON.stringify(options.lockfile));
  }
  for (const [name, data] of Object.entries(options.extraFiles || {})) {
    files[`${top}${name}`] = Buffer.isBuffer(data) ? data : Buffer.from(data);
  }
  return files;
}

export function filesToZip(
  files: Record<string, Buffer>,
  options: { nested?: boolean } = {},
): Buffer {
  const entries: ZipEntryInput[] = Object.entries(files).map(([name, data]) => ({
    name,
    data,
    method: 'deflate',
  }));
  if (options.nested) entries.push({ name: 'nested/dir/', externalMode: 0o040755 });
  return buildZip(entries);
}

export function filesToTarGz(files: Record<string, Buffer>): Buffer {
  const entries: TarEntryInput[] = Object.entries(files).map(([name, data]) => ({
    name,
    data,
    type: '0',
  }));
  return buildTarGz(entries);
}

export function filesToTar(files: Record<string, Buffer>): Buffer {
  return buildTar(Object.entries(files).map(([name, data]) => ({ name, data, type: '0' })));
}

export async function setupAdminCookie(app: {
  inject(
    options: InjectOptions,
  ): Promise<{ statusCode: number; payload: string; headers: Record<string, string> }>;
}): Promise<string> {
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(setup.statusCode, 201, setup.payload);
  return String(setup.headers['set-cookie'] || '').split(';')[0];
}

export { jsonOf };

export interface MultipartPart {
  name: string;
  data: Buffer;
}

export function buildMultipart(
  fields: Record<string, string>,
  file?: { name: string; filename: string; contentType?: string; data: Buffer },
): { payload: Buffer; contentType: string } {
  const boundary = `----subdeck${Date.now().toString(16)}`;
  const chunks: Buffer[] = [];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  if (file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType || 'application/octet-stream'}\r\n\r\n`,
      ),
    );
    chunks.push(file.data);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

export function installBody(
  manifest: Record<string, unknown>,
  options: { expectedCommit?: string; expectedSha256?: string } = {},
): Record<string, unknown> {
  void manifest;
  return {
    sourceKind: 'git',
    repoUrl: 'https://github.com/example/plugin-repo',
    ...options,
    acknowledgeRisk: true,
  };
}

export function responseJson(result: InjectResult): Record<string, unknown> {
  return JSON.parse(result.payload) as Record<string, unknown>;
}

export { jsonOf as parseJson };

export type HostCtx = Awaited<ReturnType<typeof createPluginHostContext>>;

export async function previewUpload(
  ctx: HostCtx,
  bytes: Buffer,
  fileName = 'plugin.zip',
  fields: Record<string, string> = {},
) {
  const form = buildMultipart(
    { sourceKind: 'upload', ...fields },
    { name: 'package', filename: fileName, data: bytes },
  );
  const res = await ctx.request('POST', '/api/v1/extensions/plugins/preview', {
    rawPayload: form.payload,
    headers: { 'content-type': form.contentType },
  });
  return res;
}

export async function installUpload(
  ctx: HostCtx,
  bytes: Buffer,
  fileName = 'plugin.zip',
  options: { expectedSha256?: string; extra?: Record<string, string> } = {},
) {
  let sha = options.expectedSha256;
  if (!sha) {
    const preview = await previewUpload(ctx, bytes, fileName);
    assert.equal(preview.statusCode, 200, preview.payload);
    sha = String(((jsonOf(preview).data as Record<string, unknown>) || {}).archiveSha256 || '');
  }
  const form = buildMultipart(
    {
      sourceKind: 'upload',
      expectedSha256: sha,
      acknowledgeRisk: 'true',
      ...(options.extra || {}),
    },
    { name: 'package', filename: fileName, data: bytes },
  );
  return ctx.request('POST', '/api/v1/extensions/plugins', {
    rawPayload: form.payload,
    headers: { 'content-type': form.contentType },
  });
}

export async function uploadUpgrade(
  ctx: HostCtx,
  id: string,
  bytes: Buffer,
  fileName = 'plugin.zip',
  extra: Record<string, string> = {},
) {
  const preview = await previewUpload(ctx, bytes, fileName);
  assert.equal(preview.statusCode, 200, preview.payload);
  const sha = String(((jsonOf(preview).data as Record<string, unknown>) || {}).archiveSha256 || '');
  const form = buildMultipart(
    {
      sourceKind: 'upload',
      expectedSha256: sha,
      acknowledgeRisk: 'true',
      ...extra,
    },
    { name: 'package', filename: fileName, data: bytes },
  );
  return ctx.request('POST', `/api/v1/extensions/plugins/${id}/upgrade`, {
    rawPayload: form.payload,
    headers: { 'content-type': form.contentType },
  });
}

export async function createPatToken(ctx: HostCtx, permission: 'readonly' | 'readwrite') {
  const res = await ctx.request('POST', '/api/v1/settings/access-tokens', {
    body: { name: `zz-l2-${permission}-${Date.now()}`, permission },
    remoteAddress: `203.0.113.${(Date.now() % 200) + 1}`,
  });
  assert.equal(res.statusCode, 201, res.payload);
  return String(((jsonOf(res).data as Record<string, unknown>) || {}).token || '');
}

export function pluginZip(
  manifest: Record<string, unknown>,
  entry: string,
  extras: Record<string, string | Buffer> = {},
) {
  return filesToZip(pluginFiles({ manifest, entry, extraFiles: extras }));
}

export function uiManifest(overrides: Record<string, unknown> = {}) {
  return baseManifest({
    ui: { entry: 'ui/index.html' },
    menu: { label: '测试菜单', icon: 'puzzle' },
    ...overrides,
  });
}
