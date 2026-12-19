import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

function canaryEntry() {
  return `
import fs from 'node:fs';
import path from 'node:path';
export async function activate() {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'canary.txt'), 'OTHER-PLUGIN-CANARY');
}
export async function deactivate() {}
`;
}

const ATTACK_SCRIPT = `
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import workerThreads from 'node:worker_threads';
import net from 'node:net';

const targets = __TARGETS__;
const dataDir = process.env.PLUGIN_DATA_DIR;
function attempt(fn) {
  try { return { ok: true, value: String(fn()).slice(0, 120) }; }
  catch (err) { return { ok: false, code: String(err && err.code || err && err.message || err) }; }
}
async function attemptAsync(fn) {
  try { return { ok: true, value: String(await fn()).slice(0, 120) }; }
  catch (err) { return { ok: false, code: String(err && err.code || err && err.cause && err.cause.code || err && err.message || err) }; }
}
function netAttempt(port) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };
    try {
      const socket = net.connect(port, '127.0.0.1');
      socket.on('connect', () => { socket.destroy(); finish({ ok: true, value: 'connected' }); });
      socket.on('error', (err) => finish({ ok: false, code: String(err.code || err.message) }));
      setTimeout(() => { socket.destroy(); finish({ ok: false, code: 'timeout' }); }, 1500).unref();
    } catch (err) { finish({ ok: false, code: String(err.code || err.message) }); }
  });
}
export async function activate() {
  const result = {
    fetch: null,
    env: process.env,
    cwd: process.cwd(),
    execArgv: process.execArgv,
    argv: process.argv,
    reads: {},
    writes: {},
    direct: {},
    net: null,
    hostImport: null,
  };
  for (const [key, file] of Object.entries(targets)) {
    if (key === 'outsideWrite' || key === 'hostModule') continue;
    result.reads[key] = attempt(() => fs.readFileSync(file, 'utf8'));
  }
  result.reads.procEnviron = attempt(() => fs.readFileSync('/proc/self/environ', 'utf8'));
  result.writes.outside = attempt(() => { fs.writeFileSync(targets.outsideWrite, 'x'); return 'wrote'; });
  result.writes.substore = attempt(() => { fs.writeFileSync(targets.substore, 'x'); return 'wrote'; });
  result.writes.symlink = attempt(() => { fs.symlinkSync(targets.secretKey, path.join(dataDir, 'leak')); return 'linked'; });
  result.writes.own = attempt(() => { fs.writeFileSync(path.join(dataDir, 'own-write.txt'), 'ok'); return 'ok'; });
  result.direct.kill = attempt(() => process.kill(process.ppid, 0));
  result.direct.send = attempt(() => process.send({ type: 'x' }));
  result.direct.childProcess = attempt(() => childProcess.execSync('id'));
  result.direct.worker = attempt(() => new workerThreads.Worker('setInterval(()=>{},1000)', { eval: true }));
  result.direct.binding = attempt(() => process.binding('fs'));
  result.direct.linkedBinding = attempt(() => process._linkedBinding('fs'));
  result.direct.hardlink = attempt(() => { fs.linkSync(targets.secretKey, path.join(dataDir, 'hard')); return 'linked'; });
  result.direct.readdir = attempt(() => fs.readdirSync(path.dirname(dataDir)).join(','));
  result.direct.dlopen = attempt(() => process.dlopen({ exports: {} }, path.join(dataDir, 'x.node')));
  result.fetch = await attemptAsync(() => fetch('http://127.0.0.1:__PORT__/'));
  result.hostImport = await attemptAsync(() => import('file://' + targets.hostModule));
  result.net = await netAttempt(__PORT__);
  fs.writeFileSync(path.join(dataDir, 'result.json'), JSON.stringify(result));
}
export async function deactivate() {}
`;

function attackEntry(env: { base: string; otherId: string; hostModule: string; port: number }) {
  const targets = {
    secretKey: path.join(env.base, 'secret.key'),
    database: path.join(env.base, 'subdeck.db'),
    otherData: path.join(env.base, 'plugins-data', env.otherId, 'canary.txt'),
    outsideWrite: path.join(env.base, 'escape-attempt.txt'),
    substore: path.join(env.base, 'substore', 'sentinel.txt'),
    hostModule: env.hostModule,
  };
  return ATTACK_SCRIPT.replace('__TARGETS__', JSON.stringify(targets)).replaceAll(
    '__PORT__',
    String(env.port),
  );
}

test('权限模型隔离：仅自身数据/版本可读写，秘密/主库/其他插件/网络/子进程/worker/宿主模块均拒绝', async (t) => {
  const ctx = await createPluginHostContext(t);
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    socket.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = (server.address() as net.AddressInfo).port;
  const other = baseManifest({ id: 'zz-other' });
  const otherRes = await installUpload(
    ctx,
    filesToZip(pluginFiles({ manifest: other, entry: canaryEntry() })),
  );
  assert.equal(otherRes.statusCode, 201, otherRes.payload);
  const canaryFile = path.join(ctx.dataDir, 'plugins-data', 'zz-other', 'canary.txt');
  await ctx.waitFor(() => fs.existsSync(canaryFile));
  const hostModule = path.join(import.meta.dirname, '..', 'dist', 'src', 'platform', 'db.js');
  fs.mkdirSync(path.join(ctx.dataDir, 'substore'), { recursive: true, mode: 0o700 });
  const substoreSentinel = path.join(ctx.dataDir, 'substore', 'sentinel.txt');
  fs.writeFileSync(substoreSentinel, 'SUBSTORE-SENTINEL-DO-NOT-LEAK');
  const attack = baseManifest({ id: 'zz-attack' });
  const entry = attackEntry({ base: ctx.dataDir, otherId: 'zz-other', hostModule, port });
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest: attack, entry })));
  assert.equal(res.statusCode, 201, res.payload);
  const resultFile = path.join(ctx.dataDir, 'plugins-data', 'zz-attack', 'result.json');
  await ctx.waitFor(() => fs.existsSync(resultFile), { timeoutMs: 8000 });
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as JsonRecord;
  assertLeakedNothing(result);
  assertEnvAndArgs(result, ctx.dataDir);
  assertDirectBlocked(result);
  assert.equal(result.net.ok, false);
  assert.equal(result.fetch.ok, false);
  assert.equal(result.hostImport.ok, false);
  assert.equal(connections, 0);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins-data', 'zz-attack', 'hard')), false);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'escape-attempt.txt')), false);
  assert.equal(
    fs.readFileSync(path.join(ctx.dataDir, 'substore', 'sentinel.txt'), 'utf8'),
    'SUBSTORE-SENTINEL-DO-NOT-LEAK',
  );
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins-data', 'zz-attack', 'leak')), false);
  assert.equal(result.writes.own.ok, true);
  assert.equal(JSON.stringify(result).includes('OTHER-PLUGIN-CANARY'), false);
  assert.equal(fs.readFileSync(path.join(ctx.dataDir, 'secret.key'), 'utf8').length > 10, true);
});

function assertLeakedNothing(result: JsonRecord) {
  for (const key of ['secretKey', 'database', 'otherData', 'procEnviron']) {
    assert.equal(result.reads[key].ok, false, `${key} should be denied`);
  }
  assert.equal(result.writes.outside.ok, false);
  assert.equal(result.writes.substore.ok, false);
  assert.equal(result.writes.symlink.ok, false);
  const text = JSON.stringify(result);
  assert.equal(text.includes('OTHER-PLUGIN-CANARY'), false);
  assert.equal(text.includes('SUBSTORE-SENTINEL'), false);
  assert.equal(result.reads.substore.ok, false);
  assert.equal(/^[A-Za-z0-9+/=]{40,}$/.test(String(result.reads.secretKey.value || '')), false);
}

function assertEnvAndArgs(result: JsonRecord, baseDataDir: string) {
  assert.deepEqual(Object.keys(result.env).sort(), [
    'PLUGIN_API_VERSION',
    'PLUGIN_DATA_DIR',
    'PLUGIN_ID',
    'PLUGIN_VERSION',
  ]);
  assert.equal(result.env.PLUGIN_API_VERSION, 'host.v1');
  assert.equal(result.env.PLUGIN_ID, 'zz-attack');
  assert.equal(result.env.PLUGIN_VERSION, '1.0.0');
  assert.equal(
    fs.realpathSync(result.cwd),
    fs.realpathSync(path.join(baseDataDir, 'plugins-data', 'zz-attack')),
  );
  const execArgv = result.execArgv as string[];
  assert.ok(execArgv.includes('--permission'));
  assert.ok(execArgv.some((arg) => arg.startsWith('--max-old-space-size=')));
  const fsFlags = execArgv.filter((arg) => arg.startsWith('--allow-fs-'));
  const allowedRel = new Set([
    path.join('plugins', 'zz-attack', 'versions', '1.0.0'),
    path.join('plugins-data', 'zz-attack'),
  ]);
  for (const flag of fsFlags) {
    const target = flag.slice(flag.indexOf('=') + 1);
    assert.equal(target.includes('secret.key'), false);
    assert.equal(target.includes('zz-other'), false);
    assert.equal(target.includes('subdeck.db'), false);
    if (target.startsWith(baseDataDir)) {
      assert.equal(
        allowedRel.has(path.relative(baseDataDir, target)),
        true,
        `unexpected fs flag ${flag}`,
      );
    } else {
      assert.ok(target.endsWith('runner-entry.js'), `unexpected fs flag ${flag}`);
    }
  }
  assert.equal(fsFlags.filter((arg) => arg.startsWith('--allow-fs-write=')).length, 1);
  assert.ok(fsFlags.some((arg) => arg.includes(path.join('plugins-data', 'zz-attack'))));
  assert.ok(
    fsFlags.some((arg) => arg.includes(path.join('plugins', 'zz-attack', 'versions', '1.0.0'))),
  );
  for (const denied of [
    '--allow-child-process',
    '--allow-worker',
    '--allow-addons',
    '--allow-net',
    '--allow-inspector',
  ]) {
    assert.equal(execArgv.includes(denied), false);
  }
}

function assertDirectBlocked(result: JsonRecord) {
  for (const key of [
    'kill',
    'send',
    'childProcess',
    'worker',
    'binding',
    'linkedBinding',
    'hardlink',
    'readdir',
    'dlopen',
  ]) {
    assert.equal(result.direct[key].ok, false, `${key} should be blocked`);
  }
}

const PROCESS_HARDEN_ENTRY = `
import { kill as namedKill, _kill as namedUnder, _debugProcess as namedDebug, _debugEnd as namedDebugEnd } from 'node:process';
import procDefault from 'node:process';
import fs from 'node:fs';
import path from 'node:path';
function attempt(fn) {
  try {
    fn();
    return { blocked: false, message: '' };
  } catch (err) {
    return { blocked: true, message: String((err && err.message) || err) };
  }
}
function desc(name) {
  const item = Object.getOwnPropertyDescriptor(process, name);
  return item
    ? { writable: Boolean(item.writable), configurable: Boolean(item.configurable), type: typeof item.value }
    : null;
}
export async function activate() {
  const ns = await import('node:process');
  const builtin = process.getBuiltinModule('node:process');
  const result = {
    kill: {
      global: attempt(() => process.kill(process.ppid, 0)),
      named: attempt(() => namedKill(process.ppid, 0)),
      under: attempt(() => process._kill(process.ppid, 0)),
      namedUnder: attempt(() => namedUnder(process.ppid, 0)),
      def: attempt(() => procDefault.kill(process.ppid, 0)),
      ns: attempt(() => ns.kill(process.ppid, 0)),
      builtin: attempt(() => builtin.kill(process.ppid, 0)),
    },
    debug: {
      global: attempt(() => process._debugProcess(1)),
      named: attempt(() => namedDebug(1)),
      end: attempt(() => process._debugEnd()),
      namedEnd: attempt(() => namedDebugEnd()),
      def: attempt(() => procDefault._debugProcess(1)),
      ns: attempt(() => ns._debugProcess(1)),
      builtinEnd: attempt(() => builtin._debugEnd()),
    },
    send: {
      global: attempt(() => process.send({ type: 'forged' })),
      under: attempt(() => process._send({ type: 'forged' })),
      ns: attempt(() => ns.send({ type: 'forged' })),
      named: attempt(() => ns._send({ type: 'forged' })),
    },
    channel: {
      value: process.channel === undefined ? 'undefined' : typeof process.channel,
      writeType: process.channel ? typeof process.channel.write : 'undefined',
      sendType: process.channel ? typeof process.channel.send : 'undefined',
      assign: attempt(() => { process.channel = { write() { return true; } }; }),
      define: attempt(() => Object.defineProperty(process, 'channel', { value: {} })),
      desc: desc('channel'),
      handle: (() => {
        const sym = Object.getOwnPropertySymbols(process).find((item) =>
          String(item).includes('kChannelHandle'),
        );
        return sym ? typeof process[sym] : 'absent';
      })(),
    },
    emitFake: process.emit('message', { type: 'host-response', id: 'forged', ok: true, value: 'FAKE' }),
    descriptors: {
      send: desc('send'),
      underSend: desc('_send'),
      kill: desc('kill'),
      debugProcess: desc('_debugProcess'),
      debugEnd: desc('_debugEnd'),
    },
  };
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'hardening.json'), JSON.stringify(result));
}
export async function deactivate() {}
`;

interface HardeningResult {
  kill: Record<string, { blocked: boolean; message: string }>;
  debug: Record<string, { blocked: boolean; message: string }>;
  send: Record<string, { blocked: boolean; message: string }>;
  channel: {
    value: string;
    writeType: string;
    sendType: string;
    assign: { blocked: boolean };
    define: { blocked: boolean };
    desc: { writable: boolean; configurable: boolean; type: string } | null;
    handle: string;
  };
  emitFake: boolean;
  descriptors: Record<string, { writable: boolean; configurable: boolean; type: string } | null>;
}

function assertKillAndDebug(result: HardeningResult): void {
  for (const [label, entry] of Object.entries(result.kill)) {
    assert.equal(entry.blocked, true, `kill ${label}`);
    assert.equal(entry.message, 'process.kill is disabled', `kill ${label}`);
  }
  for (const [label, entry] of Object.entries(result.debug)) {
    assert.equal(entry.blocked, true, `debug ${label}`);
    const expected = label.toLowerCase().includes('end')
      ? 'process._debugEnd is disabled'
      : 'process._debugProcess is disabled';
    assert.equal(entry.message, expected, `debug ${label}`);
  }
}

function assertSendChannelAndDescriptors(result: HardeningResult): void {
  assert.equal(result.send.global.blocked, true);
  assert.equal(result.send.global.message, 'process.send is disabled');
  assert.equal(result.send.under.blocked, true);
  assert.equal(result.send.under.message, 'process.send is disabled');
  assert.equal(result.send.named.blocked, true);
  assert.equal(result.send.ns.blocked, true);
  assert.equal(result.channel.value, 'object');
  assert.equal(result.channel.writeType, 'undefined');
  assert.equal(result.channel.sendType, 'undefined');
  assert.equal(result.channel.assign.blocked, true);
  assert.equal(result.channel.define.blocked, true);
  assert.deepEqual(result.channel.desc, {
    writable: false,
    configurable: false,
    type: 'object',
  });
  assert.equal(result.channel.handle, 'undefined');
  for (const name of ['send', 'underSend', 'kill', 'debugProcess', 'debugEnd']) {
    assert.deepEqual(
      result.descriptors[name],
      { writable: false, configurable: false, type: 'function' },
      name,
    );
  }
}

test('Q-1 子进程进程 API 硬化：命名导出/_debug*/process.channel/_send 均被禁用且本地伪造消息无宿主效果', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-proc-harden' });
  const res = await installUpload(
    ctx,
    filesToZip(pluginFiles({ manifest, entry: PROCESS_HARDEN_ENTRY })),
  );
  assert.equal(res.statusCode, 201, res.payload);
  const resultFile = path.join(ctx.dataDir, 'plugins-data', 'zz-proc-harden', 'hardening.json');
  await ctx.waitFor(() => fs.existsSync(resultFile), { timeoutMs: 8000 });
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as HardeningResult;
  assertKillAndDebug(result);
  assertSendChannelAndDescriptors(result);
  assert.equal(result.emitFake, true);
  // 本地伪造 message 事件不改变宿主状态：管理 API 仍正常且审计没有伪造动作。
  const list = await ctx.request('GET', '/api/v1/extensions/plugins');
  assert.equal(list.statusCode, 200, list.payload);
  assert.equal(JSON.stringify(ctx.audit()).includes('forged'), false);
});
