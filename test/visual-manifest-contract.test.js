import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/*
 * 视觉基线 manifest 一致性校验（P8-R2 02 §5.5）。
 * 生成目录 .claude/pipeline/visual 是 gitignored 的本地产物：
 * - 未生成时跳过，不阻塞普通单元测试；
 * - 存在时必须满足 commit/HEAD 元数据、sha256、掩码选择器与无敏感值格式；
 * - 霓虹专项只在实际存在 neon 条目时校验数量为 42。
 * 截图数量（194）由 e2e 运行后的命令行校验记录在 03/04，不在单元测试里硬绑。
 */

const repoRoot = path.resolve(import.meta.dirname, '..');
const visualDir = path.join(repoRoot, '.claude/pipeline/visual');
const manifestPath = path.join(visualDir, 'manifest.json');

function listPngs(dir) {
  if (!fs.existsSync(dir)) return [];
  // 视觉基线只写顶层 PNG；e2e/ 子目录是失败截图，不计入 manifest。
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.png'))
    .map((entry) => path.join(dir, entry.name));
}

test('视觉 manifest：元数据、sha256、掩码与无 token 结构', (t) => {
  if (!fs.existsSync(manifestPath)) {
    t.skip('尚未生成 .claude/pipeline/visual/manifest.json');
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.match(String(manifest.commit), /^[0-9a-f]{40}$/, 'manifest.commit 必须是 40 位 commit');
  assert.equal(typeof manifest.worktreeDirty, 'boolean', 'manifest.worktreeDirty 必须是布尔值');
  assert.ok(Array.isArray(manifest.maskSelectors), 'manifest.maskSelectors 必须是数组');
  assert.ok(manifest.maskSelectors.includes('[data-private]'), '默认掩码包含 [data-private]');
  assert.ok(manifest.maskSelectors.includes('input[type="password"]'), '默认掩码包含密码输入框');
  assert.ok(Array.isArray(manifest.entries), 'manifest.entries 必须是数组');

  const pngs = listPngs(visualDir);
  assert.equal(manifest.entries.length, pngs.length, 'manifest 条目数必须与 PNG 数量一致');

  for (const entry of manifest.entries) {
    assert.equal(typeof entry.file, 'string');
    assert.ok(entry.file.endsWith('.png'), `条目必须是 PNG：${entry.file}`);
    const full = path.resolve(repoRoot, entry.file);
    assert.ok(full.startsWith(`${visualDir}${path.sep}`), `截图必须在视觉目录内：${entry.file}`);
    assert.ok(fs.existsSync(full), `截图文件存在：${entry.file}`);
    const digest = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    assert.equal(entry.sha256, digest, `sha256 必须匹配：${entry.file}`);
    assert.ok(['dark', 'light', 'neon'].includes(entry.theme), `未知主题：${entry.theme}`);
    assert.ok(Array.isArray(entry.masks) && entry.masks.length > 0, '每条记录必须包含掩码');
  }

  const serialized = JSON.stringify(manifest);
  for (const pattern of [
    /\?token=/u,
    /sdk_[0-9a-f]{8}_[0-9a-f]{48}/u,
    /token=[A-Za-z0-9_-]{8,}/u,
  ]) {
    assert.doesNotMatch(serialized, pattern, 'manifest 不得包含 token/受保护 URL');
  }

  const neonEntries = manifest.entries.filter((entry) => entry.theme === 'neon');
  if (neonEntries.length > 0) {
    assert.equal(neonEntries.length, 42, '霓虹专项矩阵必须是 42 张');
    assert.deepEqual(
      [...new Set(neonEntries.map((entry) => entry.group))].sort(),
      Array.from({ length: 14 }, (_, index) => `N${String(index + 1).padStart(2, '0')}`),
      '霓虹专项必须覆盖 N01–N14',
    );
  }
});
