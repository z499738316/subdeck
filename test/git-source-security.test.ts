import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { GitSourceInput, ParsedGitSource } from '../src/modules/plugin-host/git-source.js';
import {
  downloadGitArchive,
  fetchGitRawFile,
  gitManifestPath,
  parseGitSource,
  resolveGitRef,
  validateRef,
  validateRepoPath,
  validateRepoUrl,
} from '../src/modules/plugin-host/git-source.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_FILE = path.join(ROOT, 'src', 'modules', 'plugin-host', 'git-source.ts');
const COMMIT = 'a'.repeat(40);
const COMMIT2 = 'b'.repeat(40);
const GITHUB_URL = 'https://github.com/example/plugin-repo';
const GITEE_URL = 'https://gitee.com/example/plugin-repo';
const GITHUB = parseGitSource({ repoUrl: GITHUB_URL });
const GITEE = parseGitSource({ repoUrl: GITEE_URL });

type FetchStub = (url: string, init?: RequestInit) => Promise<Response>;
interface FetchCall {
  url: string;
  init?: RequestInit;
}
interface PluginErrorShape extends Error {
  status?: number;
  extra?: { code?: string };
}

const VALID_URL_CASES: Array<[string, 'github' | 'gitee', string, string, string]> = [
  [GITHUB_URL, 'github', 'example', 'plugin-repo', GITHUB_URL],
  [`${GITHUB_URL}/`, 'github', 'example', 'plugin-repo', GITHUB_URL],
  [`${GITHUB_URL}.git`, 'github', 'example', 'plugin-repo', GITHUB_URL],
  [
    'https://github.com/example/PLAYER.GIT',
    'github',
    'example',
    'PLAYER',
    'https://github.com/example/PLAYER',
  ],
  [
    'https://GITHUB.COM/Example/Plugin-Repo',
    'github',
    'Example',
    'Plugin-Repo',
    'https://github.com/Example/Plugin-Repo',
  ],
  ['HTTPS://github.com/example/plugin-repo', 'github', 'example', 'plugin-repo', GITHUB_URL],
  ['https://github.com:443/example/plugin-repo', 'github', 'example', 'plugin-repo', GITHUB_URL],
  [GITEE_URL, 'gitee', 'example', 'plugin-repo', GITEE_URL],
  ['https://gitee.com:443/example/plugin-repo.git', 'gitee', 'example', 'plugin-repo', GITEE_URL],
  ['https://github.com/-weird/repo', 'github', '-weird', 'repo', 'https://github.com/-weird/repo'],
  ['https://github.com/owner/a..b', 'github', 'owner', 'a..b', 'https://github.com/owner/a..b'],
  ['https://github.com/owner/...', 'github', 'owner', '...', 'https://github.com/owner/...'],
  [
    `https://github.com/${'a'.repeat(100)}/${'b'.repeat(100)}`,
    'github',
    'a'.repeat(100),
    'b'.repeat(100),
    `https://github.com/${'a'.repeat(100)}/${'b'.repeat(100)}`,
  ],
];

const INVALID_URL_CASES: Array<[unknown, string]> = [
  [null, '仓库地址格式无效'],
  [undefined, '仓库地址格式无效'],
  [42, '仓库地址格式无效'],
  [{}, '仓库地址格式无效'],
  ['', '仓库地址格式无效'],
  ['x'.repeat(301), '仓库地址格式无效'],
  [' https://github.com/o/r', '仓库地址包含非法字符'],
  ['https://github.com/o/r ', '仓库地址包含非法字符'],
  ['https://github.com/o/r\n', '仓库地址包含非法字符'],
  ['https://github.com/o/r\tx', '仓库地址包含非法字符'],
  ['https://github.com/o/\u0000r', '仓库地址包含非法字符'],
  ['https://github.com/o/\u007fr', '仓库地址包含非法字符'],
  ['http://github.com/o/r', '仓库地址只支持公开 HTTPS 地址'],
  ['ftp://github.com/o/r', '仓库地址只支持公开 HTTPS 地址'],
  ['javascript:alert(1)', '仓库地址只支持公开 HTTPS 地址'],
  ['file:///tmp/x', '仓库地址只支持公开 HTTPS 地址'],
  ['https://user@github.com/o/r', '仓库地址不能包含凭据'],
  ['https://user:pass@github.com/o/r', '仓库地址不能包含凭据'],
  ['https://user%40x@github.com/o/r', '仓库地址不能包含凭据'],
  ['https://:pass@github.com/o/r', '仓库地址不能包含凭据'],
  ['https://github.com/o/r?x=1', '仓库地址不能包含查询串或片段'],
  ['https://github.com/o/r?token=secret', '仓库地址不能包含查询串或片段'],
  ['https://github.com/o/r#frag', '仓库地址不能包含查询串或片段'],
  ['https://github.com/o/r#secret', '仓库地址不能包含查询串或片段'],
  ['https://github.com:8443/o/r', '仓库地址不支持自定义端口'],
  ['https://gitlab.example/o/r', '仅支持 GitHub 或 Gitee 公开仓库'],
  ['https://www.github.com/o/r', '仅支持 GitHub 或 Gitee 公开仓库'],
  ['https://api.github.com/o/r', '仅支持 GitHub 或 Gitee 公开仓库'],
  ['https://github.com.evil.example/o/r', '仅支持 GitHub 或 Gitee 公开仓库'],
  ['https://raw.githubusercontent.com/o/r', '仅支持 GitHub 或 Gitee 公开仓库'],
  ['https://127.0.0.1/o/r', '仅支持 GitHub 或 Gitee 公开仓库'],
  ['https://[::1]/o/r', '仅支持 GitHub 或 Gitee 公开仓库'],
  ['https://localhost/o/r', '仅支持 GitHub 或 Gitee 公开仓库'],
  ['https://github.com/o', '仓库地址需为 https://<平台>/<owner>/<repo>'],
  ['https://github.com/o/r/extra', '仓库地址需为 https://<平台>/<owner>/<repo>'],
  ['https://github.com/o//r', '仓库地址需为 https://<平台>/<owner>/<repo>'],
  ['https://github.com/./r', '仓库地址需为 https://<平台>/<owner>/<repo>'],
  ['https://github.com/o/..', '仓库地址需为 https://<平台>/<owner>/<repo>'],
  ['https://github.com/o/.', '仓库地址需为 https://<平台>/<owner>/<repo>'],
  ['https://github.com/%2e%2e/r', '仓库地址需为 https://<平台>/<owner>/<repo>'],
  ['https://github.com/o/r%20x', '仓库名称格式无效'],
  ['https://github.com/o/r%2Fx', '仓库名称格式无效'],
  ['https://github.com/o@evil/r', '仓库名称格式无效'],
  [`https://github.com/${'a'.repeat(101)}/r`, '仓库名称格式无效'],
  [`https://github.com/o/${'b'.repeat(101)}`, '仓库名称格式无效'],
  ['https://github.com/o/.git', '仓库名称格式无效'],
];

const PATH_VALID_CASES: Array<[unknown, string]> = [
  [undefined, ''],
  [null, ''],
  ['', ''],
  ['   ', ''],
  ['plugins/x', 'plugins/x'],
  [' plugins/x ', 'plugins/x'],
  ['a/b', 'a/b'],
  ['a b', 'a b'],
  ['😀', '😀'],
  ['x'.repeat(200), 'x'.repeat(200)],
];

const PATH_INVALID_CASES: Array<[unknown, string]> = [
  ['/abs', '仓库内路径必须是相对路径'],
  ['a\\b', '仓库内路径必须是相对路径'],
  ['\\a', '仓库内路径必须是相对路径'],
  ['a\\', '仓库内路径必须是相对路径'],
  ['../outside', '插件包条目路径非法'],
  ['a/../b', '插件包条目路径非法'],
  ['./a', '插件包条目路径非法'],
  ['.', '插件包条目路径非法'],
  ['..', '插件包条目路径非法'],
  ['a//b', '插件包条目路径非法'],
  ['a/./b', '插件包条目路径非法'],
  ['a/.', '插件包条目路径非法'],
  ['a/..', '插件包条目路径非法'],
  ['a\tb', '插件包条目路径非法'],
  ['a\nb', '插件包条目路径非法'],
  ['a\u0000b', '插件包条目路径非法'],
  ['a\u007fb', '插件包条目路径非法'],
  ['x'.repeat(201), '仓库内路径格式无效'],
  [' '.repeat(201), '仓库内路径格式无效'],
  [42, '仓库内路径格式无效'],
  [{}, '仓库内路径格式无效'],
];

const REF_VALID_CASES: Array<[unknown, string]> = [
  [undefined, ''],
  [null, ''],
  ['', ''],
  ['main', 'main'],
  ['v1.2.3', 'v1.2.3'],
  ['feature/x', 'feature/x'],
  ['FEATURE/X', 'FEATURE/X'],
  ['refs/heads/main', 'refs/heads/main'],
  ['a_b', 'a_b'],
  ['a-b', 'a-b'],
  ['a.b', 'a.b'],
  ['a.', 'a.'],
  ['1/2', '1/2'],
  [' v1.0 ', 'v1.0'],
  ['a'.repeat(40), 'a'.repeat(40)],
  ['A'.repeat(40), 'A'.repeat(40)],
  ['g'.repeat(40), 'g'.repeat(40)],
  ['a'.repeat(100), 'a'.repeat(100)],
];

const REF_INVALID_CASES: unknown[] = [
  ' ',
  'a'.repeat(101),
  'a..b',
  'a//b',
  'a/',
  '/a',
  '.a',
  '-weird',
  'bad ref',
  'bad\tref',
  'bad\nref',
  'main@1',
  'main~1',
  'main^',
  'main:',
  'main?',
  'main#',
  'a%2Fb',
  'é',
  42,
  {},
];

const BAD_SOURCE_INPUTS: unknown[] = [
  { repoUrl: 'http://github.com/o/r' },
  { repoUrl: 'https://user:pass@github.com/o/r' },
  { repoUrl: 'https://github.com/o/r?token=secret' },
  { repoUrl: 'https://gitlab.example/o/r' },
  { repoUrl: 'https://github.com:8443/o/r' },
  { repoUrl: GITHUB_URL, path: '../outside' },
  { repoUrl: GITHUB_URL, path: '/abs' },
  { repoUrl: GITHUB_URL, path: 'a\\b' },
  { repoUrl: GITHUB_URL, ref: '-weird' },
  { repoUrl: GITHUB_URL, ref: 'a..b' },
  { repoUrl: GITHUB_URL, ref: 'bad ref' },
  { repoUrl: '' },
];

const SHA_VARIANTS: unknown[] = [
  { sha: COMMIT },
  { commit: { sha: COMMIT } },
  { object: { sha: COMMIT } },
  { sha: 'A'.repeat(40) },
];

const BAD_REDIRECTS: Array<[ParsedGitSource, string]> = [
  [GITHUB, 'https://evil.example/steal'],
  [GITHUB, 'https://github.com.evil.example/x'],
  [GITHUB, 'http://codeload.github.com/x'],
  [GITHUB, 'https://u:p@codeload.github.com/x'],
  [GITHUB, 'https://codeload.github.com:8443/x'],
  [GITHUB, '//evil.example/x'],
  [GITHUB, 'https://gitee.com/example/plugin-repo'],
  [GITEE, 'https://api.github.com/x'],
];

const ALLOWED_REDIRECTS: Array<[ParsedGitSource, string]> = [
  [GITHUB, 'https://codeload.github.com/example/plugin-repo/archive.tar.gz'],
  [GITHUB, 'https://raw.githubusercontent.com/example/plugin-repo/main/x'],
  [GITHUB, 'https://objects.githubusercontent.com/x'],
  [GITHUB, 'https://github.com/example/plugin-repo'],
  [GITHUB, 'https://api.github.com/repos/example/plugin-repo'],
  [GITHUB, '/canonical'],
  [GITEE, 'https://api.gitee.com/x'],
  [GITEE, 'https://gitee.com/x'],
];

function parseForTest(input: unknown): ParsedGitSource {
  return parseGitSource(input as GitSourceInput);
}

function catchSync(fn: () => unknown): PluginErrorShape {
  try {
    fn();
  } catch (error) {
    return error as PluginErrorShape;
  }
  return assert.fail('期望抛出错误');
}

async function catchAsync(fn: () => Promise<unknown>): Promise<PluginErrorShape> {
  try {
    await fn();
  } catch (error) {
    return error as PluginErrorShape;
  }
  return assert.fail('期望拒绝');
}

function assertPluginError(
  error: PluginErrorShape,
  code: string,
  status: number,
  message?: string,
) {
  assert.equal(error.name, 'HttpError');
  assert.equal(error.extra?.code, code);
  assert.equal(error.status, status);
  if (message !== undefined) assert.equal(error.message, message);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function redirectResponse(
  location: string | null,
  status = 302,
  body?: ReadableStream<Uint8Array>,
): Response {
  const headers: Record<string, string> = location === null ? {} : { location };
  return new Response(body ?? null, { status, headers });
}

function cancelableBody(onCancel: () => void): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
    },
    cancel() {
      onCancel();
    },
  });
}

function recordingFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): { fetchImpl: FetchStub; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl: FetchStub = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { fetchImpl, calls };
}

function assertManualGet(
  call: FetchCall | undefined,
  expectedAccept: string,
  expectedUa: string = 'Subdeck-Plugin-Host',
) {
  assert.ok(call);
  assert.equal(call.init?.method, 'GET');
  assert.equal(call.init?.redirect, 'manual');
  assert.equal(call.init?.body, undefined);
  assert.deepEqual(call.init?.headers, {
    accept: expectedAccept,
    'user-agent': expectedUa,
  });
}

test('validateRepoUrl 合法矩阵与规范化（.git 剥离/主机小写/443）', () => {
  for (const [raw, platform, owner, repo, repoUrl] of VALID_URL_CASES) {
    assert.deepEqual(validateRepoUrl(raw), { platform, owner, repo, repoUrl }, raw);
  }
});

test('validateRepoUrl 非法矩阵：协议/凭据/query/hash/端口/主机/路径且不泄漏输入', () => {
  for (const [raw, message] of INVALID_URL_CASES) {
    const error = catchSync(() => validateRepoUrl(raw));
    assertPluginError(error, 'invalid_package', 422, message);
    assert.equal(error.message.includes('secret'), false, JSON.stringify(raw));
    assert.equal(error.message.includes('user:pass'), false, JSON.stringify(raw));
  }
});

test('validateRepoUrl 长度 300 边界与 owner/repo 字符集当前契约', () => {
  const at300 = `https://github.com/${'a'.repeat(140)}/${'b'.repeat(140)}`;
  assert.equal(at300.length, 300);
  assertPluginError(
    catchSync(() => validateRepoUrl(at300)),
    'invalid_package',
    422,
    '仓库名称格式无效',
  );
  const at301 = `https://github.com/${'a'.repeat(141)}/${'b'.repeat(140)}`;
  assert.equal(at301.length, 301);
  assertPluginError(
    catchSync(() => validateRepoUrl(at301)),
    'invalid_package',
    422,
    '仓库地址格式无效',
  );
  assert.equal(
    validateRepoUrl(`https://github.com/${'a'.repeat(100)}/${'b'.repeat(100)}`).owner.length,
    100,
  );
  assert.equal(validateRepoUrl('https://github.com/o.git/r').owner, 'o.git');
  assert.equal(validateRepoUrl('https://github.com/o/R.GIT').repo, 'R');
  assert.equal(validateRepoUrl('https://github.com/owner/a..b').repo, 'a..b');
  assert.equal(validateRepoUrl('https://github.com/-weird/repo').owner, '-weird');
});

test('validateRepoPath 合法/非法矩阵与尾部斜杠当前行为', () => {
  for (const [raw, expected] of PATH_VALID_CASES) {
    assert.equal(validateRepoPath(raw), expected, JSON.stringify(raw));
  }
  for (const [raw, message] of PATH_INVALID_CASES) {
    const error = catchSync(() => validateRepoPath(raw));
    assertPluginError(error, 'invalid_package', 422, message);
  }
  // 当前实现先 trim 再校验 archive 路径，尾部斜杠被保留并原样返回。
  assert.equal(validateRepoPath('a/b/'), 'a/b/');
});

test('validateRef 合法/非法矩阵与 40 位大小写/非十六进制处理', () => {
  for (const [raw, expected] of REF_VALID_CASES) {
    assert.equal(validateRef(raw), expected, JSON.stringify(raw));
  }
  for (const raw of REF_INVALID_CASES) {
    const error = catchSync(() => validateRef(raw));
    assertPluginError(error, 'invalid_package', 422, '分支/Tag/Commit 格式无效');
  }
  assert.equal(validateRef('A'.repeat(40)), 'A'.repeat(40));
  assert.equal(validateRef('g'.repeat(40)), 'g'.repeat(40));
});

test('parseGitSource 组合、gitManifestPath 与非法输入零请求拒绝', async () => {
  const parsed = parseGitSource({
    repoUrl: `${GITHUB_URL}.git`,
    path: ' plugins/x ',
    ref: ' v1.0 ',
  });
  assert.deepEqual(parsed, {
    platform: 'github',
    owner: 'example',
    repo: 'plugin-repo',
    repoUrl: GITHUB_URL,
    path: 'plugins/x',
    ref: 'v1.0',
  });
  assert.equal(gitManifestPath(parsed), 'plugins/x/plugin.json');
  assert.equal(gitManifestPath(GITHUB), 'plugin.json');
  let calls = 0;
  const fetchImpl: FetchStub = async () => {
    calls += 1;
    throw new Error('非法输入不应发起请求');
  };
  for (const input of BAD_SOURCE_INPUTS) {
    const error = await catchAsync(async () => {
      const source = parseForTest(input);
      return resolveGitRef(source, fetchImpl);
    });
    assert.equal(error.extra?.code, 'invalid_package', JSON.stringify(input));
    assert.equal(error.status, 422, JSON.stringify(input));
  }
  assert.equal(calls, 0);
});

test('downloadGitArchive 成功：API tarball URL、GET/manual/headers 与同平台 redirect 跟随', async () => {
  const direct = recordingFetch(async () => new Response(new Uint8Array([1, 2, 3])));
  const result = await downloadGitArchive(GITHUB, COMMIT, direct.fetchImpl);
  assert.deepEqual([...result], [1, 2, 3]);
  assert.equal(direct.calls.length, 1);
  assert.equal(
    direct.calls[0].url,
    `https://api.github.com/repos/example/plugin-repo/tarball/${COMMIT}`,
  );
  assertManualGet(direct.calls[0], '*/*', 'curl/8.11.1');
  let cancels = 0;
  let step = 0;
  const redirected = recordingFetch(() => {
    step += 1;
    if (step === 1) {
      return redirectResponse(
        `https://codeload.github.com/example/plugin-repo/legacy.tar.gz/${COMMIT}`,
        302,
        cancelableBody(() => {
          cancels += 1;
        }),
      );
    }
    return new Response(new Uint8Array([9, 8, 7]));
  });
  const body = await downloadGitArchive(GITHUB, COMMIT, redirected.fetchImpl);
  assert.deepEqual([...body], [9, 8, 7]);
  assert.equal(cancels, 1);
  assert.equal(redirected.calls.length, 2);
  assert.equal(
    redirected.calls[1].url,
    `https://codeload.github.com/example/plugin-repo/legacy.tar.gz/${COMMIT}`,
  );
  for (const call of redirected.calls) assertManualGet(call, '*/*', 'curl/8.11.1');
});

test('downloadGitArchive 平台白名单：同平台允许主机与相对路径重定向可用', async () => {
  for (const [source, target] of ALLOWED_REDIRECTS) {
    let step = 0;
    const { fetchImpl, calls } = recordingFetch(() => {
      step += 1;
      if (step === 1) return redirectResponse(target);
      return new Response(new Uint8Array([7]));
    });
    const result = await downloadGitArchive(source, COMMIT, fetchImpl);
    assert.deepEqual([...result], [7], target);
    assert.equal(calls.length, 2, target);
    assert.equal(
      calls[0].url.startsWith('https://api.github.com/') ||
        calls[0].url.startsWith('https://gitee.com/'),
      true,
    );
    assert.equal(calls[1].url.startsWith('https://'), true);
    assert.equal(calls[1].url.includes('evil.example'), false);
    for (const call of calls) assertManualGet(call, '*/*', 'curl/8.11.1');
  }
});

test('downloadGitArchive 拒绝非法重定向目标且逐跳复检，不访问非法主机', async () => {
  for (const [source, target] of BAD_REDIRECTS) {
    const { fetchImpl, calls } = recordingFetch(async () => redirectResponse(target));
    const error = await catchAsync(() => downloadGitArchive(source, COMMIT, fetchImpl));
    assertPluginError(error, 'download_failed', 502, '下载失败');
    assert.equal(calls.length, 1, target);
    assert.equal(error.message.includes('evil.example'), false);
    assert.equal(error.message.includes('u:p'), false);
  }
  let step = 0;
  const { fetchImpl, calls } = recordingFetch(() => {
    step += 1;
    if (step === 1) return redirectResponse('https://codeload.github.com/step');
    return redirectResponse('https://evil.example/steal');
  });
  const error = await catchAsync(() => downloadGitArchive(GITHUB, COMMIT, fetchImpl));
  assertPluginError(error, 'download_failed', 502, '下载失败');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://codeload.github.com/step');
  assert.equal(
    calls.some((call) => call.url.includes('evil')),
    false,
  );
});

test('downloadGitArchive 重定向上限 3 次、循环与缺少 location', async () => {
  let step = 0;
  const three = recordingFetch(() => {
    step += 1;
    if (step <= 3) return redirectResponse(`https://api.github.com/r${step}`);
    return new Response(new Uint8Array([4]));
  });
  const ok = await downloadGitArchive(GITHUB, COMMIT, three.fetchImpl);
  assert.deepEqual([...ok], [4]);
  assert.equal(three.calls.length, 4);
  for (const call of three.calls) assertManualGet(call, '*/*', 'curl/8.11.1');
  let fourStep = 0;
  const four = recordingFetch(() => {
    fourStep += 1;
    return redirectResponse(`https://api.github.com/r${fourStep}`);
  });
  assertPluginError(
    await catchAsync(() => downloadGitArchive(GITHUB, COMMIT, four.fetchImpl)),
    'download_failed',
    502,
    '下载失败',
  );
  assert.equal(four.calls.length, 4);
  let loopCalls = 0;
  const loop = recordingFetch(() => {
    loopCalls += 1;
    return redirectResponse(`https://api.github.com/repos/example/plugin-repo/tarball/${COMMIT}`);
  });
  assertPluginError(
    await catchAsync(() => downloadGitArchive(GITHUB, COMMIT, loop.fetchImpl)),
    'download_failed',
    502,
    '下载失败',
  );
  assert.equal(loop.calls.length, 4);
  assert.equal(loopCalls, 4);
  let cancels = 0;
  const missing = recordingFetch(() =>
    redirectResponse(
      null,
      302,
      cancelableBody(() => {
        cancels += 1;
      }),
    ),
  );
  assertPluginError(
    await catchAsync(() => downloadGitArchive(GITHUB, COMMIT, missing.fetchImpl)),
    'download_failed',
    502,
    '下载失败',
  );
  assert.equal(missing.calls.length, 1);
  assert.equal(cancels, 1);
});

test('downloadGitArchive 3xx 状态处理与响应体 cancel 异常不阻断', async () => {
  const noLocation = recordingFetch(() => new Response(null, { status: 300 }));
  assertPluginError(
    await catchAsync(() => downloadGitArchive(GITHUB, COMMIT, noLocation.fetchImpl)),
    'download_failed',
    502,
    '下载失败',
  );
  assert.equal(noLocation.calls.length, 1);
  const statuses = [301, 307, 308];
  let step = 0;
  const chain = recordingFetch(() => {
    const current = statuses[step];
    step += 1;
    if (current === undefined) return new Response(new Uint8Array([5]));
    return redirectResponse(`https://api.github.com/s${step}`, current);
  });
  const ok = await downloadGitArchive(GITHUB, COMMIT, chain.fetchImpl);
  assert.deepEqual([...ok], [5]);
  assert.equal(chain.calls.length, 4);
  let cancels = 0;
  let cancelStep = 0;
  const badCancel = recordingFetch(() => {
    cancelStep += 1;
    if (cancelStep === 1) {
      return redirectResponse(
        'https://codeload.github.com/ok',
        302,
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1]));
          },
          cancel() {
            cancels += 1;
            throw new Error('cancel 失败');
          },
        }),
      );
    }
    return new Response(new Uint8Array([6]));
  });
  const okCancel = await downloadGitArchive(GITHUB, COMMIT, badCancel.fetchImpl);
  assert.deepEqual([...okCancel], [6]);
  assert.equal(cancels, 1);
  // 非绝对 location 按相对路径解析，仍留在白名单主机并受 4 跳上限约束。
  const malformed = recordingFetch(() => redirectResponse('ht!tp://['));
  assertPluginError(
    await catchAsync(() => downloadGitArchive(GITHUB, COMMIT, malformed.fetchImpl)),
    'download_failed',
    502,
    '下载失败',
  );
  assert.ok(malformed.calls.length <= 4 && malformed.calls.length >= 1);
  for (const call of malformed.calls) {
    assert.equal(call.url.startsWith('https://api.github.com/'), true);
  }
});

test('downloadGitArchive 网络错误/AbortError/超时映射 download_failed 且不回显错误文本', async () => {
  const boom = recordingFetch(async () => {
    throw new Error('boom https://secret.example/?token=SUPERSECRET');
  });
  const error = await catchAsync(() => downloadGitArchive(GITHUB, COMMIT, boom.fetchImpl));
  assertPluginError(error, 'download_failed', 502, '下载失败');
  assert.equal(error.message.includes('SUPERSECRET'), false);
  assert.equal(error.message.includes('secret.example'), false);
  const aborting = recordingFetch(async () => {
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    throw abort;
  });
  assertPluginError(
    await catchAsync(() => downloadGitArchive(GITHUB, COMMIT, aborting.fetchImpl)),
    'download_failed',
    502,
    '下载失败',
  );
  let aborted = false;
  let fetched = 0;
  const fetchImpl: FetchStub = (_url, init) => {
    fetched += 1;
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new Error('stop'));
      });
    });
  };
  const keepAlive = setTimeout(() => {}, 200);
  try {
    const timeoutError = await catchAsync(() =>
      downloadGitArchive(GITHUB, COMMIT, fetchImpl, { timeoutMs: 5 }),
    );
    assertPluginError(timeoutError, 'download_failed', 502, '下载失败');
    assert.equal(aborted, true);
    assert.equal(fetched, 1);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('fetchGitRawFile URL 编码、平台差异与 GET/manual 请求头', async () => {
  const github = recordingFetch(async () => new Response('{"id":"x"}'));
  const result = await fetchGitRawFile(GITHUB, COMMIT, 'plugins/a b/c#d.json', github.fetchImpl);
  assert.equal(result.toString('utf8'), '{"id":"x"}');
  assert.equal(
    github.calls[0].url,
    `https://raw.githubusercontent.com/example/plugin-repo/${COMMIT}/plugins/a%20b/c%23d.json`,
  );
  assertManualGet(github.calls[0], '*/*');
  const gitee = recordingFetch(async () => new Response('ok'));
  const giteeResult = await fetchGitRawFile(GITEE, COMMIT, '/a b/c#d.json', gitee.fetchImpl);
  assert.equal(giteeResult.toString('utf8'), 'ok');
  assert.equal(
    gitee.calls[0].url,
    `https://gitee.com/example/plugin-repo/raw/${COMMIT}/a%20b/c%23d.json`,
  );
  assertManualGet(gitee.calls[0], '*/*');
});

test('fetchGitRawFile 大小上限 64 KiB 与 404/500 错误分类', async () => {
  const exact = await fetchGitRawFile(
    GITHUB,
    COMMIT,
    'a',
    async () => new Response('x'.repeat(64 * 1024)),
  );
  assert.equal(exact.length, 64 * 1024);
  const over = await catchAsync(() =>
    fetchGitRawFile(GITHUB, COMMIT, 'a', async () => new Response('x'.repeat(64 * 1024 + 1))),
  );
  assertPluginError(over, 'invalid_package', 422, '下载内容超过大小上限');
  const streamed = await catchAsync(() =>
    fetchGitRawFile(
      GITHUB,
      COMMIT,
      'a',
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(64 * 1024));
              controller.enqueue(new Uint8Array([1]));
              controller.close();
            },
          }),
        ),
    ),
  );
  assertPluginError(streamed, 'invalid_package', 422, '下载内容超过大小上限');
  const declared = await catchAsync(() =>
    fetchGitRawFile(
      GITHUB,
      COMMIT,
      'a',
      async () => new Response('', { headers: { 'content-length': String(64 * 1024 + 1) } }),
    ),
  );
  assertPluginError(declared, 'invalid_package', 422, '下载内容超过大小上限');
  for (const status of [404, 500]) {
    const error = await catchAsync(() =>
      fetchGitRawFile(GITHUB, COMMIT, 'a', async () => new Response('', { status })),
    );
    assertPluginError(error, 'download_failed', 502, '下载失败');
  }
});

test('downloadGitArchive 20 MiB 上限与 404/500 错误分类', async () => {
  const declared = await catchAsync(() =>
    downloadGitArchive(
      GITHUB,
      COMMIT,
      async () =>
        new Response('', {
          headers: { 'content-length': String(20 * 1024 * 1024 + 1) },
        }),
    ),
  );
  assertPluginError(declared, 'invalid_package', 422, '下载内容超过大小上限');
  const exactHeader = await downloadGitArchive(
    GITHUB,
    COMMIT,
    async () => new Response('', { headers: { 'content-length': String(20 * 1024 * 1024) } }),
  );
  assert.equal(exactHeader.length, 0);
  const streamed = await catchAsync(() =>
    downloadGitArchive(
      GITHUB,
      COMMIT,
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(20 * 1024 * 1024 + 1));
              controller.close();
            },
          }),
        ),
    ),
  );
  assertPluginError(streamed, 'invalid_package', 422, '下载内容超过大小上限');
  for (const status of [404, 500]) {
    const error = await catchAsync(() =>
      downloadGitArchive(GITHUB, COMMIT, async () => new Response('', { status })),
    );
    assertPluginError(error, 'download_failed', 502, '下载失败');
  }
});

test('resolveGitRef 默认分支解析与 sha 字段变体', async () => {
  const { fetchImpl, calls } = recordingFetch((url) => {
    if (url === 'https://api.github.com/repos/example/plugin-repo') {
      return jsonResponse({ default_branch: 'trunk' });
    }
    if (url === 'https://api.github.com/repos/example/plugin-repo/commits/trunk') {
      return jsonResponse({ sha: COMMIT });
    }
    return jsonResponse({}, 404);
  });
  assert.deepEqual(await resolveGitRef(GITHUB, fetchImpl), {
    commit: COMMIT,
    refKind: 'default',
  });
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      'https://api.github.com/repos/example/plugin-repo',
      'https://api.github.com/repos/example/plugin-repo/commits/trunk',
    ],
  );
  for (const call of calls) assertManualGet(call, 'application/json');
  for (const variant of SHA_VARIANTS) {
    const shaResult = recordingFetch((url) => {
      if (url.endsWith('/repos/example/plugin-repo'))
        return jsonResponse({ default_branch: 'main' });
      return jsonResponse(variant);
    });
    const resolved = await resolveGitRef(GITHUB, shaResult.fetchImpl);
    assert.equal(
      resolved.commit,
      (variant as { sha?: string; commit?: { sha: string }; object?: { sha: string } }).sha ??
        COMMIT,
    );
  }
});

test('resolveGitRef 默认分支回退：GitHub main / Gitee master', async () => {
  for (const [infoResponse, expectedBranch] of [
    [jsonResponse({}, 404), 'main'],
    [jsonResponse({}), 'main'],
    [jsonResponse({ default_branch: 'bad ref' }), 'main'],
  ] as Array<[Response, string]>) {
    const { fetchImpl, calls } = recordingFetch((url) => {
      if (url === 'https://api.github.com/repos/example/plugin-repo') return infoResponse.clone();
      if (url.endsWith(`/commits/${expectedBranch}`)) return jsonResponse({ sha: COMMIT });
      return jsonResponse({}, 404);
    });
    const resolved = await resolveGitRef(GITHUB, fetchImpl);
    assert.deepEqual(resolved, { commit: COMMIT, refKind: 'default' });
    assert.equal(
      calls[1].url,
      `https://api.github.com/repos/example/plugin-repo/commits/${expectedBranch}`,
    );
  }
  const gitee = recordingFetch((url) => {
    if (url === 'https://gitee.com/api/v5/repos/example/plugin-repo') return jsonResponse({}, 404);
    if (url.endsWith('/commits/master')) return jsonResponse({ sha: COMMIT2 });
    return jsonResponse({}, 404);
  });
  assert.deepEqual(await resolveGitRef(GITEE, gitee.fetchImpl), {
    commit: COMMIT2,
    refKind: 'default',
  });
  assert.ok(gitee.calls.some((call) => call.url.endsWith('/commits/master')));
});

test('resolveGitRef 分支/tag/commit 解析与 URL 编码', async () => {
  const branch = recordingFetch((url) => {
    if (url.endsWith('/commits/feature%2Fx')) return jsonResponse({ sha: COMMIT });
    if (url.endsWith('/branches/feature%2Fx')) return jsonResponse({ name: 'feature/x' });
    return jsonResponse({}, 404);
  });
  assert.deepEqual(await resolveGitRef({ ...GITHUB, ref: 'feature/x' }, branch.fetchImpl), {
    commit: COMMIT,
    refKind: 'branch',
  });
  assert.deepEqual(
    branch.calls.map((call) => call.url),
    [
      'https://api.github.com/repos/example/plugin-repo/commits/feature%2Fx',
      'https://api.github.com/repos/example/plugin-repo/branches/feature%2Fx',
    ],
  );
  const tag = recordingFetch((url) => {
    if (url.endsWith('/commits/v1.0')) return jsonResponse({ sha: COMMIT });
    if (url.endsWith('/branches/v1.0')) return jsonResponse({}, 404);
    if (url.endsWith('/git/ref/tags/v1.0')) return jsonResponse({ object: { sha: COMMIT } });
    return jsonResponse({}, 404);
  });
  assert.deepEqual(await resolveGitRef({ ...GITHUB, ref: 'v1.0' }, tag.fetchImpl), {
    commit: COMMIT,
    refKind: 'tag',
  });
  assert.deepEqual(
    tag.calls.map((call) => call.url),
    [
      'https://api.github.com/repos/example/plugin-repo/commits/v1.0',
      'https://api.github.com/repos/example/plugin-repo/branches/v1.0',
      'https://api.github.com/repos/example/plugin-repo/git/ref/tags/v1.0',
    ],
  );
  const giteeTag = recordingFetch((url) => {
    if (url.endsWith('/commits/v2')) return jsonResponse({ sha: COMMIT2 });
    if (url.endsWith('/branches/v2')) return jsonResponse({}, 404);
    if (url.endsWith('/tags/v2')) return jsonResponse({ name: 'v2' });
    return jsonResponse({}, 404);
  });
  assert.deepEqual(await resolveGitRef({ ...GITEE, ref: 'v2' }, giteeTag.fetchImpl), {
    commit: COMMIT2,
    refKind: 'tag',
  });
  assert.ok(
    giteeTag.calls.some(
      (call) => call.url === 'https://gitee.com/api/v5/repos/example/plugin-repo/tags/v2',
    ),
  );
});

test('resolveGitRef 40 位：十六进制（任意大小写）按 commit 并小写查询，非十六进制按分支/tag', async () => {
  const upperRef = 'A'.repeat(40);
  const commit = recordingFetch((url) => {
    if (url === `https://api.github.com/repos/example/plugin-repo/commits/${COMMIT}`) {
      return jsonResponse({ sha: COMMIT });
    }
    return jsonResponse({}, 404);
  });
  assert.deepEqual(await resolveGitRef({ ...GITHUB, ref: upperRef }, commit.fetchImpl), {
    commit: COMMIT,
    refKind: 'commit',
  });
  assert.equal(commit.calls.length, 1);
  assert.equal(commit.calls[0].url.endsWith(`/commits/${COMMIT}`), true);
  const nonHex = 'g'.repeat(40);
  const branch = recordingFetch((url) => {
    if (url.endsWith(`/commits/${nonHex}`)) return jsonResponse({ sha: COMMIT });
    if (url.endsWith(`/branches/${nonHex}`)) return jsonResponse({ name: nonHex });
    return jsonResponse({}, 404);
  });
  assert.deepEqual(await resolveGitRef({ ...GITHUB, ref: nonHex }, branch.fetchImpl), {
    commit: COMMIT,
    refKind: 'branch',
  });
  assert.deepEqual(
    branch.calls.map((call) => call.url),
    [
      `https://api.github.com/repos/example/plugin-repo/commits/${nonHex}`,
      `https://api.github.com/repos/example/plugin-repo/branches/${nonHex}`,
    ],
  );
  const neither = recordingFetch((url) => {
    if (url.endsWith('/commits/none')) return jsonResponse({ sha: COMMIT });
    return jsonResponse({}, 404);
  });
  assert.deepEqual(await resolveGitRef({ ...GITHUB, ref: 'none' }, neither.fetchImpl), {
    commit: COMMIT,
    refKind: 'branch',
  });
  assert.equal(neither.calls.length, 3);
});

test('resolveGitRef 错误分类：403/429/500/404/坏 JSON/坏 sha 统一 download_failed', async () => {
  const cases: Array<(url: string) => Response> = [
    (url) =>
      url.endsWith('/repos/example/plugin-repo')
        ? new Response('{}', { status: 403 })
        : jsonResponse({}, 404),
    (url) =>
      url.endsWith('/repos/example/plugin-repo')
        ? new Response('{}', { status: 429 })
        : jsonResponse({}, 404),
    () => new Response('{}', { status: 500 }),
    (url) =>
      jsonResponse(
        url.endsWith('/repos/example/plugin-repo') ? { default_branch: 'main' } : {},
        404,
      ),
    (url) =>
      url.endsWith('/repos/example/plugin-repo')
        ? new Response('not json', { status: 200 })
        : jsonResponse({}, 404),
    (url) =>
      url.endsWith('/repos/example/plugin-repo')
        ? jsonResponse({ default_branch: 'main' })
        : jsonResponse({ sha: 'xyz' }),
  ];
  for (const handler of cases) {
    const { fetchImpl } = recordingFetch(handler);
    const error = await catchAsync(() => resolveGitRef(GITHUB, fetchImpl));
    assertPluginError(error, 'download_failed', 502, '下载失败');
  }
});

test('resolveGitRef JSON 1 MiB 上限与精确边界', async () => {
  const baseInfo = JSON.stringify({ default_branch: 'main', pad: '' });
  const padLength = 1024 * 1024 - Buffer.byteLength(baseInfo);
  const exactInfo = JSON.stringify({ default_branch: 'main', pad: 'x'.repeat(padLength) });
  assert.equal(Buffer.byteLength(exactInfo), 1024 * 1024);
  const exact = recordingFetch((url) => {
    if (url === 'https://api.github.com/repos/example/plugin-repo') {
      return new Response(exactInfo, { status: 200 });
    }
    if (url.endsWith('/commits/main')) return jsonResponse({ sha: COMMIT });
    return jsonResponse({}, 404);
  });
  assert.deepEqual(await resolveGitRef(GITHUB, exact.fetchImpl), {
    commit: COMMIT,
    refKind: 'default',
  });
  const streamedOver = recordingFetch(async (url) =>
    url.endsWith('/repos/example/plugin-repo')
      ? new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(1024 * 1024));
              controller.enqueue(new Uint8Array([1]));
              controller.close();
            },
          }),
        )
      : jsonResponse({}, 404),
  );
  const error = await catchAsync(() => resolveGitRef(GITHUB, streamedOver.fetchImpl));
  assertPluginError(error, 'invalid_package', 422, '下载内容超过大小上限');
  const declared = recordingFetch(async (url) =>
    url.endsWith('/repos/example/plugin-repo')
      ? new Response('', { headers: { 'content-length': String(1024 * 1024 + 1) } })
      : jsonResponse({}, 404),
  );
  assertPluginError(
    await catchAsync(() => resolveGitRef(GITHUB, declared.fetchImpl)),
    'invalid_package',
    422,
    '下载内容超过大小上限',
  );
});

test('resolveGitRef 复用重定向边界：同主机跟随、跨主机拒绝', async () => {
  let redirectStep = 0;
  const ok = recordingFetch((url) => {
    if (url === 'https://api.github.com/repos/example/plugin-repo' && redirectStep === 0) {
      redirectStep += 1;
      return redirectResponse('https://api.github.com/repos/example/plugin-repo/');
    }
    if (url === 'https://api.github.com/repos/example/plugin-repo/') {
      return jsonResponse({ default_branch: 'main' });
    }
    if (url.endsWith('/commits/main')) return jsonResponse({ sha: COMMIT });
    return jsonResponse({}, 404);
  });
  assert.deepEqual(await resolveGitRef(GITHUB, ok.fetchImpl), {
    commit: COMMIT,
    refKind: 'default',
  });
  assert.equal(
    ok.calls.some((call) => call.url.includes('evil')),
    false,
  );
  const evil = recordingFetch(() => redirectResponse('https://evil.example/repo'));
  const error = await catchAsync(() => resolveGitRef(GITHUB, evil.fetchImpl));
  assertPluginError(error, 'download_failed', 502, '下载失败');
  assert.equal(evil.calls.length, 1);
  assert.equal(evil.calls[0].url, 'https://api.github.com/repos/example/plugin-repo');
});

test('git-source 源码静态边界：仅相对导入、手动重定向、无外部 Git 库/全局 fetch', () => {
  const source = fs
    .readFileSync(SOURCE_FILE, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.ok(source.includes("redirect: 'manual'"), '必须显式 redirect manual');
  assert.equal(/redirect\s*:\s*['"]follow['"]/.test(source), false);
  assert.equal(/\bglobalThis\.fetch\b|\bwindow\.fetch\b/.test(source), false);
  assert.equal(/node:https|node:http|['"]https['"]|['"]http['"]/.test(source), false);
  assert.equal(/parse-github-url|@octokit|giget/.test(source), false);
  assert.equal(/\beval\s*\(|\bnew\s+Function\b/.test(source), false);
  assert.equal(/\bchild_process\b/.test(source), false);
  const specifiers = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.ok(specifiers.length > 0);
  for (const specifier of specifiers) {
    assert.ok(specifier.startsWith('.'), `git-source 只能相对导入：${specifier}`);
  }
  assert.ok(source.includes('createFetchSession'));
  assert.ok(source.includes('readLimitedBody'));
});
