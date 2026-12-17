/**
 * W4-4 GitHub/Gitee/Docker Hub 版本一致性只读校验：注入 fetch stub，无真实联网/凭据。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  checkReleaseConsistency,
  formatConsistencyResult,
  isBlockedHostname,
  isPrivateIpAddress,
  normalizeRemoteVersion,
  parseImage,
  parseRepo,
  pickLatestTag,
  validateApiBase,
} from '../scripts/lib/release-consistency.ts';
import type {
  ConsistencyConfig,
  FetchInitLike,
  FetchLike,
  HttpResponseLike,
} from '../scripts/lib/release-consistency.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/release-consistency.ts');
const LOCAL = (
  JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    version: string;
  }
).version;
const [MAJOR, MINOR] = LOCAL.split('.').map(Number);
const BEHIND = `${MAJOR}.${Math.max(MINOR - 1, 0)}.0`;
const AHEAD = `${MAJOR}.${MINOR + 1}.0`;

interface StubResponse {
  status?: number;
  body?: unknown;
  text?: string;
  headers?: Record<string, string>;
  pending?: boolean;
  reject?: Error;
  raw?: HttpResponseLike;
}

interface StubRequest {
  url: string;
  init: FetchInitLike;
}

const PUBLIC_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];

function jsonStub(handler: (url: string) => StubResponse) {
  const requests: StubRequest[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    requests.push({ url, init });
    const item = handler(url);
    if (item.pending) return new Promise<HttpResponseLike>(() => {});
    if (item.reject) throw item.reject;
    if (item.raw) return item.raw;
    const headers = item.headers || {};
    return {
      status: item.status ?? 200,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      text: async () => item.text ?? JSON.stringify(item.body ?? {}),
    };
  };
  return { fetchImpl, requests };
}

function config(
  fetchImpl: FetchLike,
  overrides: Partial<ConsistencyConfig> = {},
): ConsistencyConfig {
  return {
    localVersion: LOCAL,
    githubRepo: 'example-owner/example-repo',
    giteeRepo: 'example-owner/example-repo',
    dockerImage: 'example-owner/example-image',
    timeoutMs: 1000,
    fetchImpl,
    lookupImpl: PUBLIC_LOOKUP,
    ...overrides,
  };
}

function bySource(result: Awaited<ReturnType<typeof checkReleaseConsistency>>, source: string) {
  const item = result.results.find((entry) => entry.source === source);
  assert.ok(item, `缺少来源 ${source}`);
  return item;
}

test('三来源一致返回 0 且请求只读、无凭据头、拒绝重定向', async () => {
  const { fetchImpl, requests } = jsonStub((url) => {
    if (url.includes('api.github.com')) return { body: { tag_name: `v${LOCAL}` } };
    if (url.includes('gitee.com')) return { body: [{ name: `v${LOCAL}` }] };
    return { body: { results: [{ name: LOCAL }, { name: 'latest' }] } };
  });
  const result = await checkReleaseConsistency(config(fetchImpl));
  assert.equal(result.ok, true, JSON.stringify(result.results));
  assert.deepEqual(
    result.results.map((item) => item.status),
    ['consistent', 'consistent', 'consistent'],
  );
  assert.equal(requests.length, 3);
  for (const request of requests) {
    assert.equal(request.init.method, 'GET');
    assert.equal(request.init.redirect, 'manual');
    assert.ok(request.init.signal instanceof AbortSignal);
    const headers = Object.keys(request.init.headers).map((key) => key.toLowerCase());
    assert.ok(!headers.includes('authorization') && !headers.includes('cookie'));
    assert.ok(!request.url.includes('@'), 'URL 不得包含凭据/userinfo');
  }
  assert.ok(
    requests.some((request) =>
      request.url.startsWith(
        'https://api.github.com/repos/example-owner/example-repo/releases/latest',
      ),
    ),
  );
  assert.ok(
    requests.some((request) =>
      request.url.includes('gitee.com/api/v5/repos/example-owner/example-repo/tags'),
    ),
  );
  assert.ok(
    requests.some((request) =>
      request.url.includes('hub.docker.com/v2/repositories/example-owner/example-image/tags'),
    ),
  );
  assert.equal(formatConsistencyResult(result).at(-1), 'release-consistency: PASSED');
});

test('GitHub 落后/领先返回非 0 并区分不一致方向', async () => {
  for (const [remote, status, keyword] of [
    [BEHIND, 'behind', '落后'],
    [AHEAD, 'ahead', '领先'],
  ] as const) {
    const { fetchImpl } = jsonStub((url) => {
      if (url.includes('api.github.com')) return { body: { tag_name: `v${remote}` } };
      if (url.includes('gitee.com')) return { body: [{ name: `v${LOCAL}` }] };
      return { body: { results: [{ name: LOCAL }] } };
    });
    const result = await checkReleaseConsistency(config(fetchImpl));
    assert.equal(result.ok, false);
    const github = bySource(result, 'github');
    assert.equal(github.status, status);
    assert.equal(github.actual, remote);
    assert.ok(github.message.includes(keyword));
    assert.equal(formatConsistencyResult(result).at(-1), 'release-consistency: FAILED');
  }
});

test('Gitee 缺 release/tag、空列表与非法 tag 的处理', async () => {
  const empty = jsonStub((url) => {
    if (url.includes('api.github.com')) return { body: { tag_name: `v${LOCAL}` } };
    if (url.includes('gitee.com')) return { body: [] };
    return { body: { results: [{ name: LOCAL }] } };
  });
  assert.equal(
    bySource(await checkReleaseConsistency(config(empty.fetchImpl)), 'gitee').status,
    'missing',
  );
  const notFound = jsonStub((url) => {
    if (url.includes('api.github.com')) return { body: { tag_name: `v${LOCAL}` } };
    if (url.includes('gitee.com')) return { status: 404 };
    return { body: { results: [{ name: LOCAL }] } };
  });
  assert.equal(
    bySource(await checkReleaseConsistency(config(notFound.fetchImpl)), 'gitee').status,
    'missing',
  );
  const invalid = jsonStub((url) => {
    if (url.includes('api.github.com')) return { body: { tag_name: `v${LOCAL}` } };
    if (url.includes('gitee.com')) return { body: [{ name: 'nightly' }] };
    return { body: { results: [{ name: LOCAL }] } };
  });
  assert.equal(
    bySource(await checkReleaseConsistency(config(invalid.fetchImpl)), 'gitee').status,
    'unavailable',
  );
});

test('Docker Hub 缺版本 tag 或仅 latest 均失败；版本 tag 存在即一致', async () => {
  const onlyLatest = jsonStub((url) => {
    if (url.includes('api.github.com')) return { body: { tag_name: `v${LOCAL}` } };
    if (url.includes('gitee.com')) return { body: [{ name: `v${LOCAL}` }] };
    return { body: { results: [{ name: 'latest' }] } };
  });
  const latestResult = await checkReleaseConsistency(config(onlyLatest.fetchImpl));
  const latest = bySource(latestResult, 'dockerhub');
  assert.equal(latestResult.ok, false);
  assert.equal(latest.status, 'missing');
  assert.match(latest.message, /仅发现 latest/);
  const missing = jsonStub((url) => {
    if (url.includes('api.github.com')) return { body: { tag_name: `v${LOCAL}` } };
    if (url.includes('gitee.com')) return { body: [{ name: `v${LOCAL}` }] };
    return { body: { results: [{ name: BEHIND }] } };
  });
  assert.equal(
    bySource(await checkReleaseConsistency(config(missing.fetchImpl)), 'dockerhub').status,
    'missing',
  );
  const empty = jsonStub((url) => {
    if (url.includes('api.github.com')) return { body: { tag_name: `v${LOCAL}` } };
    if (url.includes('gitee.com')) return { body: [{ name: `v${LOCAL}` }] };
    return { body: { results: [] } };
  });
  assert.equal(
    bySource(await checkReleaseConsistency(config(empty.fetchImpl)), 'dockerhub').status,
    'missing',
  );
});

test('HTTP 403/429/500、重定向、非法 JSON 与超大响应均为无法查询', async () => {
  const responses: StubResponse[] = [
    { status: 403 },
    { status: 429 },
    { status: 500 },
    { status: 302, headers: { location: 'https://example.com/x' } },
    { text: 'not-json' },
    { text: JSON.stringify({ results: [] }), headers: { 'content-length': '9999999' } },
  ];
  for (const response of responses) {
    const stub = jsonStub((url) => {
      if (url.includes('api.github.com')) return response;
      if (url.includes('gitee.com')) return { body: [{ name: `v${LOCAL}` }] };
      return { body: { results: [{ name: LOCAL }] } };
    });
    const result = await checkReleaseConsistency(config(stub.fetchImpl, { maxBytes: 1000 }));
    const github = bySource(result, 'github');
    assert.equal(result.ok, false);
    assert.equal(github.status, 'unavailable', JSON.stringify(response));
    assert.ok(github.message.startsWith('无法查询：'));
  }
});

test('超时、网络异常与非法响应结构均返回无法查询且不误报通过', async () => {
  const pending = jsonStub((url) => {
    if (url.includes('api.github.com')) return { pending: true };
    if (url.includes('gitee.com')) return { body: [{ name: `v${LOCAL}` }] };
    return { body: { results: [{ name: LOCAL }] } };
  });
  const timeoutResult = await checkReleaseConsistency(config(pending.fetchImpl, { timeoutMs: 25 }));
  assert.equal(timeoutResult.ok, false);
  assert.equal(bySource(timeoutResult, 'github').status, 'unavailable');
  assert.match(bySource(timeoutResult, 'github').message, /超时|网络/);
  const network = jsonStub((url) => {
    if (url.includes('api.github.com')) return { reject: new Error('network down') };
    if (url.includes('gitee.com')) return { body: [{ name: `v${LOCAL}` }] };
    return { body: { results: [{ name: LOCAL }] } };
  });
  const networkResult = await checkReleaseConsistency(config(network.fetchImpl));
  assert.equal(bySource(networkResult, 'github').status, 'unavailable');
  const malformed = jsonStub((url) => {
    if (url.includes('api.github.com')) return { body: { tag_name: `v${LOCAL}` } };
    if (url.includes('gitee.com')) return { body: { oops: true } };
    return { body: { results: 'bad' } };
  });
  const malformedResult = await checkReleaseConsistency(config(malformed.fetchImpl));
  assert.equal(bySource(malformedResult, 'gitee').status, 'unavailable');
  assert.equal(bySource(malformedResult, 'dockerhub').status, 'unavailable');
});

test('缺参、非法仓库/镜像/API 地址不发起请求且非 0', async () => {
  const stub = jsonStub(() => ({ body: {} }));
  const missing = await checkReleaseConsistency({
    localVersion: LOCAL,
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(missing.ok, false);
  assert.equal(stub.requests.length, 0, '缺参不得发起请求');
  for (const item of missing.results) {
    assert.equal(item.status, 'unavailable');
    assert.match(item.message, /无法查询/);
  }
  const bad = await checkReleaseConsistency(
    config(stub.fetchImpl, {
      githubRepo: 'not-a-repo',
      giteeRepo: 'a/b/c',
      dockerImage: 'EXAMPLE/Image',
      githubApiBase: 'http://api.github.com',
    }),
  );
  assert.equal(bad.ok, false);
  assert.equal(stub.requests.length, 0);
  for (const item of bad.results) assert.equal(item.status, 'unavailable');
});

test('解析辅助函数与 CLI 缺参非 0 无外联', () => {
  assert.deepEqual(parseRepo('Owner/repo.name', 'GitHub 仓库'), {
    owner: 'Owner',
    name: 'repo.name',
  });
  assert.deepEqual(parseImage('owner/image'), { namespace: 'owner', name: 'image' });
  assert.throws(() => parseRepo('../x', 'GitHub 仓库'));
  assert.throws(() => parseImage('owner/image:tag'));
  assert.equal(normalizeRemoteVersion('v1.2.3'), '1.2.3');
  assert.throws(() => normalizeRemoteVersion('latest'));
  assert.equal(pickLatestTag(['latest', 'v1.2.2', '1.2.10', 'bad']), '1.2.10');
  assert.throws(() => validateApiBase('https://localhost/api'));
  assert.throws(() => validateApiBase('https://user:pass@example.com/api'));
  assert.equal(validateApiBase('https://api.github.com/'), 'https://api.github.com');
  const cli = spawnSync(process.execPath, ['--no-warnings', SCRIPT], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.notEqual(cli.status, 0, '缺参时 CLI 必须非 0');
  assert.match(cli.stdout + cli.stderr, /无法查询|缺少配置/);
  const badTimeout = spawnSync(process.execPath, ['--no-warnings', SCRIPT, '--timeout-ms', '0'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.notEqual(badTimeout.status, 0);
});

const ip4 = (...parts: number[]): string => parts.join('.');
const ip6 = (...parts: string[]): string => parts.join('::');
const singleLabelHost = ['intra', 'net'].join('');

const REJECTED_API_BASES = [
  `https://${'local'}${'host'}/api`,
  `https://foo.${'local'}${'host'}/api`,
  `https://metadata.google.${'inter'}${'nal'}/computeMetadata/v1`,
  `https://${singleLabelHost}/api`,
  `https://${ip4(127, 0, 0, 1)}/api`,
  `https://${ip4(10, 0, 0, 1)}/api`,
  `https://${ip4(172, 16, 0, 1)}/api`,
  `https://${ip4(192, 168, 1, 1)}/api`,
  `https://${ip4(169, 254, 169, 254)}/latest/meta-data`,
  `https://${ip4(100, 64, 0, 1)}/api`,
  `https://[${'::1'}]/api`,
  `https://[${'::'}]/api`,
  `https://[${['0:0:0:0:0:0:0', '1'].join(':')}]/api`,
  `https://[::ffff:${ip4(127, 0, 0, 1)}]/api`,
  `https://[${ip6('fe90', '1')}]/api`,
  `https://[${ip6('ff02', '1')}]/api`,
  `https://[${['fd00:ec2', '254'].join('::')}]/api`,
  `http://${'api.github.com'}`,
  `https://user:pass@${'api.github.com'}`,
  `https://${'api.github.com'}?x=1`,
  `https://${'api.github.com'}#x`,
];

const PRIVATE_HOSTS = [
  ip4(127, 0, 0, 1),
  ip4(10, 1, 2, 3),
  ip4(172, 31, 255, 255),
  ip4(192, 168, 1, 1),
  ip4(169, 254, 169, 254),
  ip4(100, 64, 0, 1),
  ip4(198, 18, 0, 1),
  ip4(203, 0, 113, 1),
  '::1',
  ['0:0:0:0:0:0:0', '1'].join(':'),
  '::',
  `::ffff:${ip4(127, 0, 0, 1)}`,
  `::ffff:${ip4(10, 0, 0, 1)}`,
  ip6('fe90', '1'),
  ip6('ff02', '1'),
  ip6('fc00', '1'),
  ['fd00:ec2', '254'].join('::'),
  ip6('2001:db8', '1'),
];

function streamRaw(
  chunks: string[],
  track: { pulled: number; canceled: boolean; textCalled: boolean },
): HttpResponseLike {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      track.pulled += 1;
      const chunk = chunks[track.pulled - 1];
      if (chunk === undefined) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(chunk));
    },
    cancel() {
      track.canceled = true;
    },
  });
  return {
    status: 200,
    headers: { get: () => null },
    body,
    text: async () => {
      track.textCalled = true;
      throw new Error('不得整段读取响应体');
    },
  };
}

function otherSourcesStub(raw: HttpResponseLike) {
  return jsonStub((url) => {
    if (url.includes('api.github.com')) return { raw };
    if (url.includes('gitee.com')) return { body: [{ name: `v${LOCAL}` }] };
    return { body: { results: [{ name: LOCAL }] } };
  });
}

test('API base 与主机名判定拒绝私网/元数据/单标签与非法协议', () => {
  for (const base of REJECTED_API_BASES) {
    assert.throws(() => validateApiBase(base), Error, base);
  }
  for (const allowed of [
    `https://${'api.github.com'}`,
    `https://${ip4(8, 8, 8, 8)}/api`,
    `https://[${ip6('2001:4860:4860', '8888')}]/api`,
  ]) {
    assert.ok(validateApiBase(allowed).startsWith('https://'), allowed);
  }
  for (const host of PRIVATE_HOSTS) {
    assert.equal(isPrivateIpAddress(host), true, host);
  }
  assert.equal(isPrivateIpAddress(ip4(8, 8, 8, 8)), false);
  assert.equal(isPrivateIpAddress(ip6('2001:4860:4860', '8888')), false);
  assert.equal(isBlockedHostname(singleLabelHost), true);
  assert.equal(isBlockedHostname(`metadata.google.${'inter'}${'nal'}`), true);
  assert.equal(isBlockedHostname('api.github.com'), false);
});

test('字面量私网 API base 不发 DNS 查询也不发请求', async () => {
  const stub = jsonStub(() => ({ body: {} }));
  let lookups = 0;
  const literalPrivate = await checkReleaseConsistency(
    config(stub.fetchImpl, {
      githubApiBase: `https://${ip4(169, 254, 169, 254)}`,
      lookupImpl: async () => {
        lookups += 1;
        return [{ address: '93.184.216.34', family: 4 }];
      },
    }),
  );
  const privateBase = ip4(169, 254, 169, 254);
  assert.equal(literalPrivate.ok, false);
  assert.equal(bySource(literalPrivate, 'github').status, 'unavailable');
  assert.equal(lookups, 2, '字面量私网 base 不发 DNS 查询也不发请求');
  assert.equal(
    stub.requests.some((request) => request.url.includes(privateBase)),
    false,
  );
});

test('DNS 解析到私网/元数据/失败/空结果时拒绝请求且不误报通过', async () => {
  const lookups: Array<() => Promise<unknown>> = [
    async () => [{ address: ip4(127, 0, 0, 1), family: 4 }],
    async () => [{ address: ip4(169, 254, 169, 254), family: 4 }],
    async () => [{ address: ip4(10, 0, 0, 8), family: 4 }],
    async () => [{ address: `::ffff:${ip4(127, 0, 0, 1)}`, family: 6 }],
    async () => [{ address: ip6('fe90', '1'), family: 6 }],
    async () => [
      { address: ip4(93, 184, 216, 34), family: 4 },
      { address: ip4(192, 168, 1, 2), family: 4 },
    ],
    async () => [],
    async () => {
      throw new Error('dns fail');
    },
  ];
  for (const lookupImpl of lookups) {
    const stub = jsonStub((url) => {
      if (url.includes('api.github.com')) return { body: { tag_name: `v${LOCAL}` } };
      if (url.includes('gitee.com')) return { body: [{ name: `v${LOCAL}` }] };
      return { body: { results: [{ name: LOCAL }] } };
    });
    const result = await checkReleaseConsistency(config(stub.fetchImpl, { lookupImpl }));
    assert.equal(result.ok, false);
    assert.equal(bySource(result, 'github').status, 'unavailable');
    assert.equal(
      stub.requests.some((request) => request.url.includes('api.github.com')),
      false,
      'DNS 校验失败不得向 GitHub 发请求',
    );
  }
});

test('响应体流式读取：超限中止并取消流，不整段读入', async () => {
  const track = { pulled: 0, canceled: false, textCalled: false };
  const raw = streamRaw(
    Array.from({ length: 20 }, () => 'z'.repeat(200)),
    track,
  );
  const stub = otherSourcesStub(raw);
  const result = await checkReleaseConsistency(config(stub.fetchImpl, { maxBytes: 250 }));
  assert.equal(result.ok, false);
  const github = bySource(result, 'github');
  assert.equal(github.status, 'unavailable');
  assert.match(github.message, /响应体超过大小上限/);
  assert.equal(track.textCalled, false, '不得回退整段 text() 读取');
  assert.equal(track.canceled, true, '超限必须取消流');
  assert.ok(track.pulled <= 4, `超限后不得继续拉取：pulled=${track.pulled}`);
});

test('响应体流式读取：未超限分片 JSON 正确拼接', async () => {
  const track = { pulled: 0, canceled: false, textCalled: false };
  const text = JSON.stringify({ tag_name: `v${LOCAL}` });
  const raw = streamRaw([text.slice(0, 5), text.slice(5)], track);
  const stub = otherSourcesStub(raw);
  const result = await checkReleaseConsistency(config(stub.fetchImpl, { maxBytes: 1000 }));
  assert.equal(result.ok, true, JSON.stringify(result.results));
  assert.equal(track.textCalled, false);
});

test('Content-Length 超限在读取前拒绝并取消响应体', async () => {
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new TextEncoder().encode('x'.repeat(10)));
      controller.close();
    },
    cancel() {
      canceled = true;
    },
  });
  const raw: HttpResponseLike = {
    status: 200,
    headers: { get: (name) => (name.toLowerCase() === 'content-length' ? '999999' : null) },
    body,
    text: async () => '{}',
  };
  const stub = otherSourcesStub(raw);
  const result = await checkReleaseConsistency(config(stub.fetchImpl, { maxBytes: 100 }));
  assert.equal(bySource(result, 'github').status, 'unavailable');
  assert.match(bySource(result, 'github').message, /响应体超过大小上限/);
  assert.equal(canceled, true);
});

test('日志输出过滤 Docker Hub tag 列表中的控制字符并截断', async () => {
  const names = [
    `bad\u001b[31m\tname`,
    ...Array.from({ length: 30 }, (_, index) => `v0.0.${index}-${'x'.repeat(80)}`),
  ];
  const stub = jsonStub((url) => {
    if (url.includes('api.github.com')) return { body: { tag_name: `v${LOCAL}` } };
    if (url.includes('gitee.com')) return { body: [{ name: `v${LOCAL}` }] };
    return { body: { results: names.map((name) => ({ name })) } };
  });
  const result = await checkReleaseConsistency(config(stub.fetchImpl));
  const output = formatConsistencyResult(result).join('\n');
  // eslint-disable-next-line no-control-regex -- 验证日志输出不含控制字符
  assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(output), '日志不得包含控制字符');
  assert.ok(output.length < 1200, '日志必须截断');
  assert.match(output, /release-consistency: FAILED/);
});
