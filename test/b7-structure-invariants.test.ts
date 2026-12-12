// B7 结构不变量：门禁/质量配置与最终树一致，不得留下过期路径或例外。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PRIVATE_DIRS } from '../scripts/lib/layer-check.ts';

type FilesManifest = { files?: Record<string, string[]> };
type LayerAllowlist = { entries: unknown[] };
type ProjectProfile = { riskPaths: string[]; healthcheck: string };

const root = path.resolve(import.meta.dirname, '..');
const readJson = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));

test('PRIVATE_DIRS 的目录与 owner 都在最终树中存在', () => {
  for (const { dir, owner } of PRIVATE_DIRS) {
    assert.equal(fs.existsSync(path.join(root, dir)), true, `目录不存在：${dir}`);
    assert.equal(fs.existsSync(path.join(root, owner)), true, `owner 不存在：${owner}`);
  }
});

test('.quality：size-exempt 与 layer-allowlist 0 条；format-exempt 无过期路径', () => {
  assert.deepEqual(
    Object.keys(readJson<FilesManifest>('.quality/size-exempt.json').files || {}),
    [],
  );
  assert.deepEqual(readJson<LayerAllowlist>('.quality/layer-allowlist.json').entries, []);
  const formatExempt = readJson<FilesManifest>('.quality/format-exempt.json').files || {};
  for (const rel of Object.keys(formatExempt)) {
    assert.equal(fs.existsSync(path.join(root, rel)), true, `format-exempt 过期路径：${rel}`);
  }
});

test('project-profile：riskPaths 覆盖当前高风险路径且不含已删旧路径；healthcheck /health', () => {
  // 公开树只有可发布的公共档案；内部生产信息由内部工具目录维护，不参与公开测试。
  const profile = readJson<ProjectProfile>('.quality/project-profile.json');
  const patterns = profile.riskPaths.map((value) => new RegExp(value));
  const highRisk = [
    'server.js',
    'src/entry/fastify-entry.ts',
    'src/composition/fastify-app.ts',
    'src/http/fastify/health.ts',
    'src/platform/db.ts',
    'src/modules/b6a/tasks.ts',
  ];
  for (const file of highRisk) {
    assert.ok(
      patterns.some((pattern) => pattern.test(file)),
      `riskPaths 未覆盖 ${file}`,
    );
  }
  const oldPaths = ['src/db.js', 'src/routes/foo.js', 'src/app.js'];
  for (const file of oldPaths) {
    assert.equal(
      patterns.some((pattern) => pattern.test(file)),
      false,
      `riskPaths 不应再匹配已删除路径 ${file}`,
    );
  }
  assert.match(profile.healthcheck, /\/health$/);
});

test('Docker 与 e2e 配置 healthcheck 仍指向 /health', () => {
  assert.match(
    fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8'),
    /HEALTHCHECK[\s\S]*?\/health/,
  );
  for (const file of ['e2e/playwright.config.ts', 'e2e/ui-check.config.ts']) {
    assert.match(fs.readFileSync(path.join(root, file), 'utf8'), /\/health/, file);
  }
});

test('最终结构：src 根 0 个 .js、src/db 不存在、无旧入口闭包', () => {
  const rootJs = fs
    .readdirSync(path.join(root, 'src'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'));
  assert.deepEqual(
    rootJs.map((entry) => entry.name),
    [],
  );
  for (const rel of [
    'src/db',
    'src/db.js',
    'src/entry/legacy-entry.js',
    'src/composition/app.js',
    'src/infra/lifecycle.js',
    'src/infra/shutdown.js',
    'src/infra/background-tasks.js',
    'src/http/server.js',
    'src/http/router.js',
  ]) {
    assert.equal(fs.existsSync(path.join(root, rel)), false, `${rel} 必须不存在`);
  }
});
