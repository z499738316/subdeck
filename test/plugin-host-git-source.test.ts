import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  baseManifest,
  buildTarGz,
  createPluginHostContext,
  pluginFiles,
  type HostCtx,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

const COMMIT = 'a'.repeat(40);
const COMMIT2 = 'b'.repeat(40);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function gitTarZip(manifest: Record<string, unknown>, top: string): Buffer {
  const files = pluginFiles({ manifest, topDir: top });
  return buildTarGz(
    Object.entries(files).map(([name, data]) => ({ name, data, type: '0' as const })),
  );
}

interface GitFixture {
  manifest: Record<string, unknown>;
  tar: Buffer;
  repoInfo?: () => Response;
  extra?: (url: string) => Response | null;
}

function githubFetch(fixture: GitFixture) {
  const commit = String(fixture.manifest.version) === '1.1.0' ? COMMIT2 : COMMIT;
  return async (url: string): Promise<Response> => {
    const custom = fixture.extra?.(url);
    if (custom) return custom;
    if (url === 'https://api.github.com/repos/example/plugin-repo') {
      return fixture.repoInfo ? fixture.repoInfo() : jsonResponse({ default_branch: 'main' });
    }
    if (url === 'https://api.github.com/repos/example/plugin-repo/commits/main') {
      return jsonResponse({ sha: commit });
    }
    if (url === 'https://api.github.com/repos/example/plugin-repo/branches/main') {
      return jsonResponse({ name: 'main' });
    }
    if (url === `https://api.github.com/repos/example/plugin-repo/tarball/${commit}`) {
      return new Response(new Uint8Array(fixture.tar));
    }
    return jsonResponse({ message: 'not found' }, 404);
  };
}

let nextIp = 1;
function freshIp() {
  nextIp += 1;
  return `198.51.100.${(nextIp % 200) + 1}`;
}

function previewGit(ctx: HostCtx, body: Record<string, unknown>) {
  return ctx.request('POST', '/api/v1/extensions/plugins/preview', {
    body: { sourceKind: 'git', repoUrl: 'https://github.com/example/plugin-repo', ...body },
    remoteAddress: freshIp(),
  });
}

function installGit(ctx: HostCtx, body: Record<string, unknown>) {
  return ctx.request('POST', '/api/v1/extensions/plugins', {
    body: {
      sourceKind: 'git',
      repoUrl: 'https://github.com/example/plugin-repo',
      acknowledgeRisk: true,
      ...body,
    },
    remoteAddress: freshIp(),
  });
}

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

function errorOf(res: { payload: string }) {
  return (
    JSON.parse(res.payload) as { error: { code: string; message: string; fieldErrors: unknown[] } }
  ).error;
}

test('GitHub 来源：默认分支/指定路径预览与安装，记录 repo/path/ref/commit，启动不重复下载', async (t) => {
  const manifest = baseManifest({ id: 'zz-git' });
  const tar = gitTarZip(manifest, 'example-plugin-repo-abc/plugins/zz-git');
  const ctx = await createPluginHostContext(t, {
    gitFetchImpl: githubFetch({ manifest, tar }),
  });
  const preview = await previewGit(ctx, { path: 'plugins/zz-git', ref: 'main' });
  assert.equal(preview.statusCode, 200, preview.payload);
  const pdata = dataOf(preview);
  assert.equal(pdata.action, 'install');
  assert.equal(pdata.resolvedCommit, COMMIT);
  assert.equal(pdata.source.refKind, 'branch');
  assert.equal(pdata.archiveSha256, null);
  assert.equal(pdata.manifest.id, 'zz-git');
  assert.ok(ctx.gitCalls.some((call) => call.url.endsWith('/tarball/' + COMMIT)));
  const beforeInstall = ctx.gitCalls.length;
  const missing = await installGit(ctx, { path: 'plugins/zz-git', ref: 'main' });
  assert.equal(missing.statusCode, 422, missing.payload);
  const mismatch = await installGit(ctx, {
    path: 'plugins/zz-git',
    ref: 'main',
    expectedCommit: COMMIT2,
  });
  assert.equal(mismatch.statusCode, 422, mismatch.payload);
  const ok = await installGit(ctx, { path: 'plugins/zz-git', ref: 'main', expectedCommit: COMMIT });
  assert.equal(ok.statusCode, 201, ok.payload);
  assert.ok(ctx.gitCalls.length > beforeInstall);
  const detail = dataOf(ok);
  assert.equal(detail.status, 'running');
  assert.equal(detail.source.sourceKind, 'git');
  assert.equal(detail.source.repoUrl, 'https://github.com/example/plugin-repo');
  assert.equal(detail.source.path, 'plugins/zz-git');
  assert.equal(detail.source.ref, 'main');
  assert.equal(detail.source.refKind, 'branch');
  assert.equal(detail.source.commit, COMMIT);
  assert.equal(fs.existsSync(`${ctx.dataDir}/plugins/zz-git/versions/1.0.0/plugin.json`), true);
  const afterInstall = ctx.gitCalls.length;
  const restart = await ctx.request('POST', '/api/v1/extensions/plugins/zz-git/actions/restart');
  assert.equal(restart.statusCode, 200, restart.payload);
  assert.equal(ctx.gitCalls.length, afterInstall);
  for (const call of ctx.gitCalls) {
    assert.equal(new URL(call.url).protocol, 'https:');
    assert.equal(new URL(call.url).hostname, 'api.github.com');
  }
});

test('GitHub 默认分支：解析 default_branch 并记录 refKind default', async (t) => {
  const manifest = baseManifest({ id: 'zz-git-default' });
  const tar = buildTarGz(
    Object.entries(pluginFiles({ manifest, topDir: 'example-plugin-repo-main' })).map(
      ([name, data]) => ({
        name,
        data,
        type: '0' as const,
      }),
    ),
  );
  const seen: string[] = [];
  const base = githubFetch({ manifest, tar });
  const ctx = await createPluginHostContext(t, {
    gitFetchImpl: async (url) => {
      seen.push(url);
      return base(url);
    },
  });
  const preview = await previewGit(ctx, {});
  assert.equal(preview.statusCode, 200, preview.payload);
  assert.equal(dataOf(preview).source.refKind, 'default');
  assert.equal(dataOf(preview).source.ref, '');
  assert.ok(seen.some((url) => url.endsWith('/commits/main')));
});

test('Gitee 来源：解析 tag refKind 与平台归档地址', async (t) => {
  const gManifest = baseManifest({ id: 'zz-gitee', version: '2.0.0' });
  const gTar = buildTarGz(
    Object.entries(pluginFiles({ manifest: gManifest, topDir: 'repo-v1' })).map(([name, data]) => ({
      name,
      data,
      type: '0' as const,
    })),
  );
  const gSeen: string[] = [];
  const gctx = await createPluginHostContext(t, {
    gitFetchImpl: async (url) => {
      gSeen.push(url);
      if (url === 'https://gitee.com/api/v5/repos/example/plugin-repo') {
        return jsonResponse({ default_branch: 'master' });
      }
      if (url === 'https://gitee.com/api/v5/repos/example/plugin-repo/commits/v2.0.0') {
        return jsonResponse({ sha: COMMIT2 });
      }
      if (url.includes('/branches/v2.0.0')) return jsonResponse({}, 404);
      if (url.includes('/tags/v2.0.0')) return jsonResponse({ name: 'v2.0.0' });
      if (url === `https://gitee.com/example/plugin-repo/repository/archive/${COMMIT2}.tar.gz`) {
        return new Response(new Uint8Array(gTar));
      }
      return jsonResponse({}, 404);
    },
  });
  const gpreview = await gctx.request('POST', '/api/v1/extensions/plugins/preview', {
    body: {
      sourceKind: 'git',
      repoUrl: 'https://gitee.com/example/plugin-repo',
      ref: 'v2.0.0',
    },
  });
  assert.equal(gpreview.statusCode, 200, gpreview.payload);
  const gdata = dataOf(gpreview);
  assert.equal(gdata.resolvedCommit, COMMIT2);
  assert.equal(gdata.source.refKind, 'tag');
  assert.equal(gdata.source.repoUrl, 'https://gitee.com/example/plugin-repo');
  assert.ok(gSeen.includes('https://gitee.com/api/v5/repos/example/plugin-repo/commits/v2.0.0'));
  assert.ok(gSeen.some((url) => url.includes('/branches/v2.0.0')));
  assert.ok(gSeen.some((url) => url.includes('/tags/v2.0.0')));
  assert.ok(
    gSeen.includes(`https://gitee.com/example/plugin-repo/repository/archive/${COMMIT2}.tar.gz`),
  );
  for (const url of gSeen) assert.equal(new URL(url).hostname.endsWith('gitee.com'), true);
});

function redirectFetch(
  modeRef: { current: 'ok' | 'evil' | 'loop' | 'cred' },
  calls: string[],
  tar: Buffer,
) {
  const base = 'https://api.github.com/repos/example/plugin-repo';
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
  return async (url: string): Promise<Response> => {
    calls.push(url);
    if (url === base) {
      if (modeRef.current === 'ok') return redirect(`${base}/`);
      if (modeRef.current === 'evil') return redirect('https://evil.example/steal');
      if (modeRef.current === 'cred') return redirect('https://u:p@api.github.com/x');
      return redirect(base);
    }
    if (url === `${base}/`) return jsonResponse({ default_branch: 'main' });
    if (url === `${base}/commits/main`) return jsonResponse({ sha: COMMIT });
    if (url === `${base}/branches/main`) return jsonResponse({});
    if (url === `${base}/tarball/${COMMIT}`) {
      return redirect(`https://codeload.github.com/example/plugin-repo/legacy.tar.gz/${COMMIT}`);
    }
    if (url === `https://codeload.github.com/example/plugin-repo/legacy.tar.gz/${COMMIT}`) {
      return new Response(new Uint8Array(tar));
    }
    return jsonResponse({}, 404);
  };
}

test('Git 重定向：允许同平台跳转（≤3 次）并跟随归档地址', async (t) => {
  const manifest = baseManifest({ id: 'zz-git-redirect' });
  const modeRef = { current: 'ok' as const };
  const calls: string[] = [];
  const ctx = await createPluginHostContext(t, {
    gitFetchImpl: redirectFetch(modeRef, calls, gitTarZip(manifest, 'repo-x')),
  });
  const ok = await previewGit(ctx, {});
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.ok(
    calls.includes(`https://codeload.github.com/example/plugin-repo/legacy.tar.gz/${COMMIT}`),
  );
});

test('Git 重定向拒绝：非法平台/凭据/超过 3 次返回 download_failed 且不访问非法主机', async (t) => {
  const manifest = baseManifest({ id: 'zz-git-redirect-deny' });
  const modeRef: { current: 'ok' | 'evil' | 'loop' | 'cred' } = { current: 'evil' };
  const calls: string[] = [];
  const ctx = await createPluginHostContext(t, {
    gitFetchImpl: redirectFetch(modeRef, calls, gitTarZip(manifest, 'repo-x')),
  });
  const evil = await previewGit(ctx, {});
  assert.equal(evil.statusCode, 502, evil.payload);
  assert.equal(errorOf(evil).code, 'download_failed');
  assert.equal(
    calls.some((url) => url.includes('evil.example')),
    false,
  );
  modeRef.current = 'cred';
  const cred = await previewGit(ctx, {});
  assert.equal(cred.statusCode, 502, cred.payload);
  assert.equal(
    calls.some((url) => url.includes('u:p@')),
    false,
  );
  modeRef.current = 'loop';
  const loopStart = calls.length;
  const loop = await previewGit(ctx, {});
  assert.equal(loop.statusCode, 502, loop.payload);
  assert.equal(errorOf(loop).code, 'download_failed');
  assert.ok(calls.length - loopStart <= 4);
});

test('Git 来源校验：非 GitHub/Gitee、http、凭据、查询串、私网、非法 path/ref 均 422 且不发起请求', async (t) => {
  const manifest = baseManifest({ id: 'zz-git-bad' });
  const ctx = await createPluginHostContext(t, {
    gitFetchImpl: githubFetch({ manifest, tar: gitTarZip(manifest, 'repo') }),
  });
  const badRepos = [
    'http://github.com/example/plugin-repo',
    'https://user:pass@github.com/example/plugin-repo',
    'https://github.com/example/plugin-repo?x=1',
    'https://github.com/example/plugin-repo#frag',
    'https://github.com/example/plugin-repo/extra',
    'https://gitlab.example/example/plugin-repo',
    'https://127.0.0.1/example/plugin-repo',
    'https://github.com:8443/example/plugin-repo',
  ];
  for (const repoUrl of badRepos) {
    const res = await ctx.request('POST', '/api/v1/extensions/plugins/preview', {
      body: { sourceKind: 'git', repoUrl },
    });
    assert.ok([422, 400].includes(res.statusCode), `${repoUrl}: ${res.payload}`);
  }
  assert.equal(ctx.gitCalls.length, 0);
  const badBody = [
    { path: '../outside' },
    { path: '/abs/path' },
    { path: 'x'.repeat(201) },
    { ref: '-weird' },
    { ref: 'a..b' },
    { ref: 'bad ref' },
  ];
  for (const extra of badBody) {
    const res = await previewGit(ctx, extra);
    assert.equal(res.statusCode, 422, `${JSON.stringify(extra)}: ${res.payload}`);
    assert.ok(['invalid_package', 'validation_failed'].includes(errorOf(res).code));
  }
  assert.equal(ctx.gitCalls.length, 0);
});

test('Git 下载/接口失败与包安全：404/403/500/超限 → download_failed 或 invalid_package；链接包拒绝', async (t) => {
  const manifest = baseManifest({ id: 'zz-git-fail' });
  const tar = gitTarZip(manifest, 'repo');
  for (const status of [403, 500, 404]) {
    const ctx = await createPluginHostContext(t, {
      gitFetchImpl: async (url) => {
        if (url.endsWith('/commits/main')) return jsonResponse({ sha: COMMIT });
        if (url.endsWith('/branches/main')) return jsonResponse({});
        if (url.includes('/tarball/')) return jsonResponse({}, status);
        return jsonResponse({ default_branch: 'main' });
      },
    });
    const res = await previewGit(ctx, {});
    assert.equal(res.statusCode, 502, `${status}: ${res.payload}`);
    assert.equal(errorOf(res).code, 'download_failed');
  }
  const symlinkCtx = await createPluginHostContext(t, {
    gitFetchImpl: githubFetch({
      manifest,
      tar: buildTarGz([
        ...Object.entries(pluginFiles({ manifest, topDir: 'repo' })).map(([name, data]) => ({
          name,
          data,
          type: '0' as const,
        })),
        { name: 'repo/link', type: '2' as const, linkname: '/etc/passwd' },
      ]),
    }),
  });
  const badTar = await previewGit(symlinkCtx, {});
  assert.equal(badTar.statusCode, 422, badTar.payload);
  assert.equal(errorOf(badTar).code, 'invalid_package');
  const bigCtx = await createPluginHostContext(t, {
    gitFetchImpl: githubFetch({
      manifest,
      tar,
      extra: (url) => {
        if (url.includes('/tarball/')) {
          return new Response('x'.repeat(20 * 1024 * 1024 + 10), { status: 200 });
        }
        return null;
      },
    }),
  });
  const big = await previewGit(bigCtx, {});
  assert.equal(big.statusCode, 422, big.payload);
  assert.equal(errorOf(big).code, 'invalid_package');
});
