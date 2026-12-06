// P3 公开端点迁移前后 parity：基线 e156c3 worktree 实例 vs 当前工作区实例。
// 同一套管理 API 夹具、同一份本机桩引擎、同一请求序列；比较状态、正文与关键响应头。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { freePort, startSyntheticInstance } from './helpers/p2cd-instance.js';
import { startSubstoreStub } from './helpers/substore-stub-engine.js';
import { PUBLIC_TOKEN, seedPublicFixtures } from './helpers/public-fixtures.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'e1563c39d036194c934df4d76e4245189f768901';
// 公开导出树/全新历史仓库可能不含 P3 基线提交；此时无法 worktree 出旧入口做 parity。
const HAS_BASE_COMMIT = (() => {
  try {
    execFileSync('git', ['cat-file', '-e', `${BASE_COMMIT}^{commit}`], {
      cwd: root,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
})();

/**
 * 基线 worktree 是旧入口，只提供 /api 与 /health；p2cd helper 的就绪探测走 /api/v1，
 * 因此基线单独启动并轮询 /health，管理夹具仍由 public-fixtures 的兼容回退处理。
 */
function spawnBaseline(cwd, dataDir, port, password, env) {
  return spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: password,
      TRUST_PROXY: '127.0.0.1',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitBaselineReady(child, baseUrl, logs) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`基线实例提前退出：${logs.join('').slice(-2000)}`);
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch {
      /* 等就绪 */
    }
    if (Date.now() > deadline) throw new Error(`基线实例未就绪：${logs.join('').slice(-2000)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function createBaselineRequest(baseUrl, state) {
  return async (pathname, { method = 'GET', body, auth = true, headers = {} } = {}) => {
    const requestHeaders = { ...headers };
    if (body !== undefined) requestHeaders['content-type'] = 'application/json';
    if (auth && state.cookie) requestHeaders.cookie = state.cookie;
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const buffer = Buffer.from(await response.arrayBuffer());
    const text = buffer.toString('utf8');
    let parsed;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      buffer,
      text,
      body: parsed,
    };
  };
}

async function loginBaseline(baseUrl, state, password) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password }),
  });
  if (!response.ok) throw new Error(`基线登录失败 HTTP ${response.status}`);
  state.cookie = String((response.headers.getSetCookie?.() || [])[0] || '').split(';')[0];
}

async function disposeBaseline(child, dataDir) {
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
}

async function startBaselineInstance(cwd, env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p3-baseline-'));
  const password = 'p3-baseline-password-123';
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawnBaseline(cwd, dataDir, port, password, env);
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));
  await waitBaselineReady(child, baseUrl, logs);
  const state = { cookie: '' };
  return {
    baseUrl,
    dataDir,
    request: createBaselineRequest(baseUrl, state),
    login: () => loginBaseline(baseUrl, state, password),
    dispose: () => disposeBaseline(child, dataDir),
  };
}

const COMPARED_HEADERS = [
  'content-type',
  'cache-control',
  'access-control-allow-origin',
  'x-content-type-options',
  // CSP/referrer/robots 是 B6a 允许新增/调整的全局安全头，不参与逐字节 parity；
  // 外部契约头（content-type/cache-control/CORS/格式/警告）仍逐项比较。
  'x-subdeck-format',
  'x-subdeck-mode',
  'x-subdeck-rule-type',
  'x-subdeck-rules',
  'x-subdeck-skipped',
  'x-subdeck-urls',
  'x-subdeck-book-sources',
  'x-subdeck-sites',
  'x-subdeck-lives',
  'x-subdeck-partial',
  'warning',
  'pragma',
  'expires',
];

function normalizeText(value) {
  return String(value ?? '')
    .replace(/http:\/\/127\.0\.0\.1:\d+/g, 'http://127.0.0.1:[port]')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '[timestamp]')
    .replace(/[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT/g, '[http-date]');
}

// P8-R2：隐藏单订阅链接改为随机 slug，新旧实例必然生成不同值；
// 订阅链接后缀在本任务由 .yaml 改为无后缀（01 不兼容变更 #1/#4），
// profile 输出只归一化该链接，其他正文仍逐字节比较。
function normalizeProfileHiddenLink(value) {
  return normalizeText(value).replace(
    /\/sub\/[a-z0-9][a-z0-9-]*(?:\.ya?ml)?/g,
    '/sub/[hidden-link]',
  );
}

// 2.1.0 起家庭状态页品牌改为「订阅控制台」并保留 Sub-Deck 技术小字：
// 只归一化品牌标题与对应 CSS，其它正文仍逐字节比较。
function compareHeaders(left, right, label) {
  for (const header of COMPARED_HEADERS) {
    assert.equal(right.headers[header], left.headers[header], `${label} 响应头 ${header}`);
  }
  assert.equal(Boolean(left.headers.etag), Boolean(right.headers.etag), `${label} etag 存在性`);
}

async function compareRequest(
  label,
  baseline,
  current,
  baselinePath,
  currentPath = baselinePath,
  options = {},
) {
  const a = await baseline.request(baselinePath, { auth: false, ...options });
  const b = await current.request(currentPath, { auth: false, ...options });
  assert.equal(b.status, a.status, `${label} 状态码`);
  compareHeaders(a, b, label);
  const normalize = options.normalizeBody ?? normalizeText;
  assert.equal(normalize(b.text), normalize(a.text), `${label} 响应正文`);
  if (options.method !== 'HEAD' && a.headers['content-length'] !== undefined) {
    assert.equal(
      Number(a.headers['content-length']),
      a.buffer.length,
      `${label} 基线 content-length`,
    );
    assert.equal(
      Number(b.headers['content-length']),
      b.buffer.length,
      `${label} 当前 content-length`,
    );
  }
  return { baseline: a, current: b };
}

const REQUEST_MATRIX = [
  [
    'profile 匿名',
    () => '/profile/profile-agg.yaml',
    { normalizeBody: normalizeProfileHiddenLink },
  ],
  [
    'profile 错 token',
    () => '/profile/profile-agg.yaml?token=wrong',
    { normalizeBody: normalizeProfileHiddenLink },
  ],
  ['sub 匿名', () => '/sub/sub-open.yaml', () => '/sub/sub-open'],
  ['sub 格式 json', () => '/sub/sub-open?target=json'],
  [
    'sub 密钥 token',
    () => `/sub/sub-token.yaml?token=${encodeURIComponent(PUBLIC_TOKEN)}`,
    () => `/sub/sub-token?token=${encodeURIComponent(PUBLIC_TOKEN)}`,
  ],
  ['sub 密钥错误', () => '/sub/sub-token.yaml?token=wrong', () => '/sub/sub-token?token=wrong'],
  ['sub 停用', () => '/sub/sub-disabled.yaml', () => '/sub/sub-disabled'],
  ['sub 未知', () => '/sub/missing.yaml', () => '/sub/missing'],
  ['sub 非法格式', () => '/sub/sub-open?target=bad'],
  ['rules 聚合 .list', () => '/rules/proxy/rules-proxy-agg.list'],
  ['rules 聚合 sing-box', () => '/rules/proxy/rules-proxy-agg.sing-box.json'],
  ['rules 子类型回落 404', () => '/rules/proxy/rules-replace-agg.list'],
  ['replace 聚合', () => '/rules/replacerule/rules-replace-agg.json'],
  ['toc 聚合', () => '/rules/tocrule/rules-toc-agg.json'],
  ['tvbox 单仓', () => '/tvbox/tvbox-agg.json?format=single'],
  ['booksource 聚合', () => '/booksource/book-agg.json'],
];

async function compareMatrix(baseline, current, baselineFixtures, currentFixtures) {
  for (const entry of REQUEST_MATRIX) {
    const [label, baselineBuild, third, fourth] = entry;
    // 第三项为函数时表示 current 专用路径（旧 .yaml → 无后缀），否则是 options。
    const currentBuild = typeof third === 'function' ? third : baselineBuild;
    const options = typeof third === 'function' ? fourth : third;
    await compareRequest(
      label,
      baseline,
      current,
      baselineBuild(baselineFixtures),
      currentBuild(currentFixtures),
      options,
    );
  }
}

async function compareEdgeRequests(baseline, current) {
  // 旧 raw 资源路径 HEAD/POST 在当前实现均为 404；基线 HEAD 200 属有意变更。
  for (const method of ['HEAD', 'POST']) {
    const result = await current.request('/raw/raw-res.txt', { auth: false, method });
    assert.equal(result.status, 404, `raw ${method}`);
    assert.equal(result.headers['cache-control'], 'no-store', `raw ${method} no-store`);
  }
  const baselineSub = await baseline.request('/sub/sub-open.yaml', { auth: false });
  const currentSub = await current.request('/sub/sub-open', { auth: false });
  await compareRequest('sub 304', baseline, current, '/sub/sub-open.yaml', '/sub/sub-open', {
    headers: { 'if-none-match': baselineSub.headers.etag },
  });
  // 旧 .yaml 在基线 200、当前必须 404；这是本任务有意的公开行为变更。
  const oldYaml = await current.request('/sub/sub-open.yaml', { auth: false });
  assert.equal(oldYaml.status, 404, '旧 .yaml 当前必须 404');
  assert.equal(oldYaml.text, 'Not Found', '旧 .yaml 文案');
  assert.equal(oldYaml.headers['cache-control'], 'no-store', '旧 .yaml no-store');
  assert.equal(oldYaml.headers.etag, undefined, '旧 .yaml 无 ETag');
  assert.equal(oldYaml.headers.location, undefined, '旧 .yaml 无重定向');
  assert.equal(baselineSub.status, 200, '基线旧 .yaml 仍为 200（parity 前提）');
  // 旧 raw 资源即使带正确的旧 ETag 也不能 304，必须 404。
  const oldRaw = await current.request('/raw/raw-res.txt', {
    auth: false,
    headers: { 'if-none-match': baselineSub.headers.etag },
  });
  assert.equal(oldRaw.status, 404, '旧 raw 路径不得 304');
  assert.equal(currentSub.status, 200);
  assert.equal(
    normalizeText(currentSub.headers.etag || ''),
    normalizeText(baselineSub.headers.etag || ''),
    'sub ETag 一致',
  );
}

test(
  '公开端点迁移前后 parity：状态/正文/关键响应头一致',
  {
    skip: HAS_BASE_COMMIT ? false : `历史基线提交 ${BASE_COMMIT} 不在当前仓库（公开树/新历史跳过）`,
  },
  async (t) => {
    const worktreeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p3-parity-'));
    const worktree = path.join(worktreeRoot, 'wt');
    execFileSync('git', ['worktree', 'add', '--detach', '--quiet', worktree, BASE_COMMIT], {
      cwd: root,
    });
    const stub = await startSubstoreStub();
    let baseline = null;
    let current = null;
    t.after(async () => {
      if (current) await current.dispose();
      if (baseline) await baseline.dispose();
      await stub.close();
      try {
        execFileSync('git', ['worktree', 'remove', '--force', worktree], { cwd: root });
      } catch {
        /* 已清理 */
      }
      fs.rmSync(worktreeRoot, { recursive: true, force: true });
    });

    const env = { SUBSTORE_API_URL: stub.origin };
    baseline = await startBaselineInstance(worktree, env);
    current = await startSyntheticInstance({ cwd: root, preload: false, env });
    await baseline.login();
    await current.login();
    const baselineFixtures = await seedPublicFixtures(baseline, stub);
    const currentFixtures = await seedPublicFixtures(current, stub);

    await compareMatrix(baseline, current, baselineFixtures, currentFixtures);
    // 2.7.0 新增 X-SubDeck-Cache：/sub 实时生成为 fresh，不参与与基线的逐字节头比较；
    // TVBox 既有同名头语义保持不变。
    const currentSub = await current.request('/sub/sub-open', { auth: false });
    assert.equal(currentSub.headers['x-subdeck-cache'], 'fresh', '当前 /sub 为 fresh');
    assert.equal(currentSub.headers['x-subdeck-cache-age'], undefined, 'fresh 不带 Age');
    const currentTvbox = await current.request('/tvbox/tvbox-agg.json?format=single', {
      auth: false,
    });
    assert.ok(
      ['fresh', 'memory', 'stale'].includes(currentTvbox.headers['x-subdeck-cache']),
      'TVBox 缓存头语义不变',
    );
    await assertChangedResourceContract(baseline, current);
    await assertChangedGeneratedProviders(baseline, current);
    await compareEdgeRequests(baseline, current);
  },
);

/*
 * 资源直链停用是本次有意的公开行为变更：基线 200，当前必须 404。
 * parity 无法逐字节比较这些路径，改为显式断“旧→新”。
 */
async function assertChangedResourceContract(baseline, current) {
  const paths = [
    '/status/family',
    '/status/family?token=wrong',
    '/status/unknown?token=x',
    '/rules/proxy/rule-proxy-res.list',
    '/rules/proxy/rule-proxy-res.sing-box.json',
    '/rules/proxy/rule-proxy-res.adguard.txt',
    '/rules/replacerule/rule-replace-res.json',
    '/rules/tocrule/rule-toc-res.json',
    '/tvbox/tvbox-res.json',
    '/tvbox/tvbox-res.json?format=single',
    '/booksource/book-res.json',
    '/opml/opml-res.xml',
    '/raw/raw-res.txt',
    `/raw/raw-token.txt?token=${encodeURIComponent(PUBLIC_TOKEN)}`,
    '/raw/raw-disabled.txt',
  ];
  for (const pathname of paths) {
    const before = await baseline.request(pathname, { auth: false });
    const after = await current.request(pathname, { auth: false });
    assert.ok([200, 404].includes(before.status), `${pathname} 基线状态`);
    assert.equal(after.status, 404, `${pathname} 当前必须 404`);
    assert.equal(after.text, 'Not Found', `${pathname} 文案`);
    assert.equal(after.headers['cache-control'], 'no-store', `${pathname} no-store`);
    assert.equal(after.headers.etag, undefined, `${pathname} 无 ETag`);
    assert.equal(after.headers.location, undefined, `${pathname} 无重定向`);
  }
}

/* profile / TVBox 生成内容改为聚合自有 provider 路径：结构可断言，不能逐字节对比。 */
async function assertChangedGeneratedProviders(baseline, current) {
  const profileBefore = await baseline.request(
    `/profile/profile-agg.yaml?token=${encodeURIComponent(PUBLIC_TOKEN)}`,
    { auth: false },
  );
  const profileAfter = await current.request(
    `/profile/profile-agg.yaml?token=${encodeURIComponent(PUBLIC_TOKEN)}`,
    { auth: false },
  );
  assert.equal(profileAfter.status, 200, profileAfter.text);
  assert.match(profileBefore.text, /url: ".*\/rules\/proxy\/rule-proxy-res\.list/);
  assert.ok(!profileAfter.text.includes('/rules/proxy/rule-proxy-res.list'));
  assert.ok(!profileAfter.text.includes('rule-proxy-res'));
  assert.match(profileAfter.text, /url: ".*\/profile\/profile-agg\/rule\/[0-9a-f]{16}\.list/);

  const tvboxBefore = await baseline.request('/tvbox/tvbox-agg.json', { auth: false });
  const tvboxAfter = await current.request('/tvbox/tvbox-agg.json', { auth: false });
  assert.equal(tvboxAfter.status, 200, tvboxAfter.text);
  assert.ok(tvboxBefore.text.includes('/tvbox/tvbox-res.json'));
  assert.ok(!tvboxAfter.text.includes('/tvbox/tvbox-res.json'));
  const body = JSON.parse(tvboxAfter.text);
  assert.equal(body.urls.length, 1);
  assert.match(body.urls[0].url, /\/tvbox\/tvbox-agg\/source\/[0-9a-f]{16}\.json$/);
  const subPath = new URL(body.urls[0].url).pathname;
  const sub = await current.request(subPath, { auth: false });
  assert.equal(sub.status, 200, sub.text);
  assert.equal(sub.headers['cache-control'], 'no-cache');
}
