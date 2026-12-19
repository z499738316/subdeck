import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { spawn as realSpawn } from 'node:child_process';
import test from 'node:test';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  pluginZip,
  previewUpload,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

interface SpawnRecord {
  args: string[];
  options: JsonRecord;
  killed: boolean;
}

function fakeNpmSpawn(records: SpawnRecord[], behavior: 'ok' | 'fail' | 'hang') {
  return (cmd: string, args: string[], options: JsonRecord) => {
    if (args[1] !== 'ci') return realSpawn(cmd, args, options as never);
    const record: SpawnRecord = { args, options, killed: false };
    records.push(record);
    const child = new EventEmitter() as EventEmitter & JsonRecord;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {
      record.killed = true;
      return true;
    };
    setImmediate(() => {
      if (behavior === 'hang') return;
      if (behavior === 'fail') {
        child.stderr.emit('data', Buffer.from('npm error fake failure'));
        child.emit('close', 1);
        return;
      }
      const target = path.join(String(options.cwd), 'node_modules', 'left-pad');
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'index.js'), 'module.exports = 1;\n');
      child.emit('close', 0);
    });
    return child;
  };
}

const DEP_PKG = { name: 'zz-dep', version: '1.0.0', dependencies: { 'left-pad': '1.0.0' } };
const DEP_LOCK = {
  name: 'zz-dep',
  version: '1.0.0',
  lockfileVersion: 3,
  packages: {
    '': { dependencies: { 'left-pad': '1.0.0' } },
    'node_modules/left-pad': {
      version: '1.0.0',
      resolved: 'http://127.0.0.1:4873/left-pad/-/left-pad-1.0.0.tgz',
      integrity: 'sha512-abcdefghijklmnopqrstuv',
    },
  },
};

test('零依赖插件安装：不执行 npm、目录落盘、状态 running、无 current 链接', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-zero' });
  const pkg = { name: 'zz-zero', version: '1.0.0' };
  const zip = filesToZip(pluginFiles({ manifest, packageJson: pkg }));
  const res = await installUpload(ctx, zip);
  assert.equal(res.statusCode, 201, res.payload);
  const data = (JSON.parse(res.payload) as { data: JsonRecord }).data;
  assert.equal(data.status, 'running');
  assert.equal(data.enabled, true);
  const versionDir = path.join(ctx.dataDir, 'plugins', 'zz-zero', 'versions', '1.0.0');
  assert.equal(fs.existsSync(path.join(versionDir, 'plugin.json')), true);
  assert.equal(fs.statSync(versionDir).mode & 0o777, 0o555);
  assert.equal(fs.statSync(path.join(versionDir, 'plugin.json')).mode & 0o777, 0o444);
  assert.equal(fs.statSync(path.join(ctx.dataDir, 'plugins-data', 'zz-zero')).mode & 0o777, 0o700);
  assert.equal(fs.existsSync(path.join(versionDir, 'node_modules')), false);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins', 'zz-zero', 'current')), false);
  assert.equal(ctx.npmCalls.filter((call) => call.args[1] === 'ci').length, 0);
  const row = ctx.db.prepare('SELECT * FROM host_plugins WHERE id = ?').get('zz-zero') as Record<
    string,
    unknown
  >;
  assert.equal(row.version, '1.0.0');
  assert.equal(row.last_status, 'running');
});

test('重复安装同 id 拒绝；依赖缺 lockfile、file: 依赖与 .npmrc 在预览/安装阶段拒绝', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-dup' });
  assert.equal((await installUpload(ctx, filesToZip(pluginFiles({ manifest })))).statusCode, 201);
  const dup = await installUpload(ctx, filesToZip(pluginFiles({ manifest })));
  assert.equal(dup.statusCode, 409, dup.payload);
  assert.equal(
    (JSON.parse(dup.payload) as { error: { code: string } }).error.code,
    'already_installed',
  );
  const cases: Array<Record<string, unknown>> = [
    { manifest: baseManifest({ id: 'zz-nolock' }), packageJson: DEP_PKG },
    {
      manifest: baseManifest({ id: 'zz-file' }),
      packageJson: { name: 'zz-file', dependencies: { local: 'file:../x' } },
      lockfile: DEP_LOCK,
    },
    {
      manifest: baseManifest({ id: 'zz-npmrc' }),
      packageJson: { name: 'zz-npmrc' },
      extraFiles: { '.npmrc': 'registry=http://evil.invalid/' },
    },
  ];
  for (const item of cases) {
    const zip = filesToZip(
      pluginFiles({
        manifest: item.manifest as Record<string, unknown>,
        packageJson: item.packageJson as Record<string, unknown>,
        ...(item.lockfile ? { lockfile: item.lockfile as Record<string, unknown> } : {}),
        ...(item.extraFiles ? { extraFiles: item.extraFiles as Record<string, string> } : {}),
      }),
    );
    const preview = await previewUpload(ctx, zip);
    assert.equal(preview.statusCode, 422, preview.payload);
    const existing = ctx.db
      .prepare('SELECT id FROM host_plugins WHERE id = ?')
      .get((item.manifest as Record<string, unknown>).id as string);
    assert.equal(existing, undefined);
  }
});

test('依赖插件走受控 npm ci：参数/环境/成功落盘，启停不重复执行 npm', async (t) => {
  const spawns: SpawnRecord[] = [];
  const ctx = await createPluginHostContext(t, {
    npmRegistry: 'http://127.0.0.1:4873/',
    spawnImpl: fakeNpmSpawn(spawns, 'ok'),
  });
  const manifest = baseManifest({
    id: 'zz-dep',
    permissions: { network: [], hostApi: ['log.write'] },
  });
  const zip = filesToZip(pluginFiles({ manifest, packageJson: DEP_PKG, lockfile: DEP_LOCK }));
  const res = await installUpload(ctx, zip);
  assert.equal(res.statusCode, 201, res.payload);
  assert.equal(spawns.length, 1);
  const call = spawns[0];
  assert.ok(call.args.includes('ci'));
  assert.ok(call.args.includes('--omit=dev'));
  assert.ok(call.args.includes('--ignore-scripts'));
  assert.ok(call.args.includes('--no-audit'));
  assert.ok(call.args.includes('--no-fund'));
  const envKeys = Object.keys(call.options.env).sort();
  assert.deepEqual(envKeys, [
    'HOME',
    'PATH',
    'TMPDIR',
    'npm_config_audit',
    'npm_config_cache',
    'npm_config_fund',
    'npm_config_globalconfig',
    'npm_config_loglevel',
    'npm_config_progress',
    'npm_config_registry',
    'npm_config_update_notifier',
    'npm_config_userconfig',
  ]);
  assert.ok(call.options.env.npm_config_registry.startsWith('http://127.0.0.1:4873/'));
  assert.equal(call.options.shell, false);
  const installed = path.join(
    ctx.dataDir,
    'plugins',
    'zz-dep',
    'versions',
    '1.0.0',
    'node_modules',
    'left-pad',
    'index.js',
  );
  assert.equal(fs.existsSync(installed), true);
  const ciCount = () => ctx.npmCalls.filter((call) => call.args[1] === 'ci').length;
  const before = ciCount();
  for (const action of ['stop', 'start', 'restart']) {
    const r = await ctx.request('POST', `/api/v1/extensions/plugins/zz-dep/actions/${action}`);
    assert.equal(r.statusCode, 200, r.payload);
  }
  assert.equal(ciCount(), before);
  const detail = await ctx.request('GET', '/api/v1/extensions/plugins/zz-dep');
  const data = (JSON.parse(detail.payload) as { data: JsonRecord }).data;
  assert.equal(data.source.lockfileSha256 !== undefined, true);
});

test('npm ci 失败或超时：422 dependency_install_failed，不残留记录与目录', async (t) => {
  for (const behavior of ['fail', 'hang'] as const) {
    const spawns: SpawnRecord[] = [];
    const ctx = await createPluginHostContext(t, {
      npmRegistry: 'http://127.0.0.1:4873/',
      spawnImpl: fakeNpmSpawn(spawns, behavior),
      timings: {
        npmTimeoutMs: behavior === 'hang' ? 100 : 15000,
        startTimeoutMs: 4000,
        stopGraceMs: 2000,
      },
    });
    const manifest = baseManifest({ id: `zz-${behavior}` });
    const zip = filesToZip(pluginFiles({ manifest, packageJson: DEP_PKG, lockfile: DEP_LOCK }));
    const res = await installUpload(ctx, zip);
    assert.equal(res.statusCode, 422, res.payload);
    assert.equal(
      (JSON.parse(res.payload) as { error: { code: string } }).error.code,
      'dependency_install_failed',
    );
    assert.equal(spawns.length, 1);
    if (behavior === 'hang') assert.equal(spawns[0].killed, true);
    const row = ctx.db.prepare('SELECT id FROM host_plugins WHERE id = ?').get(`zz-${behavior}`);
    assert.equal(row, undefined);
    assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins', `zz-${behavior}`)), false);
  }
});

test('lockfile 指向非受控 registry 或缺少 integrity 拒绝', async (t) => {
  const ctx = await createPluginHostContext(t, { npmRegistry: 'http://127.0.0.1:4873/' });
  const manifest = baseManifest({ id: 'zz-badlock' });
  const lock = structuredClone(DEP_LOCK);
  (lock.packages['node_modules/left-pad'] as Record<string, unknown>).resolved =
    'https://evil.invalid/left-pad.tgz';
  const zip = pluginZip(manifest, 'export async function activate() {}', {});
  const files = pluginFiles({ manifest, packageJson: DEP_PKG, lockfile: lock });
  const bad = await previewUpload(ctx, filesToZip(files));
  assert.equal(bad.statusCode, 422, bad.payload);
  const missing = structuredClone(DEP_LOCK);
  delete (missing.packages['node_modules/left-pad'] as Record<string, unknown>).integrity;
  const missingRes = await previewUpload(
    ctx,
    filesToZip(pluginFiles({ manifest, packageJson: DEP_PKG, lockfile: missing })),
  );
  assert.equal(missingRes.statusCode, 422, missingRes.payload);
  void zip;
});
