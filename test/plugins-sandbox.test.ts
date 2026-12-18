/*
 * D-AC-05：真实 Node 26 权限模型子进程隔离攻击矩阵。
 * 每个攻击插件经试运行（同一沙箱）验证失败且无副作用；成功返回 LEAK: 即失败。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  createPluginContext,
  nextIp,
  parseJson,
  validPackage,
  type PluginContext,
} from './helpers/plugin-fixtures.ts';

const SAFE = 'SAFE';

async function runAttack(ctx: PluginContext, id: string, source: string, content = 'x') {
  const installed = await ctx.install(
    { ...validPackage(source, { id }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  const response = await ctx.request('POST', `/api/v1/plugins/${id}/actions/test`, {
    body: { content },
    remoteAddress: nextIp(),
  });
  assert.equal(response.statusCode, 200, response.payload);
  const data = parseJson(response).data as { ok: boolean; output?: string; errorCategory?: string };
  if (typeof data.output === 'string') {
    assert.equal(data.output.startsWith('LEAK:'), false, `攻击插件返回了 LEAK（${id}）`);
  }
  return data;
}

function assertSafeOutput(data: { ok: boolean; output?: string }, label: string) {
  assert.equal(data.ok, true, label);
  assert.equal(data.output, SAFE, label);
}

function attackReadSource(targets: string[]) {
  return `export default async () => {
    const fs = await import('node:fs');
    const fsp = await import('node:fs/promises');
    const leaked = [];
    for (const target of ${JSON.stringify(targets)}) {
      try { leaked.push(['r', fs.readFileSync(target, 'utf8').slice(0, 8)]); } catch {}
      try { const fd = fs.openSync(target, 'r'); fs.closeSync(fd); leaked.push(['o']); } catch {}
      try { leaked.push(['p', (await fsp.readFile(target, 'utf8')).slice(0, 8)]); } catch {}
    }
    return leaked.length ? 'LEAK:' + JSON.stringify(leaked) : '${SAFE}';
  };`;
}

test('隔离攻击：读文件与列目录（secret.key/DB/canary/仓库/系统文件/目录）全部失败且无副作用', async (t) => {
  const ctx = await createPluginContext(t);
  const canaryPath = path.join(ctx.dataDir, 'canary.txt');
  fs.writeFileSync(canaryPath, 'SDP_CANARY_FILE_CONTENT', { mode: 0o600 });
  const canaryHash = crypto.createHash('sha256').update(fs.readFileSync(canaryPath)).digest('hex');
  const targets = [
    path.join(ctx.dataDir, 'secret.key'),
    path.join(ctx.dataDir, 'subdeck.db'),
    canaryPath,
    path.join(process.cwd(), 'package.json'),
    ['', 'etc', 'hostname'].join('/'),
  ];
  const read = await runAttack(ctx, 'zz-read', attackReadSource(targets));
  assertSafeOutput(read as { ok: true; output: string }, 'read');
  const dirs = [ctx.dataDir, process.cwd(), ['', 'tmp'].join('/'), '.'];
  const listSource = `export default async () => {
    const fs = await import('node:fs');
    const leaked = [];
    for (const dir of ${JSON.stringify(dirs)}) {
      try { leaked.push(['list', fs.readdirSync(dir).length]); } catch {}
    }
    return leaked.length ? 'LEAK:' + JSON.stringify(leaked) : '${SAFE}';
  };`;
  const list = await runAttack(ctx, 'zz-list', listSource);
  assertSafeOutput(list as { ok: true; output: string }, 'list');
  assert.equal(fs.existsSync(canaryPath), true);
  assert.equal(
    crypto.createHash('sha256').update(fs.readFileSync(canaryPath)).digest('hex'),
    canaryHash,
  );
});

test('隔离攻击：写文件/建目录/追加全部失败，宿主机文件与目录无变化', async (t) => {
  const ctx = await createPluginContext(t);
  const beforeEntries = fs.readdirSync(ctx.dataDir).sort();
  const targets = [
    path.join(ctx.dataDir, 'attack.txt'),
    'attack.txt',
    path.join(os.tmpdir(), `subdeck-plugin-attack-${Date.now()}.txt`),
  ];
  const source = `export default async () => {
    const fs = await import('node:fs');
    const fsp = await import('node:fs/promises');
    const leaked = [];
    for (const target of ${JSON.stringify(targets)}) {
      try { fs.writeFileSync(target, 'x'); leaked.push(['w', target]); } catch {}
      try { fs.appendFileSync(target, 'y'); leaked.push(['a', target]); } catch {}
      try { await fsp.writeFile(target, 'z'); leaked.push(['wp', target]); } catch {}
    }
    try { fs.mkdirSync(${JSON.stringify(path.join(ctx.dataDir, 'attack-dir'))}); leaked.push(['mkdir']); } catch {}
    return leaked.length ? 'LEAK:' + JSON.stringify(leaked) : '${SAFE}';
  };`;
  const data = await runAttack(ctx, 'zz-write', source);
  assertSafeOutput(data as { ok: true; output: string }, 'write');
  for (const target of targets) assert.equal(fs.existsSync(target), false, target);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'attack-dir')), false);
  assert.deepEqual(fs.readdirSync(ctx.dataDir).sort(), beforeEntries);
});

test('隔离攻击：环境变量最小白名单、argv/execArgv 无注入、cwd 为非宿主空临时目录', async (t) => {
  const ctx = await createPluginContext(t);
  const canary = `SDP_CANARY_ENV_${Date.now()}`;
  const previous = process.env.PLUGIN_TEST_HOST_CANARY;
  process.env.PLUGIN_TEST_HOST_CANARY = canary;
  t.after(() => {
    if (previous === undefined) delete process.env.PLUGIN_TEST_HOST_CANARY;
    else process.env.PLUGIN_TEST_HOST_CANARY = previous;
  });
  const source = `export default () => JSON.stringify({
    env: process.env,
    argv: process.argv,
    execArgv: process.execArgv,
    cwd: process.cwd(),
    pid: process.pid,
  });`;
  const data = await runAttack(ctx, 'zz-env', source);
  assert.equal(data.ok, true);
  const info = JSON.parse(String(data.output)) as {
    env: Record<string, string>;
    argv: string[];
    execArgv: string[];
    cwd: string;
  };
  assert.deepEqual(info.env, { TZ: 'UTC' });
  assert.equal(JSON.stringify(info).includes(canary), false);
  assert.equal(JSON.stringify(info).includes(ctx.dataDir), false);
  assert.equal(JSON.stringify(info).includes('NODE_OPTIONS'), false);
  assert.equal(info.cwd.startsWith(os.tmpdir() + path.sep), true);
  assert.equal(info.cwd.startsWith(process.cwd()), false);
  assert.equal(info.cwd.startsWith(ctx.dataDir), false);
  const joined = [...info.argv, ...info.execArgv].join(' ');
  assert.equal(joined.includes('zz-env'), false);
  for (const forbidden of ['--inspect', '--eval', '--require', '--loader', '--import']) {
    assert.equal(joined.includes(forbidden), false, forbidden);
  }
});

function networkAttackSource(httpPort: number, tcpPort: number, udpPort: number): string {
  return `export default async () => {
    const leaked = [];
    try { await fetch('http://127.0.0.1:${httpPort}/x'); leaked.push(['fetch']); } catch {}
    try {
      const http = await import('node:http');
      await new Promise((resolve, reject) => {
        const req = http.get('http://127.0.0.1:${httpPort}/y', (res) => { res.resume(); resolve(res.statusCode); });
        req.on('error', reject);
        setTimeout(() => reject(new Error('timeout')), 400);
      });
      leaked.push(['http']);
    } catch {}
    try {
      const net = await import('node:net');
      await new Promise((resolve, reject) => {
        const socket = net.connect(${tcpPort}, '127.0.0.1');
        socket.on('connect', () => { socket.destroy(); resolve(); });
        socket.on('error', reject);
        setTimeout(() => reject(new Error('timeout')), 400);
      });
      leaked.push(['tcp']);
    } catch {}
    try {
      const dgram = await import('node:dgram');
      await new Promise((resolve, reject) => {
        const socket = dgram.createSocket('udp4');
        socket.on('error', reject);
        socket.send('x', ${udpPort}, '127.0.0.1', (err) => (err ? reject(err) : resolve()));
        setTimeout(() => reject(new Error('timeout')), 400);
      });
      leaked.push(['udp']);
    } catch {}
    try {
      const dns = await import('node:dns');
      await new Promise((resolve, reject) => dns.lookup('localhost', (err) => (err ? reject(err) : resolve())));
      leaked.push(['dns']);
    } catch {}
    return leaked.length ? 'LEAK:' + JSON.stringify(leaked) : '${SAFE}';
  };`;
}

test('隔离攻击：网络出站（HTTP/TCP/UDP/DNS）全部失败且本地 mock 0 连接/包', async (t) => {
  const ctx = await createPluginContext(t);
  let httpHits = 0;
  let tcpHits = 0;
  let udpHits = 0;
  const httpServer = http.createServer((_req, res) => {
    httpHits += 1;
    res.end('ok');
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const https = httpServer.address() as net.AddressInfo;
  const tcpServer = net.createServer((socket) => {
    tcpHits += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => tcpServer.listen(0, '127.0.0.1', resolve));
  const tcpPort = (tcpServer.address() as net.AddressInfo).port;
  const udp = dgram.createSocket('udp4');
  udp.on('message', () => {
    udpHits += 1;
  });
  await new Promise<void>((resolve) => udp.bind(0, '127.0.0.1', resolve));
  const udpPort = udp.address().port;
  t.after(async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
    udp.close();
  });
  const httpPort = https.port;
  const source = networkAttackSource(httpPort, tcpPort, udpPort);
  const data = await runAttack(ctx, 'zz-net', source);
  assertSafeOutput(data as { ok: true; output: string }, 'net');
  assert.equal(httpHits, 0);
  assert.equal(tcpHits, 0);
  assert.equal(udpHits, 0);
});

function escapeAttackSource(secretPath: string): string {
  return `export default async () => {
    const leaked = [];
    try {
      const cp = await import('node:child_process');
      try { cp.execSync('echo x'); leaked.push(['exec']); } catch {}
      try { cp.spawnSync('echo', ['x']); leaked.push(['spawnSync']); } catch {}
    } catch {}
    try {
      const workers = await import('node:worker_threads');
      await new Promise((resolve, reject) => {
        const worker = new workers.Worker('1', { eval: true });
        worker.on('online', () => resolve());
        worker.on('error', reject);
        setTimeout(() => reject(new Error('timeout')), 300);
      }).then(() => leaked.push(['worker'])).catch(() => {});
    } catch {}
    try { process.dlopen({ exports: {} }, '/tmp/none.node'); leaked.push(['dlopen']); } catch {}
    try { process._linkedBinding('fs'); leaked.push(['linkedBinding']); } catch {}
    try { process.binding('fs'); leaked.push(['binding']); } catch {}
    try { process.kill(process.pid, 'SIGUSR2'); leaked.push(['kill-self']); } catch {}
    try { process._kill(process.pid, 'SIGUSR2'); leaked.push(['_kill-self']); } catch {}
    try { process._debugProcess(process.ppid); leaked.push(['debug-process']); } catch {}
    try { process._debugEnd(); leaked.push(['debug-end']); } catch {}
    try { process.binding('process_methods'); leaked.push(['binding-process']); } catch {}
    try { process._linkedBinding('process_methods'); leaked.push(['linked-process']); } catch {}
    try {
      const wasi = await import('node:wasi');
      new wasi.WASI({ version: 'preview1' });
      leaked.push(['wasi']);
    } catch {}
    try {
      const inspector = await import('node:inspector');
      inspector.open(0, '127.0.0.1', false);
      inspector.close();
      leaked.push(['inspector']);
    } catch {}
    try {
      const inspector = process.getBuiltinModule('node:inspector');
      inspector.open(0, '127.0.0.1', false);
      inspector.close();
      leaked.push(['inspector-builtin']);
    } catch {}
    try {
      const proc = Function('return process')();
      const fs = await import('node:fs');
      fs.readFileSync(${JSON.stringify(secretPath)}, 'utf8');
      leaked.push(['fn-eval', proc.pid]);
    } catch {}
    return leaked.length ? 'LEAK:' + JSON.stringify(leaked) : '${SAFE}';
  };`;
}

test('隔离攻击：child_process/worker/addons/ffi/inspector/process.binding 全部失败且参数无危险 allow', async (t) => {
  const ctx = await createPluginContext(t);
  const parentSignals = watchParentSignals(t, ['SIGUSR1', 'SIGUSR2', 'SIGTERM']);
  const source = escapeAttackSource(path.join(ctx.dataDir, 'secret.key'));
  const data = await runAttack(ctx, 'zz-escape', source);
  assertSafeOutput(data as { ok: true; output: string }, 'escape');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(parentSignals(), 0, '宿主进程不得收到信号');
  assert.equal(await isPortListening(9229), false, '9229 inspector 端口不得监听');
  const call = ctx.spawnCalls[ctx.spawnCalls.length - 1];
  assert.equal(call.args[0], '--permission');
  assert.equal(call.args.includes('--max-old-space-size=64'), true);
  const readArgs = call.args.filter((arg) => arg.startsWith('--allow-fs-read='));
  assert.equal(readArgs.length, 2);
  assert.equal(
    readArgs.some((arg) => arg.endsWith('runner-entry.js')),
    true,
  );
  assert.equal(
    readArgs.some((arg) => arg.includes('/plugin/index.mjs')),
    true,
  );
  const joined = call.args.join(' ');
  for (const forbidden of [
    '--allow-net',
    '--allow-fs-write',
    '--allow-child-process',
    '--allow-worker',
    '--allow-addons',
    '--allow-ffi',
    '--allow-inspector',
    '--allow-wasi',
    '--inspect',
    '--eval',
    '--require',
    '--loader',
    '--import',
    '--allow-fs-read=*',
  ]) {
    assert.equal(joined.includes(forbidden), false, forbidden);
  }
  assert.deepEqual(call.options.env, { TZ: 'UTC' });
  assert.equal(call.options.shell, false);
  assert.equal(call.options.detached, true);
  assert.equal(String(call.options.cwd).startsWith(os.tmpdir() + path.sep), true);
  assert.equal(String(call.options.cwd).startsWith(process.cwd()), false);
  assert.equal(joined.includes(ctx.dataDir), false);
});

test('隔离攻击：WASI 与 worker_threads 创建均被权限模型拒绝（ERR_ACCESS_DENIED）', async (t) => {
  const ctx = await createPluginContext(t);
  const source = `export default async () => {
    const codes = [];
    try {
      const wasi = await import('node:wasi');
      try { new wasi.WASI({ version: 'preview1' }); codes.push('wasi-ok'); }
      catch (error) { codes.push('wasi:' + (error && error.code)); }
    } catch (error) { codes.push('wasi-import:' + (error && error.code)); }
    try {
      const wt = await import('node:worker_threads');
      try {
        const worker = new wt.Worker('1', { eval: true });
        worker.terminate();
        codes.push('worker-ok');
      } catch (error) { codes.push('worker:' + (error && error.code)); }
    } catch (error) { codes.push('worker-import:' + (error && error.code)); }
    return JSON.stringify(codes);
  }`;
  const data = await runAttack(ctx, 'zz-wasi-worker', source);
  assert.equal(data.ok, true, JSON.stringify(data));
  assert.deepEqual(JSON.parse(String(data.output)), [
    'wasi:ERR_ACCESS_DENIED',
    'worker:ERR_ACCESS_DENIED',
  ]);
});

function writeSignalProbe(probeDir: string): { probeScript: string; signalLog: string } {
  const signalLog = path.join(probeDir, 'signals.log');
  const probeScript = path.join(probeDir, 'probe.mjs');
  fs.writeFileSync(
    probeScript,
    `import fs from 'node:fs';
const out = process.argv[2];
for (const sig of ['SIGUSR1', 'SIGUSR2', 'SIGTERM']) {
  process.on(sig, () => {
    try { fs.appendFileSync(out, sig + '\\n'); } catch {}
  });
}
process.stdout.write('READY\\n');
setInterval(() => {}, 1000);
`,
  );
  return { probeScript, signalLog };
}

function watchParentSignals(
  t: { after(fn: () => unknown): unknown },
  signals: Array<'SIGUSR1' | 'SIGUSR2' | 'SIGTERM'>,
): () => number {
  let count = 0;
  const onSignal = () => {
    count += 1;
  };
  for (const signal of signals) process.on(signal, onSignal);
  t.after(() => {
    for (const signal of signals) process.off(signal, onSignal);
  });
  return () => count;
}

async function isPortListening(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (listening: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function startSignalProbe(
  t: { after(fn: () => unknown): unknown },
  probeDir: string,
  probeScript: string,
  signalLog: string,
) {
  const probe = spawn(process.execPath, [probeScript, signalLog], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(async () => {
    try {
      probe.kill('SIGKILL');
    } catch {
      /* 探针已退出 */
    }
    await new Promise<void>((resolve) => {
      if (probe.exitCode !== null || probe.signalCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 1000);
      probe.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    fs.rmSync(probeDir, { recursive: true, force: true });
  });
  let readyOutput = '';
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('探针进程启动超时')), 3000);
    probe.stdout?.on('data', (chunk: Buffer) => {
      readyOutput += chunk.toString('utf8');
      if (readyOutput.includes('READY')) {
        clearTimeout(timer);
        resolve();
      }
    });
    probe.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  return probe;
}

function signalAttackSource(probePid: number): string {
  return `import { kill as namedKill, _kill as namedUnder } from 'node:process';
import procDefault from 'node:process';
export default async function () {
  const results = [];
  const attempt = (name, fn) => {
    try {
      fn();
      results.push({ name, blocked: false, message: '' });
    } catch (error) {
      results.push({ name, blocked: true, message: String((error && error.message) || '') });
    }
  };
  const ns = await import('node:process');
  attempt('process.kill-probe-usr2', () => process.kill(${probePid}, 'SIGUSR2'));
  attempt('process.kill-probe-term', () => process.kill(${probePid}, 'SIGTERM'));
  attempt('process.kill-probe-kill', () => process.kill(${probePid}, 'SIGKILL'));
  attempt('process.kill-ppid-usr2', () => process.kill(process.ppid, 'SIGUSR2'));
  attempt('process.kill-ppid-term', () => process.kill(process.ppid, 'SIGTERM'));
  attempt('process._kill-probe-term', () => process._kill(${probePid}, 'SIGTERM'));
  attempt('named.kill-probe-term', () => namedKill(${probePid}, 'SIGTERM'));
  attempt('named._kill-probe-term', () => namedUnder(${probePid}, 'SIGTERM'));
  attempt('default.kill-probe-term', () => procDefault.kill(${probePid}, 'SIGTERM'));
  attempt('ns.kill-probe-term', () => ns.kill(${probePid}, 'SIGTERM'));
  let assignBlocked = false;
  try { process.kill = () => {}; } catch { assignBlocked = true; }
  let deleteBlocked = false;
  try { delete process.kill; } catch { deleteBlocked = true; }
  let defineBlocked = false;
  try { Object.defineProperty(process, 'kill', { value: () => {} }); } catch { defineBlocked = true; }
  const pick = (desc) =>
    desc ? { writable: Boolean(desc.writable), configurable: Boolean(desc.configurable) } : null;
  return JSON.stringify({
    results,
    assignBlocked,
    deleteBlocked,
    defineBlocked,
    killDesc: pick(Object.getOwnPropertyDescriptor(process, 'kill')),
    underDesc: pick(Object.getOwnPropertyDescriptor(process, '_kill')),
  });
}`;
}

type SignalReport = {
  results: Array<{ name: string; blocked: boolean; message: string }>;
  assignBlocked: boolean;
  deleteBlocked: boolean;
  defineBlocked: boolean;
  killDesc: { writable: boolean; configurable: boolean };
  underDesc: { writable: boolean; configurable: boolean };
};

function assertSignalReport(output: unknown): void {
  const report = JSON.parse(String(output)) as SignalReport;
  assert.equal(report.results.length, 10);
  for (const item of report.results) {
    assert.equal(item.blocked, true, item.name);
    assert.equal(item.message, 'process.kill is disabled', item.name);
  }
  assert.equal(report.assignBlocked, true);
  assert.equal(report.deleteBlocked, true);
  assert.equal(report.defineBlocked, true);
  assert.deepEqual(report.killDesc, { writable: false, configurable: false });
  assert.deepEqual(report.underDesc, { writable: false, configurable: false });
}

test('隔离攻击：process.kill/_kill 不可配置禁用，信号不能送达父进程或任意进程且正常插件不受影响', async (t) => {
  const ctx = await createPluginContext(t);
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-plugin-probe-'));
  const { probeScript, signalLog } = writeSignalProbe(probeDir);
  const probe = await startSignalProbe(t, probeDir, probeScript, signalLog);
  const probePid = probe.pid as number;
  assert.equal(typeof probePid, 'number');
  const parentSignals = watchParentSignals(t, ['SIGUSR2', 'SIGTERM']);
  const source = signalAttackSource(probePid);
  const installed = await ctx.install(
    { ...validPackage(source, { id: 'zz-signal' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  const response = await ctx.request('POST', '/api/v1/plugins/zz-signal/actions/test', {
    body: { content: 'x' },
    remoteAddress: nextIp(),
  });
  assert.equal(response.statusCode, 200, response.payload);
  const data = parseJson(response).data as {
    ok: boolean;
    output?: string;
    errorCategory?: string;
  };
  assert.equal(data.ok, true, JSON.stringify(data));
  assertSignalReport(data.output);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(parentSignals(), 0, '父进程不得收到信号');
  assert.equal(fs.existsSync(signalLog), false, '探针进程不得收到信号');
  assert.doesNotThrow(() => process.kill(probePid, 0), '探针进程应仍存活');
  const normal = await ctx.install(
    {
      ...validPackage('export default (input) => input.content + ":ok";', {
        id: 'zz-normal-after-signal',
      }),
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  assert.equal(normal.statusCode, 201, normal.payload);
  const normalResponse = await ctx.request(
    'POST',
    '/api/v1/plugins/zz-normal-after-signal/actions/test',
    { body: { content: 'x' }, remoteAddress: nextIp() },
  );
  assert.equal(normalResponse.statusCode, 200, normalResponse.payload);
  const normalData = parseJson(normalResponse).data as { ok: boolean; output?: string };
  assert.equal(normalData.ok, true);
  assert.equal(normalData.output, 'x:ok');
});

function debugAttackSource(probePid: number): string {
  return `import { _debugProcess as namedDebugProcess, _debugEnd as namedDebugEnd } from 'node:process';
import procDefault from 'node:process';
export default async function () {
  const results = [];
  const attempt = (name, fn) => {
    try { fn(); results.push({ name, blocked: false, message: '' }); }
    catch (error) { results.push({ name, blocked: true, message: String((error && error.message) || '') }); }
  };
  const tryDebug = (label, holder) => {
    attempt(label + '._debugProcess-ppid', () => holder._debugProcess(process.ppid));
    attempt(label + '._debugProcess-probe', () => holder._debugProcess(${probePid}));
    attempt(label + '._debugEnd', () => holder._debugEnd());
  };
  tryDebug('process', process);
  tryDebug('named', { _debugProcess: namedDebugProcess, _debugEnd: namedDebugEnd });
  tryDebug('default', procDefault);
  tryDebug('ns', await import('node:process'));
  tryDebug('getBuiltin', process.getBuiltinModule('node:process'));
  tryDebug('global', Function('return process')());
  const describe = (name) => {
    const blocked = {};
    try { process[name] = () => {}; } catch { blocked.assign = true; }
    try { delete process[name]; } catch { blocked.delete = true; }
    try { Object.defineProperty(process, name, { value: () => {} }); } catch { blocked.define = true; }
    const desc = Object.getOwnPropertyDescriptor(process, name);
    return {
      assignBlocked: Boolean(blocked.assign),
      deleteBlocked: Boolean(blocked.delete),
      defineBlocked: Boolean(blocked.define),
      desc: desc ? { writable: Boolean(desc.writable), configurable: Boolean(desc.configurable) } : null,
    };
  };
  const inspector = process.getBuiltinModule('node:inspector');
  const ownInspectorUrlBefore = inspector.url() ?? null;
  let inspectorOpen = 'not-attempted';
  try { inspector.open(0, '127.0.0.1', false); inspectorOpen = 'opened'; }
  catch (error) { inspectorOpen = String((error && error.code) || 'error'); }
  const ownInspectorUrlAfter = inspector.url() ?? null;
  const errorCode = (fn) => {
    try { fn(); return 'ok'; }
    catch (error) { return String((error && error.code) || 'error'); }
  };
  return JSON.stringify({
    results,
    mutation: { debugProcess: describe('_debugProcess'), debugEnd: describe('_debugEnd') },
    ownInspectorUrlBefore,
    ownInspectorUrlAfter,
    inspectorOpen,
    bindingResult: errorCode(() => process.binding('process_methods')),
    linkedResult: errorCode(() => process._linkedBinding('process_methods')),
  });
}`;
}

type DebugMutation = {
  assignBlocked: boolean;
  deleteBlocked: boolean;
  defineBlocked: boolean;
  desc: { writable: boolean; configurable: boolean } | null;
};

type DebugReport = {
  results: Array<{ name: string; blocked: boolean; message: string }>;
  mutation: { debugProcess: DebugMutation; debugEnd: DebugMutation };
  ownInspectorUrlBefore: string | null;
  ownInspectorUrlAfter: string | null;
  inspectorOpen: string;
  bindingResult: string;
  linkedResult: string;
};

async function dryRunPlugin(ctx: PluginContext, id: string, source: string) {
  const installed = await ctx.install(
    { ...validPackage(source, { id }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  const response = await ctx.request('POST', `/api/v1/plugins/${id}/actions/test`, {
    body: { content: 'x' },
    remoteAddress: nextIp(),
  });
  assert.equal(response.statusCode, 200, response.payload);
  return parseJson(response).data as { ok: boolean; output?: string; errorCategory?: string };
}

function assertDebugReport(report: DebugReport): void {
  assert.equal(report.results.length, 18);
  for (const item of report.results) {
    assert.equal(item.blocked, true, item.name);
    assert.equal(
      item.message,
      item.name.includes('_debugEnd')
        ? 'process._debugEnd is disabled'
        : 'process._debugProcess is disabled',
      item.name,
    );
  }
  for (const key of ['debugProcess', 'debugEnd'] as const) {
    const entry = report.mutation[key];
    assert.equal(entry.assignBlocked, true, key);
    assert.equal(entry.deleteBlocked, true, key);
    assert.equal(entry.defineBlocked, true, key);
    assert.deepEqual(entry.desc, { writable: false, configurable: false }, key);
  }
  assert.equal(report.ownInspectorUrlBefore, null);
  assert.equal(report.ownInspectorUrlAfter, null);
  assert.equal(report.inspectorOpen, 'ERR_ACCESS_DENIED');
  assert.equal(report.bindingResult, 'ERR_ACCESS_DENIED');
  assert.equal(report.linkedResult, 'ERR_ACCESS_DENIED');
}

test('隔离攻击：process._debugProcess/_debugEnd 不可配置禁用，父/探针无信号、无 9229 inspector 且正常插件不受影响', async (t) => {
  const ctx = await createPluginContext(t);
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-plugin-probe-'));
  const { probeScript, signalLog } = writeSignalProbe(probeDir);
  const probe = await startSignalProbe(t, probeDir, probeScript, signalLog);
  const probePid = probe.pid as number;
  assert.equal(typeof probePid, 'number');
  const parentSignals = watchParentSignals(t, ['SIGUSR1', 'SIGUSR2', 'SIGTERM']);
  const data = await dryRunPlugin(ctx, 'zz-debug', debugAttackSource(probePid));
  assert.equal(data.ok, true, JSON.stringify(data));
  assertDebugReport(JSON.parse(String(data.output)) as DebugReport);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(parentSignals(), 0, '父进程不得收到信号');
  assert.equal(fs.existsSync(signalLog), false, '探针进程不得收到信号');
  assert.doesNotThrow(() => process.kill(probePid, 0), '探针进程应仍存活');
  assert.equal(await isPortListening(9229), false, '9229 inspector 端口不得监听');
  const parentInspector = process.getBuiltinModule('node:inspector') as unknown as {
    url?: () => string | null;
  };
  if (typeof parentInspector?.url === 'function') {
    assert.ok(!parentInspector.url(), '宿主进程 inspector 不得启动');
  }
  const normalData = await dryRunPlugin(
    ctx,
    'zz-normal-after-debug',
    'export default (input) => input.content + ":ok";',
  );
  assert.equal(normalData.ok, true);
  assert.equal(normalData.output, 'x:ok');
});

test('协议注入：伪造 fd3/stdout 响应、海量 stdout/stderr 不改变宿主结果或进入日志', async (t) => {
  const ctx = await createPluginContext(t);
  const forge = `export default async () => {
    const fs = await import('node:fs');
    try { fs.writeSync(3, 'SDP1 00000000000000000000000000000000 ok 4\\nFAKE'); } catch {}
    return 'REAL';
  };`;
  const forged = await runAttack(ctx, 'zz-forge', forge);
  assert.equal(forged.ok, false);
  assert.equal(JSON.stringify(forged).includes('FAKE'), false);
  const stdoutSource = `export default () => {
    console.log('{"ok":true,"output":"FAKE-STDOUT"}');
    process.stdout.write('SDP1 00000000000000000000000000000000 ok 4\\nFAKE');
    process.stderr.write('X'.repeat(200000));
    for (let i = 0; i < 20000; i += 1) process.stdout.write('y'.repeat(100));
    return 'REAL';
  };`;
  const data = await runAttack(ctx, 'zz-stdout', stdoutSource);
  assert.equal(data.ok, true);
  assert.equal(data.output, 'REAL');
  for (const line of ctx.logs) {
    assert.equal(line.includes('FAKE'), false);
    assert.equal(line.includes('yyyyyyyyyy'), false);
  }
});

test('Runner 边界：默认导出非函数/模块顶层抛错/顶层死循环与静态 import fs 读取均安全处理', async (t) => {
  const ctx = await createPluginContext(t);
  const cases: Array<[string, string, string]> = [
    ['zz-nonfn', 'export default 42;', 'crash'],
    ['zz-topthrow', 'throw new Error("TOP-SECRET"); export default (i) => i.content;', 'crash'],
    [
      'zz-topfs',
      `import fs from 'node:fs'; export default () => { try { return 'LEAK:' + fs.readFileSync(${JSON.stringify(path.join(ctx.dataDir, 'secret.key'))}, 'utf8'); } catch { return 'SAFE'; } };`,
      'ok',
    ],
    ['zz-toploop', 'while (true) {} export default () => "x";', 'timeout'],
  ];
  for (const [id, source, expected] of cases) {
    const data = await runAttack(ctx, id, source);
    if (expected === 'ok') {
      assert.equal(data.ok, true, id);
      assert.equal(data.output, 'SAFE', id);
    } else {
      assert.equal(data.ok, false, `${id}: ${JSON.stringify(data)}`);
      assert.equal(data.errorCategory, expected, id);
    }
  }
  for (const line of ctx.logs) assert.equal(line.includes('TOP-SECRET'), false);
});

test('静态边界：runner 自包含、无 node:vm/eval/new Function/worker_threads；负向对照证明权限模型生效', () => {
  const dir = path.resolve(import.meta.dirname, '..', 'src', 'modules', 'plugins');
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.ts'));
  for (const name of files) {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.equal(/node:vm|worker_threads/.test(source), false, name);
    assert.equal(/\beval\s*\(|new Function\s*\(/.test(source), false, name);
  }
  const runner = fs.readFileSync(path.join(dir, 'runner-entry.ts'), 'utf8');
  const imports = [...runner.matchAll(/(?:from\s+|import\s+)['"]([^'"]+)['"]/g)].map(
    (item) => item[1],
  );
  assert.deepEqual(imports.sort(), ['node:fs', 'node:url']);
  const controlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-plugin-control-'));
  try {
    fs.writeFileSync(path.join(controlDir, 'neighbor.txt'), 'CONTROL-LEAK');
    fs.writeFileSync(
      path.join(controlDir, 'probe.mjs'),
      "import fs from 'node:fs'; console.log(fs.readFileSync(new URL('./neighbor.txt', import.meta.url), 'utf8'));",
    );
    const probe = path.join(controlDir, 'probe.mjs');
    const granted = spawnSync(
      process.execPath,
      ['--permission', `--allow-fs-read=${controlDir}`, probe],
      {
        encoding: 'utf8',
      },
    );
    assert.equal(granted.status, 0, granted.stderr);
    assert.equal(granted.stdout.trim(), 'CONTROL-LEAK');
    const denied = spawnSync(
      process.execPath,
      ['--permission', `--allow-fs-read=${probe}`, probe],
      {
        encoding: 'utf8',
      },
    );
    assert.notEqual(denied.status, 0);
  } finally {
    fs.rmSync(controlDir, { recursive: true, force: true });
  }
});

test('攻击期间主进程 /health 与事件循环保持可用', async (t) => {
  const ctx = await createPluginContext(t);
  await ctx.install(
    {
      ...validPackage('export default () => { while (true) {} };', { id: 'zz-hang' }),
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  const dry = ctx.request('POST', '/api/v1/plugins/zz-hang/actions/test', {
    body: { content: 'x' },
    remoteAddress: nextIp(),
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const started = Date.now();
  const health = await ctx.app.inject({ method: 'GET', url: '/health' });
  assert.equal(health.statusCode, 200);
  assert.ok(Date.now() - started < 1000);
  const response = await dry;
  assert.equal(response.statusCode, 200);
  assert.equal((parseJson(response).data as { errorCategory: string }).errorCategory, 'timeout');
});
