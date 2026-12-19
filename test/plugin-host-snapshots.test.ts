import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  createSnapshot,
  deletePluginSnapshots,
  listSnapshots,
  restoreSnapshot,
} from '../src/modules/plugin-host/snapshots.js';
import { createPluginHostContext } from './helpers/plugin-host-fixtures.ts';

function write(file: string, content = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

test('快照：排除 logs/tmp、保留嵌套数据、最多保留 2 份且按时间淘汰最旧', async (t) => {
  const host = await createPluginHostContext(t);
  const root = path.join(host.dataDir, 'plugins-data', 'zz-snap');
  write(path.join(root, 'data.json'), '{"v":1}');
  write(path.join(root, 'sub', 'nested.txt'), 'nested');
  write(path.join(root, 'logs', 'app.log'), 'log');
  write(path.join(root, 'tmp', 'work.bin'), 'tmp');
  let now = 1_700_000_000_000;
  const clock = () => now;
  const first = createSnapshot(host.dataDir, 'zz-snap', '1.0.0', clock);
  assert.match(first, /^1\.0\.0-/);
  const snapDir = path.join(host.dataDir, 'plugin-snapshots', 'zz-snap', first);
  assert.equal(fs.existsSync(path.join(snapDir, 'data.json')), true);
  assert.equal(fs.existsSync(path.join(snapDir, 'sub', 'nested.txt')), true);
  assert.equal(fs.existsSync(path.join(snapDir, 'logs')), false);
  assert.equal(fs.existsSync(path.join(snapDir, 'tmp')), false);
  now += 1000;
  const second = createSnapshot(host.dataDir, 'zz-snap', '1.1.0', clock);
  now += 1000;
  const third = createSnapshot(host.dataDir, 'zz-snap', '1.2.0', clock);
  const names = listSnapshots(host.dataDir, 'zz-snap');
  assert.equal(names.length, 2);
  assert.equal(names.includes(first), false);
  assert.equal(names.includes(second), true);
  assert.equal(names.includes(third), true);
  deletePluginSnapshots(host.dataDir, 'zz-snap');
  assert.equal(fs.existsSync(path.join(host.dataDir, 'plugin-snapshots', 'zz-snap')), false);
});

test('恢复快照：替换数据但保留当前 logs/tmp；快照缺失/名称非法/符号链接拒绝', async (t) => {
  const host = await createPluginHostContext(t);
  const root = path.join(host.dataDir, 'plugins-data', 'zz-restore');
  write(path.join(root, 'data.json'), '{"v":1}');
  write(path.join(root, 'logs', 'keep.log'), 'current-log');
  write(path.join(root, 'tmp', 'keep.tmp'), 'current-tmp');
  const name = createSnapshot(host.dataDir, 'zz-restore', '1.0.0', () => 1_700_000_000_000);
  write(path.join(root, 'data.json'), '{"v":2}');
  write(path.join(root, 'extra.txt'), 'new');
  fs.rmSync(path.join(root, 'logs', 'keep.log'), { force: true });
  write(path.join(root, 'logs', 'new.log'), 'new-log');
  restoreSnapshot(host.dataDir, 'zz-restore', name);
  assert.equal(fs.readFileSync(path.join(root, 'data.json'), 'utf8'), '{"v":1}');
  assert.equal(fs.existsSync(path.join(root, 'extra.txt')), false);
  assert.equal(fs.readFileSync(path.join(root, 'logs', 'new.log'), 'utf8'), 'new-log');
  assert.equal(fs.readFileSync(path.join(root, 'tmp', 'keep.tmp'), 'utf8'), 'current-tmp');
  assert.throws(() => restoreSnapshot(host.dataDir, 'zz-restore', '../evil'), {
    message: /快照/,
  });
  assert.throws(() => restoreSnapshot(host.dataDir, 'zz-restore', 'missing'), {
    message: /快照/,
  });
  const snapDir = path.join(host.dataDir, 'plugin-snapshots', 'zz-restore', name);
  fs.symlinkSync('/etc/passwd', path.join(snapDir, 'leak'));
  assert.throws(
    () => restoreSnapshot(host.dataDir, 'zz-restore', name),
    (err: unknown) => (err as { extra?: { code?: string } }).extra?.code === 'snapshot_failed',
  );
  assert.equal(fs.existsSync(path.join(root, 'leak')), false);
  assert.equal(fs.readFileSync(path.join(root, 'data.json'), 'utf8'), '{"v":1}');
});
