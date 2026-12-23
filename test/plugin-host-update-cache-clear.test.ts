/*
 * AC-02：插件升级成功 / 回滚成功后，该插件的更新检查缓存条目被清除，
 * 不触发检查更新再次查询列表 updateAvailable=false、无「可升级」徽标。
 * git 仓库行为由注入 gitFetch 模拟；数据写临时 DATA_DIR。
 */
import assert from 'node:assert/strict';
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

interface RepoState {
  id: string;
  version: string;
  commit: string;
  permissions?: Record<string, unknown>;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function tarFor(state: RepoState): Buffer {
  const manifest = baseManifest({
    id: state.id,
    version: state.version,
    ...(state.permissions ? { permissions: state.permissions } : {}),
  });
  const files = pluginFiles({
    manifest,
    entry: `
import fs from 'node:fs'; import path from 'node:path';
export async function activate() {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'version.txt'), '${state.version}');
}
export async function deactivate() {}
`,
    topDir: `repo-${state.commit.slice(0, 7)}`,
  });
  return buildTarGz(
    Object.entries(files).map(([name, data]) => ({ name, data, type: '0' as const })),
  );
}

function repoFetch(getState: () => RepoState) {
  return async (url: string): Promise<Response> => {
    const state = getState();
    if (url === 'https://api.github.com/repos/example/repo')
      return json({ default_branch: 'main' });
    if (url === 'https://api.github.com/repos/example/repo/commits/main') {
      return json({ sha: state.commit });
    }
    if (url === 'https://api.github.com/repos/example/repo/branches/main') {
      return json({ name: 'main' });
    }
    if (url.includes('/git/ref/tags/')) return json({}, 404);
    if (url.endsWith(`/tarball/${state.commit}`)) {
      return new Response(new Uint8Array(tarFor(state)));
    }
    if (
      url.startsWith(`https://raw.githubusercontent.com/example/repo/${state.commit}/plugin.json`)
    ) {
      return new Response(
        JSON.stringify(
          baseManifest({
            id: state.id,
            version: state.version,
            ...(state.permissions ? { permissions: state.permissions } : {}),
          }),
        ),
        { status: 200 },
      );
    }
    return json({}, 404);
  };
}

const PERMS_DEFAULT = { network: [], hostApi: ['log.write'] };

let ipCounter = 1;
function freshIp() {
  ipCounter += 1;
  return `192.0.2.${(ipCounter % 200) + 1}`;
}

async function installGitPlugin(ctx: HostCtx): Promise<void> {
  const preview = await ctx.request('POST', '/api/v1/extensions/plugins/preview', {
    body: { sourceKind: 'git', repoUrl: 'https://github.com/example/repo' },
    remoteAddress: freshIp(),
  });
  assert.equal(preview.statusCode, 200, preview.payload);
  const commit = (JSON.parse(preview.payload) as { data: JsonRecord }).data.resolvedCommit;
  const install = await ctx.request('POST', '/api/v1/extensions/plugins', {
    body: {
      sourceKind: 'git',
      repoUrl: 'https://github.com/example/repo',
      expectedCommit: commit,
      acknowledgeRisk: true,
    },
    remoteAddress: freshIp(),
  });
  assert.equal(install.statusCode, 201, install.payload);
}

function checkUpdates(ctx: HostCtx) {
  return ctx.request('POST', '/api/v1/extensions/plugins/check-updates', {
    body: {},
    remoteAddress: freshIp(),
  });
}

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

async function resultOf(ctx: HostCtx, id: string): Promise<JsonRecord> {
  const results = dataOf(await checkUpdates(ctx)).results as Array<JsonRecord>;
  const found = results.find((item) => item.pluginId === id);
  assert.ok(found, `missing check result ${id}`);
  return found;
}

async function listItemOf(ctx: HostCtx, id: string): Promise<JsonRecord> {
  const listed = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins'));
  const item = (listed.items as Array<JsonRecord>).find((entry) => entry.id === id);
  assert.ok(item, `missing list item ${id}`);
  return item;
}

async function waitForRunning(ctx: HostCtx, id: string): Promise<void> {
  await ctx.waitFor(async () => {
    const detail = dataOf(await ctx.request('GET', `/api/v1/extensions/plugins/${id}`));
    return detail.status === 'running' ? detail : null;
  });
}

/** 制造「可升级」缓存：远端推进到新版本并检查更新（不 autoApply）。 */
async function seedUpdatableCache(
  ctx: HostCtx,
  state: RepoState,
  version: string,
  commitSeed: string,
): Promise<JsonRecord> {
  state.version = version;
  state.commit = commitSeed.repeat(40);
  const result = await resultOf(ctx, state.id);
  assert.equal(result.updateAvailable, true);
  const item = await listItemOf(ctx, state.id);
  assert.equal(item.updateAvailable, true, '前置：缓存中存在可升级结果');
  return result;
}

async function upgradeViaGit(ctx: HostCtx, id: string, commit: string) {
  return ctx.request('POST', `/api/v1/extensions/plugins/${id}/upgrade`, {
    body: {
      sourceKind: 'git',
      repoUrl: 'https://github.com/example/repo',
      expectedCommit: commit,
      acknowledgeRisk: true,
    },
    remoteAddress: freshIp(),
  });
}

test('AC-02 升级成功后清更新缓存：不触发检查更新，列表 updateAvailable=false', async (t) => {
  const ref = {
    state: {
      id: 'zz-cache-up',
      version: '1.0.0',
      commit: '1'.repeat(40),
      permissions: PERMS_DEFAULT,
    } as RepoState,
  };
  const ctx = await createPluginHostContext(t, { gitFetchImpl: repoFetch(() => ref.state) });
  await installGitPlugin(ctx);
  const seeded = await seedUpdatableCache(ctx, ref.state, '1.1.0', '2');
  assert.equal(seeded.targetVersion, '1.1.0');

  const upgrade = await upgradeViaGit(ctx, 'zz-cache-up', '2'.repeat(40));
  assert.equal(upgrade.statusCode, 200, upgrade.payload);
  assert.equal(dataOf(upgrade).version, '1.1.0');
  await waitForRunning(ctx, 'zz-cache-up');

  // 不触发检查更新，直接再查列表：缓存条目已不存在
  const item = await listItemOf(ctx, 'zz-cache-up');
  assert.equal(item.updateAvailable, false);
  assert.equal(item.updateTargetVersion, undefined);
});

test('AC-02 回滚成功后清更新缓存：不触发检查更新，列表 updateAvailable=false', async (t) => {
  const ref = {
    state: {
      id: 'zz-cache-rb',
      version: '1.0.0',
      commit: '1'.repeat(40),
      permissions: PERMS_DEFAULT,
    } as RepoState,
  };
  const ctx = await createPluginHostContext(t, { gitFetchImpl: repoFetch(() => ref.state) });
  await installGitPlugin(ctx);
  await seedUpdatableCache(ctx, ref.state, '1.1.0', '2');
  const upgrade = await upgradeViaGit(ctx, 'zz-cache-rb', '2'.repeat(40));
  assert.equal(upgrade.statusCode, 200, upgrade.payload);
  await waitForRunning(ctx, 'zz-cache-rb');
  assert.equal((await listItemOf(ctx, 'zz-cache-rb')).updateAvailable, false);

  // 重新造出可升级缓存，再回滚到上一版本（1.0.0）
  await seedUpdatableCache(ctx, ref.state, '1.2.0', '3');
  const rollback = await ctx.request('POST', '/api/v1/extensions/plugins/zz-cache-rb/rollback', {
    body: {},
    remoteAddress: freshIp(),
  });
  assert.equal(rollback.statusCode, 200, rollback.payload);
  assert.equal(dataOf(rollback).version, '1.0.0');
  await waitForRunning(ctx, 'zz-cache-rb');

  // 不触发检查更新，直接再查列表：缓存条目已不存在
  const item = await listItemOf(ctx, 'zz-cache-rb');
  assert.equal(item.updateAvailable, false);
  assert.equal(item.updateTargetVersion, undefined);

  // 回滚到旧版后，下一次手动检查更新按真实版本重新判定并重新出现徽标（非缺陷）
  const again = await resultOf(ctx, 'zz-cache-rb');
  assert.equal(again.updateAvailable, true);
});
