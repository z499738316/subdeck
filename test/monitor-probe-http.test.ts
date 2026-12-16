import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { getPrivateIpv4, startHttpServer } from './helpers/monitor-probes.ts';
import { probeHttp } from '../src/modules/monitor-services/probe-http.js';

const PRIVATE_IP = getPrivateIpv4();

type RequestRecord = { url?: string; method?: string; headers: Record<string, string> };
type ProbeServer = { port: number; url: string; close: () => Promise<unknown> };
type CertOptions = { notBefore?: string; notAfter?: string; san?: string };
type PemPair = { key: Buffer; cert: Buffer };
type Handler = (req: IncomingMessage, res: ServerResponse) => void;

function privateUrl(port: number, pathname = '/') {
  return `http://${PRIVATE_IP}:${port}${pathname}`;
}

async function withHttp(handler: Handler, fn: (server: ProbeServer) => Promise<unknown>) {
  const server = await startHttpServer(handler, PRIVATE_IP);
  try {
    return await fn(server);
  } finally {
    await server.close();
  }
}

function captureHandler(
  requests: RequestRecord[],
  respond: Handler = (req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  },
) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const requestUrl = req.url;
    assert.ok(requestUrl, '请求 URL 必须存在');
    requests.push({
      url: requestUrl,
      method: req.method,
      headers: req.headers as Record<string, string>,
    });
    return respond(req, res);
  };
}

test('HTTP 探测：200/204/500/HEAD 与期望状态码', { skip: !PRIVATE_IP }, async () => {
  const requests: RequestRecord[] = [];
  await withHttp(
    captureHandler(requests, (req, res) => {
      const code = Number(
        new URL(req.url ?? '', 'http://localhost').searchParams.get('code') || 200,
      );
      res.writeHead(code, { 'content-type': 'text/plain' });
      res.end('body');
    }),
    async (server: ProbeServer) => {
      const ok = await probeHttp(privateUrl(server.port, '/?code=200'), { timeoutMs: 3000 });
      assert.equal(ok.ok, true);
      assert.equal(ok.httpStatus, 200);
      const noContent = await probeHttp(privateUrl(server.port, '/?code=204'), {
        expectedStatus: 204,
        timeoutMs: 3000,
      });
      assert.equal(noContent.ok, true);
      const mismatch = await probeHttp(privateUrl(server.port, '/?code=500'), {
        expectedStatus: 200,
        timeoutMs: 3000,
      });
      assert.equal(mismatch.ok, false);
      assert.equal(mismatch.errorType, 'http_status');
      assert.equal(mismatch.httpStatus, 500);
      const head = await probeHttp(privateUrl(server.port, '/?code=200'), {
        method: 'HEAD',
        timeoutMs: 3000,
      });
      assert.equal(head.ok, true);
      const headRequest = requests.at(-1);
      assert.ok(headRequest, '必须收到 HEAD 请求');
      assert.equal(headRequest.method, 'HEAD');
    },
  );
});

test(
  'HTTP 探测：固定 UA/Accept，无 Cookie/Authorization/自定义头/请求体',
  { skip: !PRIVATE_IP },
  async () => {
    const requests: RequestRecord[] = [];
    await withHttp(captureHandler(requests), async (server: ProbeServer) => {
      await probeHttp(privateUrl(server.port, '/headers'), {
        timeoutMs: 3000,
        deps: {},
      });
      const entry = requests.at(-1);
      assert.ok(entry, '必须收到请求');
      assert.match(entry.headers['user-agent'] ?? '', /^Subdeck-Monitor\//);
      assert.equal(entry.headers.accept, '*/*');
      assert.equal(entry.headers.cookie, undefined);
      assert.equal(entry.headers.authorization, undefined);
      assert.equal(entry.headers['content-length'], undefined);
      assert.equal(entry.headers['x-custom'], undefined);
    });
  },
);

test('HTTP 探测：302→200、5 跳成功、6 跳判 redirect', { skip: !PRIVATE_IP }, async () => {
  await withHttp(
    (req, res) => {
      const match = /^\/(chain(\d)|one)\/(\d+)$/.exec(req.url ?? '');
      if (!match) {
        res.writeHead(200);
        res.end('ok');
        return;
      }
      const limit = match[2] ? Number(match[2]) : 1;
      const index = Number(match[3]);
      if (index >= limit) {
        res.writeHead(200);
        res.end('done');
        return;
      }
      res.writeHead(302, { location: `/${match[1]}/${index + 1}` });
      res.end();
    },
    async (server: ProbeServer) => {
      const simple = await probeHttp(privateUrl(server.port, '/one/0'), { timeoutMs: 3000 });
      assert.equal(simple.ok, true);
      assert.equal(simple.redirects, 1);
      const five = await probeHttp(privateUrl(server.port, '/chain5/0'), { timeoutMs: 3000 });
      assert.equal(five.ok, true);
      assert.equal(five.redirects, 5);
      const six = await probeHttp(privateUrl(server.port, '/chain6/0'), {
        timeoutMs: 1000,
      });
      assert.equal(six.ok, false);
      assert.equal(six.errorType, 'redirect');
    },
  );
});

test('HTTP 探测：重定向到受禁地址判 blocked_target 且不连接', { skip: !PRIVATE_IP }, async () => {
  await withHttp(
    (req, res) => {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
    },
    async (server: ProbeServer) => {
      const result = await probeHttp(privateUrl(server.port, '/'), { timeoutMs: 2000 });
      assert.equal(result.ok, false);
      assert.equal(result.errorType, 'blocked_target');
    },
  );
});

test('HTTP 探测：DNS 重绑定在重定向跳转复检并阻断', { skip: !PRIVATE_IP }, async () => {
  await withHttp(
    (req, res) => {
      res.writeHead(302, { location: 'http://rebind-next.test/' });
      res.end();
    },
    async (server: ProbeServer) => {
      let calls = 0;
      const resolver = async () => {
        calls += 1;
        return calls === 1
          ? [{ address: PRIVATE_IP, family: 4 }]
          : [{ address: '127.0.0.1', family: 4 }];
      };
      const result = await probeHttp(`http://rebind.test:${server.port}/`, {
        timeoutMs: 2000,
        deps: { resolver },
      });
      assert.equal(result.ok, false);
      assert.equal(result.errorType, 'blocked_target');
    },
  );
});

test('HTTP 探测：拒绝/超时/1MiB 响应体', { skip: !PRIVATE_IP }, async () => {
  const big = Buffer.alloc(1024 * 1024, 0x61);
  const probeServer = await startHttpServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/slow') {
      setTimeout(() => {
        res.writeHead(200);
        res.end('late');
      }, 1000);
      return;
    }
    res.writeHead(200, { 'content-length': big.length });
    res.end(big);
  }, PRIVATE_IP);
  const refused = await startHttpServer(
    (req: IncomingMessage, res: ServerResponse) => res.end('x'),
    PRIVATE_IP,
  );
  const refusedPort = refused.port;
  await refused.close();
  try {
    const refusedResult = await probeHttp(privateUrl(refusedPort, '/'), { timeoutMs: 1000 });
    assert.equal(refusedResult.ok, false);
    assert.equal(refusedResult.errorType, 'refused');
    const timeout = await probeHttp(privateUrl(probeServer.port, '/slow'), { timeoutMs: 300 });
    assert.equal(timeout.ok, false);
    assert.equal(timeout.errorType, 'timeout');
    const large = await probeHttp(privateUrl(probeServer.port, '/'), { timeoutMs: 3000 });
    assert.equal(large.ok, true);
    assert.equal(large.httpStatus, 200);
  } finally {
    await probeServer.close();
  }
});

function opensslAvailable() {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function createCert(dir: string, { notBefore, notAfter, san }: CertOptions) {
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  const args = [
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
    '/CN=monitor-test',
    '-addext',
    `subjectAltName=${san || `IP:${PRIVATE_IP}`}`,
    '-addext',
    'basicConstraints=critical,CA:TRUE',
  ];
  if (notBefore && notAfter) args.push('-not_before', notBefore, '-not_after', notAfter);
  else args.push('-days', '30');
  execFileSync('openssl', args, { stdio: 'ignore' });
  return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
}

async function startHttps(pems: PemPair) {
  const server = https.createServer(pems, (req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, PRIVATE_IP, resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((r) => server.close(r as () => void)),
  };
}

const HAS_OPENSSL = opensslAvailable();

test('HTTPS：测试 CA 有效证书成功并记录到期', { skip: !PRIVATE_IP || !HAS_OPENSSL }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-MON-cert-'));
  const pems = createCert(dir, {});
  const server = await startHttps(pems);
  try {
    const result = await probeHttp(`https://${PRIVATE_IP}:${server.port}/`, {
      timeoutMs: 4000,
      deps: { ca: pems.cert },
    });
    assert.equal(result.ok, true);
    assert.ok(result.certExpiresAt, '应记录证书到期时间');
    assert.ok(Date.parse(result.certExpiresAt) > Date.now());
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'HTTPS：域名目标按原域名 SNI/证书校验，连接只用已校验 IP（一次解析）',
  { skip: !PRIVATE_IP || !HAS_OPENSSL },
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-MON-cert-'));
    const pems = createCert(dir, { san: 'DNS:monitor.test' });
    const server = await startHttps(pems);
    let lookups = 0;
    try {
      const result = await probeHttp(`https://monitor.test:${server.port}/`, {
        timeoutMs: 4000,
        deps: {
          ca: pems.cert,
          resolver: async () => {
            lookups += 1;
            return [{ address: PRIVATE_IP, family: 4 }];
          },
        },
      });
      assert.equal(result.ok, true);
      assert.ok(result.certExpiresAt);
      assert.equal(lookups, 1, '连接阶段不得二次 DNS');
      const wrong = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-MON-cert-'));
      const wrongPems = createCert(wrong, { san: 'DNS:other.test' });
      const wrongServer = await startHttps(wrongPems);
      try {
        const mismatch = await probeHttp(`https://monitor.test:${wrongServer.port}/`, {
          timeoutMs: 3000,
          deps: { ca: wrongPems.cert, resolver: async () => [{ address: PRIVATE_IP, family: 4 }] },
        });
        assert.equal(mismatch.ok, false);
        assert.equal(mismatch.errorType, 'tls');
      } finally {
        await wrongServer.close();
        fs.rmSync(wrong, { recursive: true, force: true });
      }
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'HTTPS：过期证书与不受信证书判 tls，且不能关闭校验',
  { skip: !PRIVATE_IP || !HAS_OPENSSL },
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-MON-cert-'));
    const validDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-MON-cert-'));
    const expired = createCert(dir, {
      notBefore: '20200101000000Z',
      notAfter: '20200201000000Z',
    });
    const valid = createCert(validDir, {});
    const expiredServer = await startHttps(expired);
    const validServer = await startHttps(valid);
    try {
      const expiredResult = await probeHttp(`https://${PRIVATE_IP}:${expiredServer.port}/`, {
        timeoutMs: 3000,
        deps: { ca: expired.cert },
      });
      assert.equal(expiredResult.ok, false);
      assert.equal(expiredResult.errorType, 'tls');
      const untrusted = await probeHttp(`https://${PRIVATE_IP}:${validServer.port}/`, {
        timeoutMs: 3000,
      });
      assert.equal(untrusted.ok, false);
      assert.equal(untrusted.errorType, 'tls');
    } finally {
      await expiredServer.close();
      await validServer.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(validDir, { recursive: true, force: true });
    }
  },
);

test(
  'HTTP 探测：AbortSignal 中止预检/挂起 DNS/挂起响应与响应体，不等待超时',
  { skip: !PRIVATE_IP },
  async () => {
    const pre = new AbortController();
    pre.abort();
    const before = await probeHttp(privateUrl(1), { timeoutMs: 5000, signal: pre.signal });
    assert.equal(before.ok, false);
    assert.equal(before.errorType, 'aborted');

    const dnsController = new AbortController();
    const dnsStarted = Date.now();
    const dnsPending = probeHttp('http://slow-dns.test/', {
      timeoutMs: 5000,
      deps: { resolver: () => new Promise(() => {}) },
      signal: dnsController.signal,
    });
    setTimeout(() => dnsController.abort(), 20);
    const dns = await dnsPending;
    assert.equal(dns.errorType, 'aborted');
    assert.ok(Date.now() - dnsStarted < 500, 'DNS 挂起应被中止');

    await withHttp(
      () => {},
      async (server: ProbeServer) => {
        const controller = new AbortController();
        const started = Date.now();
        const pending = probeHttp(privateUrl(server.port), {
          timeoutMs: 5000,
          signal: controller.signal,
        });
        setTimeout(() => controller.abort(), 30);
        const result = await pending;
        assert.equal(result.errorType, 'aborted');
        assert.ok(Date.now() - started < 800, '挂起响应不得等待 5s 超时');
      },
    );
    await withHttp(
      (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.write('partial');
      },
      async (server: ProbeServer) => {
        const controller = new AbortController();
        const started = Date.now();
        const pending = probeHttp(privateUrl(server.port), {
          timeoutMs: 5000,
          signal: controller.signal,
          assertions: { bodyContains: 'never' },
        });
        setTimeout(() => controller.abort(), 30);
        const result = await pending;
        assert.equal(result.errorType, 'aborted');
        assert.ok(Date.now() - started < 800, '挂起响应体不得等待超时');
      },
    );
  },
);
