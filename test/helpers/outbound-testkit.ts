/*
 * 统一出站传输测试夹具（只用于测试）：
 * - 本地 HTTP/HTTPS server（listen(0)，回环）
 * - 可控 DNS 计划（同一 host 多次解析返回不同结果）
 * - net.Socket#connect 记录/改写：读取传输层实际交给连接的地址列表，
 *   可把指定地址改写为回环以便交付到本地 mock（不依赖 undici 私有 API）
 * - 测试 CA 注入（包装 tls.connect，仅测试进程内生效）
 * 不访问真实外网；证书/私钥只落临时目录。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';

interface LookupAddress {
  address: string;
  family: number;
}

type LookupPlanFn = (index: number, calls: string[]) => LookupAddress[];
type LookupPlanEntry = LookupAddress[] | LookupAddress[][] | LookupPlanFn;

interface HitEntry {
  method?: string;
  url?: string;
  headers: http.IncomingHttpHeaders;
  body?: string;
}

interface ConnectionRecord {
  host: string;
  addresses: string[];
  attempts: string[];
}

type LookupCallbackFn = (
  err: Error | null,
  address?: string | Array<{ address: string; family?: number }>,
  family?: number,
) => void;

type InnerLookup = (hostname: string, options: unknown, callback: LookupCallbackFn) => void;

interface ConnectOptions {
  port?: number;
  host?: string;
  path?: string;
  lookup?: InnerLookup;
  all?: unknown;
}

interface TestPem {
  key: Buffer;
  cert: Buffer;
}

type ListenServer = (http.Server | https.Server) & { hits?: HitEntry[] };

export function makeLookup(plan: Record<string, LookupPlanEntry> = {}) {
  const calls: string[] = [];
  const counters = new Map<string, number>();
  const lookup = async (host: string): Promise<LookupAddress[]> => {
    calls.push(host);
    const index = counters.get(host) || 0;
    counters.set(host, index + 1);
    const entry = plan[host];
    if (typeof entry === 'function') return entry(index, calls);
    if (Array.isArray(entry) && Array.isArray(entry[0]))
      return entry[Math.min(index, entry.length - 1)] as LookupAddress[];
    if (Array.isArray(entry)) return entry as LookupAddress[];
    throw Object.assign(new Error(`no dns plan for ${host}`), { code: 'ENOTFOUND' });
  };
  return { lookup, calls };
}

export function emptyLookup() {
  return makeLookup({});
}

async function listen(server: ListenServer, host = '127.0.0.1') {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    hits: server.hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

export async function startHttpServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    entry: HitEntry,
  ) => unknown | Promise<unknown>,
) {
  const hits: HitEntry[] = [];
  const server: http.Server & { hits?: HitEntry[] } = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const entry: HitEntry = {
      method: req.method,
      url: req.url,
      headers: { ...req.headers },
      body: Buffer.concat(chunks).toString('utf8'),
    };
    hits.push(entry);
    try {
      await handler(req, res, entry);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      if (!res.writableEnded) res.end();
    }
  });
  server.hits = hits;
  return listen(server);
}

export function opensslAvailable(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function createTestCert(san: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-outbound-cert-'));
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-subj',
      '/CN=subdeck-outbound-test',
      '-addext',
      `subjectAltName=${san}`,
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-days',
      '30',
    ],
    { stdio: 'ignore' },
  );
  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

export async function startHttpsServer(
  pems: TestPem,
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    entry: HitEntry,
  ) => unknown | Promise<unknown>,
) {
  const sni: string[] = [];
  const hits: HitEntry[] = [];
  const server: https.Server & { hits?: HitEntry[] } = https.createServer(
    {
      key: pems.key,
      cert: pems.cert,
      SNICallback: (name, callback) => {
        sni.push(name);
        callback(null, tls.createSecureContext({ key: pems.key, cert: pems.cert }));
      },
    },
    async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const entry: HitEntry = { method: req.method, url: req.url, headers: { ...req.headers } };
      hits.push(entry);
      try {
        await handler(req, res, entry);
      } catch {
        if (!res.headersSent) res.writeHead(500);
        if (!res.writableEnded) res.end();
      }
    },
  );
  server.hits = hits;
  const result = await listen(server);
  return { ...result, sni };
}

type ConnectRecorderOptions = { mapAddress?: ((address: string) => string) | null };

/** 包装 net.Socket#connect：记录传输层 lookup 返回的地址；mapAddress 可改写连接目标。 */
export function withConnectRecorder({ mapAddress = null }: ConnectRecorderOptions = {}) {
  const original = net.Socket.prototype.connect;
  // 边界：connect 是重载方法，统一以 Reflect.apply 转发原始参数，运行期调用形态不变。
  const callOriginal = (thisArg: net.Socket, args: unknown[]): net.Socket =>
    Reflect.apply(original, thisArg, args);
  const records: ConnectionRecord[] = [];
  net.Socket.prototype.connect = function patched(this: net.Socket, ...args: unknown[]) {
    // net.connect() 内部把参数归一化成数组后调用 socket.connect(normalized)；
    // 兼容「归一化数组」与「options[, callback]」两种调用形态。
    const normalized = Array.isArray(args[0]);
    const opts = (normalized ? (args[0] as unknown[])[0] : args[0]) as ConnectOptions;
    if (!opts || typeof opts !== 'object' || opts.path || typeof opts.lookup !== 'function') {
      return callOriginal(this, args);
    }
    const inner = opts.lookup;
    const next: ConnectOptions = { ...opts };
    next.lookup = (hostname: string, lookupOptions: unknown, callback: LookupCallbackFn) => {
      let options = lookupOptions;
      let done = callback;
      if (typeof options === 'function') {
        done = options as LookupCallbackFn;
        options = {};
      }
      inner(hostname, options, (err, address, family) => {
        if (err) return done(err);
        if (address === undefined) {
          done(new Error('lookup 未返回地址'));
          return;
        }
        const list = Array.isArray(address)
          ? address.map((item) => ({ address: item.address, family: item.family }))
          : [{ address, family }];
        const actual = list.map((item) => String(item.address));
        const mapped = list.map((item) => {
          const target = mapAddress ? mapAddress(item.address) : item.address;
          return {
            address: target,
            family: target === item.address ? item.family : net.isIP(target) || item.family,
          };
        });
        records.push({ host: hostname, addresses: actual, attempts: mapped.map((i) => i.address) });
        if ((options as { all?: unknown }).all) return done(null, mapped);
        return done(null, mapped[0].address, mapped[0].family);
      });
    };
    if (normalized) {
      // 保留 Node 的 normalizedArgsSymbol（slice 会丢非索引属性），原地替换 options。
      (args[0] as unknown[])[0] = next;
      return callOriginal(this, [args[0]]);
    }
    return callOriginal(this, [next, ...args.slice(1)]);
  };
  return {
    records,
    restore() {
      net.Socket.prototype.connect = original;
    },
  };
}

/** 仅测试进程：给 tls.connect 注入测试 CA（生产代码不提供跳过/注入开关）。 */
export function withTlsCa(ca: Buffer) {
  const original = tls.connect;
  // 边界：tls.connect 是重载方法，统一以 Reflect.apply 转发原始参数，运行期调用形态不变。
  const callOriginal = (args: unknown[]): tls.TLSSocket => Reflect.apply(original, tls, args);
  tls.connect = function patched(...args: unknown[]): tls.TLSSocket {
    const options = args[0];
    if (options && typeof options === 'object') {
      return callOriginal([{ ...options, ca }, args[1]]);
    }
    return callOriginal(args);
  };
  return {
    restore() {
      tls.connect = original;
    },
  };
}

export function waitFor(
  check: () => unknown | Promise<unknown>,
  { timeoutMs = 3000, intervalMs = 10 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<unknown> {
  const deadline = Date.now() + timeoutMs;
  return (async () => {
    while (Date.now() < deadline) {
      const value = await check();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    throw new Error('waitFor 超时');
  })();
}
