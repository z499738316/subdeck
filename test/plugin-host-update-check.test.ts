import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  baseManifest,
  buildTarGz,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  type HostCtx,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

function entryFor(version: string, crash = false, slowDeactivate = false): string {
  return `
import fs from 'node:fs'; import path from 'node:path';

export async function activate() {
  ${crash ? "throw new Error('boom');" : `fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'version.txt'), '${version}');`}
}
export async function deactivate() {
  ${slowDeactivate ? 'await new Promise((resolve) => setTimeout(resolve, 1200));' : ''}
}
`;
}

interface RepoState {
  id: string;
  version: string;
  commit: string;
  dataVersion?: number;
  permissions?: Record<string, unknown>;
  rawManifest?: string;
  failStatus?: number;
  crashEntry?: boolean;
  slowDeactivate?: boolean;
}

function tarFor(state: RepoState): Buffer {
  const manifest = baseManifest({
    id: state.id,
    version: state.version,
    ...(state.dataVersion ? { dataVersion: state.dataVersion } : {}),
    ...(state.permissions ? { permissions: state.permissions } : {}),
  });
  const files = pluginFiles({
    manifest,
    entry: entryFor(state.version, state.crashEntry, state.slowDeactivate),
    topDir: `repo-${state.commit.slice(0, 7)}`,
  });
  return buildTarGz(
    Object.entries(files).map(([name, data]) => ({ name, data, type: '0' as const })),
  );
}

function repoFetch(getState: () => RepoState) {
  return async (url: string): Promise<Response> => {
    const state = getState();
    if (state.failStatus) return new Response('fail', { status: state.failStatus });
    if (url === 'https://api.github.com/repos/example/repo') {
      return json({ default_branch: 'main' });
    }
    if (url === 'https://api.github.com/repos/example/repo/commits/main') {
      return json({ sha: state.commit });
    }
    if (url === 'https://api.github.com/repos/example/repo/branches/main') {
      return json({ name: 'main' });
    }
    if (url.includes('/git/ref/tags/')) return json({}, 404);
    if (url.endsWith(`/tarball/${state.commit}`)) {
      return new Response(
        state.rawManifest && state.rawManifest.startsWith('!')
          ? 'x'
          : new Uint8Array(tarFor(state)),
      );
    }
    if (
      url.startsWith(`https://raw.githubusercontent.com/example/repo/${state.commit}/plugin.json`)
    ) {
      if (state.rawManifest) {
        return new Response(state.rawManifest, { status: 200 });
      }
      return new Response(
        JSON.stringify(
          baseManifest({
            id: state.id,
            version: state.version,
            ...(state.dataVersion ? { dataVersion: state.dataVersion } : {}),
            ...(state.permissions ? { permissions: state.permissions } : {}),
          }),
        ),
        { status: 200 },
      );
    }
    return json({}, 404);
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

let ipCounter = 1;
function freshIp() {
  ipCounter += 1;
  return `192.0.2.${(ipCounter % 200) + 1}`;
}

async function installGitPlugin(
  ctx: HostCtx,
  state: RepoState,
  options: { ref?: string } = {},
): Promise<void> {
  const preview = await ctx.request('POST', '/api/v1/extensions/plugins/preview', {
    body: {
      sourceKind: 'git',
      repoUrl: 'https://github.com/example/repo',
      ...(options.ref ? { ref: options.ref } : {}),
    },
    remoteAddress: freshIp(),
  });
  assert.equal(preview.statusCode, 200, preview.payload);
  const commit = (JSON.parse(preview.payload) as { data: JsonRecord }).data.resolvedCommit;
  const install = await ctx.request('POST', '/api/v1/extensions/plugins', {
    body: {
      sourceKind: 'git',
      repoUrl: 'https://github.com/example/repo',
      ...(options.ref ? { ref: options.ref } : {}),
      expectedCommit: commit,
      acknowledgeRisk: true,
    },
    remoteAddress: freshIp(),
  });
  assert.equal(install.statusCode, 201, install.payload);
}

function checkUpdates(ctx: HostCtx, body: Record<string, unknown> = {}) {
  return ctx.request('POST', '/api/v1/extensions/plugins/check-updates', {
    body,
    remoteAddress: freshIp(),
  });
}

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

function findResult(res: { payload: string }, pluginId: string) {
  const results = dataOf(res).results as Array<JsonRecord>;
  const found = results.find((item) => item.pluginId === pluginId);
  assert.ok(found, `missing result ${pluginId}`);
  return found;
}

const PERMS_DEFAULT = { network: [], hostApi: ['log.write'] };

async function setupUpdCtx(t: { after(fn: () => unknown): unknown }) {
  const ref = {
    state: {
      id: 'zz-upd',
      version: '1.0.0',
      commit: '1'.repeat(40),
      permissions: PERMS_DEFAULT,
    } as RepoState,
  };
  const ctx = await createPluginHostContext(t, { gitFetchImpl: repoFetch(() => ref.state) });
  await installGitPlugin(ctx, ref.state);
  const uploadManifest = baseManifest({ id: 'zz-upd-upload' });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest: uploadManifest })))).statusCode,
    201,
  );
  return { ctx, ref };
}

test('检查更新：up_to_date、upload、权限差异与迁移标记、列表可升级', async (t) => {
  const { ctx, ref } = await setupUpdCtx(t);
  const first = await checkUpdates(ctx);
  assert.equal(first.statusCode, 200, first.payload);
  const r1 = findResult(first, 'zz-upd');
  assert.equal(r1.updateAvailable, false);
  assert.equal(r1.reason, 'up_to_date');
  assert.equal(r1.sourceKind, 'git');
  assert.equal(findResult(first, 'zz-upd-upload').reason, 'unsupported');
  ref.state = {
    ...ref.state,
    version: '1.1.0',
    commit: '2'.repeat(40),
    dataVersion: 2,
    permissions: { network: ['api.example.com'], hostApi: ['log.write', 'storage.kv'] },
  };
  const second = await checkUpdates(ctx);
  const r2 = findResult(second, 'zz-upd');
  assert.equal(r2.updateAvailable, true);
  assert.equal(r2.currentVersion, '1.0.0');
  assert.equal(r2.targetVersion, '1.1.0');
  assert.equal(r2.targetCommit, '2'.repeat(40));
  assert.equal(r2.targetRef, '');
  assert.deepEqual(r2.permissionAdded.networkAdded, ['api.example.com']);
  assert.deepEqual(r2.permissionAdded.hostApiAdded, ['storage.kv']);
  assert.equal(r2.permissionAdded.hasAdded, true);
  assert.deepEqual(r2.dataVersionChange, { from: 1, to: 2, needsMigrate: true });
  assert.equal(r2.needsMigrate, true);
  assert.equal(
    dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-upd')).version,
    '1.0.0',
  );
  const listed = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins'));
  const listItem = (listed.items as Array<JsonRecord>).find((item) => item.id === 'zz-upd');
  assert.equal(listItem?.updateAvailable, true);
  assert.equal(listItem?.updateTargetVersion, '1.1.0');
  assert.equal(listed.stats.updatable, 1);
});

test('检查更新错误分类：manifest_invalid、id 不一致、低版本、下载失败与非法请求体', async (t) => {
  const { ctx, ref } = await setupUpdCtx(t);
  ref.state = { ...ref.state, rawManifest: '{bad json', commit: '3'.repeat(40) };
  assert.equal(findResult(await checkUpdates(ctx), 'zz-upd').error.code, 'manifest_invalid');
  ref.state = {
    ...ref.state,
    rawManifest: JSON.stringify(baseManifest({ id: 'zz-wrong-id', version: '9.0.0' })),
    commit: '4'.repeat(40),
  };
  assert.equal(findResult(await checkUpdates(ctx), 'zz-upd').error.code, 'invalid_package');
  ref.state = {
    ...ref.state,
    rawManifest: undefined,
    id: 'zz-upd',
    version: '0.9.0',
    commit: '5'.repeat(40),
    dataVersion: 1,
  };
  const lower = findResult(await checkUpdates(ctx), 'zz-upd');
  assert.equal(lower.reason, 'up_to_date');
  assert.equal(lower.targetCommit, '5'.repeat(40));
  ref.state = { ...ref.state, failStatus: 500 };
  assert.equal(findResult(await checkUpdates(ctx), 'zz-upd').error.code, 'download_failed');
  const badBody = await checkUpdates(ctx, { extra: true });
  assert.equal(badBody.statusCode, 422, badBody.payload);
});

test('固定 ref（tag）插件检查更新返回 pinned 且不再请求仓库', async (t) => {
  const state: RepoState = {
    id: 'zz-pinned',
    version: '1.0.0',
    commit: '6'.repeat(40),
    permissions: PERMS_DEFAULT,
  };
  const calls: string[] = [];
  const base = repoFetch(() => state);
  const ctx = await createPluginHostContext(t, {
    gitFetchImpl: async (url) => {
      calls.push(url);
      if (url.includes('/commits/v1') || url.includes('/branches/v1')) {
        if (url.includes('/branches/v1')) return json({}, 404);
        return json({ sha: '6'.repeat(40) });
      }
      if (url.includes('/tags/v1')) return json({ name: 'v1' });
      return base(url);
    },
  });
  await installGitPlugin(ctx, state, { ref: 'v1' });
  const before = calls.length;
  const res = await checkUpdates(ctx);
  const r = findResult(res, 'zz-pinned');
  assert.equal(r.reason, 'pinned');
  assert.equal(r.updateAvailable, false);
  assert.equal(calls.length, before);
});

async function setupAutoCtx(t: { after(fn: () => unknown): unknown }) {
  const ref = {
    state: {
      id: 'zz-auto',
      version: '1.0.0',
      commit: 'a'.repeat(40),
      permissions: PERMS_DEFAULT,
    } as RepoState,
  };
  const ctx = await createPluginHostContext(t, { gitFetchImpl: repoFetch(() => ref.state) });
  await installGitPlugin(ctx, ref.state);
  return { ctx, ref };
}

async function enableAutoAndApply(ctx: HostCtx, ref: { state: RepoState }) {
  ref.state = { ...ref.state, version: '1.1.0', commit: 'b'.repeat(40) };
  const settings = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-auto/settings', {
    body: { autoUpdate: true },
  });
  assert.equal(settings.statusCode, 200, settings.payload);
  const applied = findResult(await checkUpdates(ctx, { autoApply: true }), 'zz-auto');
  assert.equal(applied.autoApplied, true);
  assert.equal(applied.updateAvailable, false);
}

test('自动更新：默认关不应用；开启后应用无新增权限版本并写审计', async (t) => {
  const { ctx, ref } = await setupAutoCtx(t);
  ref.state = { ...ref.state, version: '1.1.0', commit: 'b'.repeat(40) };
  const noAuto = findResult(await checkUpdates(ctx, { autoApply: true }), 'zz-auto');
  assert.equal(noAuto.updateAvailable, true);
  assert.equal(noAuto.autoApplied, undefined);
  assert.equal(ctx.audit('plugin_host.auto_update').length, 0);
  const settings = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-auto/settings', {
    body: { autoUpdate: true },
  });
  assert.equal(settings.statusCode, 200, settings.payload);
  assert.equal(dataOf(settings).autoUpdate, true);
  const applied = findResult(await checkUpdates(ctx, { autoApply: true }), 'zz-auto');
  assert.equal(applied.autoApplied, true);
  assert.equal(applied.updateAvailable, false);
  const detail = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-auto'));
  assert.equal(detail.version, '1.1.0');
  assert.equal(detail.status, 'running');
  const autoAudits = ctx.audit('plugin_host.auto_update');
  assert.equal(autoAudits.length, 1);
  assert.equal((autoAudits[0].detail as JsonRecord).result, 'ok');
  assert.equal((autoAudits[0].detail as JsonRecord).auto, true);
});

test('自动更新权限新增：跳过自动应用并记录 skipped 审计', async (t) => {
  const { ctx, ref } = await setupAutoCtx(t);
  await enableAutoAndApply(ctx, ref);
  ref.state = {
    ...ref.state,
    version: '1.2.0',
    commit: 'c'.repeat(40),
    permissions: { network: ['api.example.com'], hostApi: ['log.write'] },
  };
  const skipped = findResult(await checkUpdates(ctx, { autoApply: true }), 'zz-auto');
  assert.equal(skipped.updateAvailable, true);
  assert.equal(skipped.autoApplied, undefined);
  const skipAudit = ctx.audit('plugin_host.auto_update').at(-1) as JsonRecord;
  assert.equal(skipAudit.detail.result, 'skipped');
  assert.equal(skipAudit.detail.reason, 'permission_added');
  assert.equal(
    dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-auto')).version,
    '1.1.0',
  );
});

test('自动更新失败：回滚旧版本、记录 failed/rolledBack 审计且保持运行', async (t) => {
  const { ctx, ref } = await setupAutoCtx(t);
  await enableAutoAndApply(ctx, ref);
  ref.state = {
    ...ref.state,
    version: '1.3.0',
    commit: 'd'.repeat(40),
    permissions: PERMS_DEFAULT,
    crashEntry: true,
  };
  const failed = findResult(await checkUpdates(ctx, { autoApply: true }), 'zz-auto');
  assert.equal(failed.autoApplied, false);
  assert.equal(failed.rolledBack, true);
  assert.equal(failed.error.code, 'crash');
  const failAudit = ctx.audit('plugin_host.auto_update').at(-1) as JsonRecord;
  assert.equal(failAudit.detail.result, 'failed');
  assert.equal(failAudit.detail.rolledBack, true);
  const after = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-auto'));
  assert.equal(after.version, '1.1.0');
  assert.equal(after.status, 'running');
});

test('设置校验：上传来源禁止 autoUpdate、未知字段/空体/类型错误 422，审计仅记录开关值', async (t) => {
  const ctx = await createPluginHostContext(t);
  const upload = baseManifest({ id: 'zz-settings-up' });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest: upload })))).statusCode,
    201,
  );
  const rejected = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-settings-up/settings', {
    body: { autoUpdate: true },
  });
  assert.equal(rejected.statusCode, 422, rejected.payload);
  assert.equal(
    (JSON.parse(rejected.payload) as { error: { code: string } }).error.code,
    'unsupported',
  );
  const ok = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-settings-up/settings', {
    body: { autoRestart: true },
  });
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.equal(dataOf(ok).autoRestart, true);
  const audit = ctx.audit('plugin_host.settings_update');
  assert.equal(audit.length, 1);
  assert.deepEqual(Object.keys(audit[0].detail as Record<string, unknown>).sort(), [
    'autoRestart',
    'pluginId',
    'result',
    'version',
  ]);
  const empty = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-settings-up/settings', {
    body: {},
  });
  assert.equal(empty.statusCode, 422, empty.payload);
  const bad = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-settings-up/settings', {
    body: { autoRestart: 'yes' },
  });
  assert.equal(bad.statusCode, 422, bad.payload);
  const unknown = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-settings-up/settings', {
    body: { other: true },
  });
  assert.equal(unknown.statusCode, 422, unknown.payload);
  const missing = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-nope/settings', {
    body: { autoRestart: true },
  });
  assert.equal(missing.statusCode, 404, missing.payload);
});

test('定时自动更新：周期任务对已开启 autoUpdate 的插件应用新版本', async (t) => {
  let state: RepoState = {
    id: 'zz-timer',
    version: '1.0.0',
    commit: 'e'.repeat(40),
    permissions: PERMS_DEFAULT,
  };
  const ctx = await createPluginHostContext(t, {
    gitFetchImpl: repoFetch(() => state),
    autoUpdateIntervalMs: 100,
  });
  await installGitPlugin(ctx, state);
  state = { ...state, version: '1.1.0', commit: 'f'.repeat(40) };
  const settings = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-timer/settings', {
    body: { autoUpdate: true },
  });
  assert.equal(settings.statusCode, 200, settings.payload);
  const detail = await ctx.waitFor(
    async () => {
      const res = await ctx.request('GET', '/api/v1/extensions/plugins/zz-timer');
      const data = dataOf(res);
      return data.version === '1.1.0' && data.status === 'running' ? data : null;
    },
    { timeoutMs: 6000 },
  );
  assert.ok(detail);
  assert.equal(detail.version, '1.1.0');
  const file = path.join(ctx.dataDir, 'plugins-data', 'zz-timer', 'version.txt');
  assert.equal(fs.readFileSync(file, 'utf8'), '1.1.0');
  const audit = ctx.audit('plugin_host.auto_update');
  assert.ok(audit.length >= 1);
  assert.equal((audit.at(-1) as JsonRecord).detail.auto, true);
});

test('自动更新失败（插件 busy）：审计 rolledBack=false 且不误报回滚', async (t) => {
  const ref = {
    state: {
      id: 'zz-auto',
      version: '1.0.0',
      commit: 'a'.repeat(40),
      permissions: PERMS_DEFAULT,
      slowDeactivate: true,
    } as RepoState,
  };
  const ctx = await createPluginHostContext(t, { gitFetchImpl: repoFetch(() => ref.state) });
  await installGitPlugin(ctx, ref.state);
  ref.state = { ...ref.state, version: '1.1.0', commit: 'b'.repeat(40) };
  const settings = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-auto/settings', {
    body: { autoUpdate: true },
  });
  assert.equal(settings.statusCode, 200, settings.payload);
  const restart = ctx.request('POST', '/api/v1/extensions/plugins/zz-auto/actions/restart', {
    remoteAddress: freshIp(),
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const result = findResult(await checkUpdates(ctx, { autoApply: true }), 'zz-auto');
  assert.equal(result.autoApplied, false);
  assert.equal(result.rolledBack, false);
  assert.equal(result.error.code, 'plugin_busy');
  const audit = ctx.audit('plugin_host.auto_update').at(-1) as JsonRecord;
  assert.equal(audit.detail.result, 'failed');
  assert.equal(audit.detail.rolledBack, false);
  assert.equal(audit.detail.errorCategory, 'plugin_busy');
  const restartRes = await restart;
  assert.equal(restartRes.statusCode, 200, restartRes.payload);
  const detail = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-auto'));
  assert.equal(detail.version, '1.0.0');
});

test('自动更新新增 publicHttp 权限：跳过自动应用并记录 permission_added', async (t) => {
  const { ctx, ref } = await setupAutoCtx(t);
  await enableAutoAndApply(ctx, ref);
  ref.state = {
    ...ref.state,
    version: '1.2.0',
    commit: 'f'.repeat(40),
    permissions: { ...PERMS_DEFAULT, publicHttp: true },
  };
  const skipped = findResult(await checkUpdates(ctx, { autoApply: true }), 'zz-auto');
  assert.equal(skipped.updateAvailable, true);
  assert.equal(skipped.autoApplied, undefined);
  assert.equal(skipped.permissionAdded.publicHttpAdded, true);
  assert.equal(skipped.permissionAdded.hasAdded, true);
  const audit = ctx.audit('plugin_host.auto_update').at(-1) as JsonRecord;
  assert.equal(audit.detail.result, 'skipped');
  assert.equal(audit.detail.reason, 'permission_added');
  assert.equal(
    dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-auto')).version,
    '1.1.0',
  );
});

test('自动更新新增 subscriptions.content.write 权限：跳过自动应用并记录 permission_added', async (t) => {
  let state: RepoState = {
    id: 'zz-auto-content',
    version: '1.0.0',
    commit: '1'.repeat(40),
    permissions: {
      network: [],
      hostApi: ['subscriptions.read', 'subscriptions.write'],
    },
  };
  const ctx = await createPluginHostContext(t, { gitFetchImpl: repoFetch(() => state) });
  await installGitPlugin(ctx, state);
  const settings = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-auto-content/settings', {
    body: { autoUpdate: true },
  });
  assert.equal(settings.statusCode, 200, settings.payload);
  state = {
    ...state,
    version: '1.1.0',
    commit: '2'.repeat(40),
    permissions: {
      network: [],
      hostApi: ['subscriptions.read', 'subscriptions.write', 'subscriptions.content.write'],
    },
  };
  const skipped = findResult(await checkUpdates(ctx, { autoApply: true }), 'zz-auto-content');
  assert.equal(skipped.updateAvailable, true);
  assert.equal(skipped.autoApplied, undefined);
  assert.deepEqual(skipped.permissionAdded.hostApiAdded, ['subscriptions.content.write']);
  const audit = ctx.audit('plugin_host.auto_update').at(-1) as JsonRecord;
  assert.equal(audit.detail.result, 'skipped');
  assert.equal(audit.detail.reason, 'permission_added');
  assert.equal(
    dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-auto-content')).version,
    '1.0.0',
  );
});
