/**
 * 插件系统决策文档契约：L0 保留 + L1 受限转换插件 MVP 交付 + L2 受控插件宿主启动与边界；
 * 自包含无内部路径/工具名；无插件/沙箱专用运行时依赖。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json')) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

function frontmatter(text: string): Record<string, string> {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(match, '缺少 frontmatter');
  return Object.fromEntries(
    match[1]
      .split('\n')
      .map((line) => /^([\w-]+):\s*(.*)$/.exec(line))
      .filter((item): item is RegExpExecArray => item !== null)
      .map((item) => [
        item[1],
        item[2]
          .trim()
          .replace(/^\[|\]$/g, '')
          .replace(/"/g, ''),
      ]),
  );
}

test('插件决策文档 frontmatter、索引与 README 可达', () => {
  const doc = read('docs/plugin-system-decision.md');
  const meta = frontmatter(doc);
  assert.equal(meta.status, 'current');
  assert.equal(meta.canonical_for, 'plugin-system-decision');
  assert.ok(meta.owner && meta.updated);
  assert.match(read('docs/README.md'), /docs\/plugin-system-decision\.md/);
  assert.match(read('README.md'), /docs\/plugin-system-decision\.md/);
});

test('结论（4.26.0 新口径）：L0 保留、L1 已于 4.26.0 移除、L2 为唯一插件系统', () => {
  const doc = read('docs/plugin-system-decision.md');
  for (const needle of [
    'L0 配置化扩展',
    'L1 受限转换插件已于 4.26.0 移除',
    '012_drop_l1_plugins.sql',
    'L2 受控插件宿主 + 插件管理',
    'host.v1.*',
    '无多租户',
    '无强沙箱',
    '无原生 addon',
    '无市场',
    '插件市场',
    '插件管理',
    '插件市场',
    '远程市场一键安装',
    '自动升级',
    '运行时 `npm install`',
    '受控 `npm ci --omit=dev --ignore-scripts`',
    'node:vm',
    'fail-open',
    '自动停用',
  ]) {
    assert.ok(doc.includes(needle), `plugin-system-decision 缺少：${needle}`);
  }
});

test('背景、安全理由与已知限制完整且不夸大绝对隔离', () => {
  const doc = read('docs/plugin-system-decision.md');
  for (const needle of [
    'secret.key',
    '数据库',
    '出站',
    '供应链',
    '备份',
    '审计',
    '单维护者',
    '无签名',
    '同 OS 用户',
    'fail-open',
    '自动停用',
    '4.26.0',
    '59 表',
  ]) {
    assert.ok(doc.includes(needle), `plugin-system-decision 缺少：${needle}`);
  }
  assert.equal(doc.includes('不是内核级隔离/强沙箱'), false, 'L1 隔离表述已随移除删除');
  assert.equal(doc.includes('已启动并交付'), false, '旧「已启动并交付」口径已更新');
  assert.doesNotMatch(doc, /绝对无法逃逸|完全隔离|已支持 L2|支持通用插件系统/);
  assert.ok(read('docs/plugin-host.md').includes('不是内核级隔离或强沙箱'));
});

test('L2 已启动与后续重开条件完整', () => {
  const doc = read('docs/plugin-system-decision.md');
  for (const needle of [
    '2–3 个真实第三方扩展需求',
    '维护者或用户愿意长期使用',
    '隔离、权限、打包',
    'spike',
    '签名/供应链',
    '不冻结 L2 插件契约',
    '近期版本火车',
  ]) {
    assert.ok(doc.includes(needle), `plugin-system-decision 缺少重开条件：${needle}`);
  }
});

test('文档自包含无内部路径/工具名；无通用插件/沙箱依赖', () => {
  const doc = read('docs/plugin-system-decision.md');
  const internalDir = `.${'claude'}`;
  const internalPath = ['', 'data', 'myProject', ''].join('/');
  const forbidden = new RegExp(
    [
      'feishu',
      'pipeline',
      internalDir.replace('.', '\\.'),
      internalPath,
      ['', 'opt', ''].join('/'),
      ['', 'root', ''].join('/'),
    ].join('|'),
  );
  assert.doesNotMatch(doc, forbidden);
  assert.doesNotMatch(doc, /plans\/|roadmap-2026|merged-feature/);
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const name of Object.keys(deps)) {
    if (/^(?:@vitejs\/plugin-|eslint-plugin-)/.test(name)) continue;
    assert.doesNotMatch(name, /plugin|extension|quickjs|isolated-vm|vm2/i);
  }
  // 4.26.0 起 L1 模块已删除；L2 宿主与平台恢复链路保留。
  assert.equal(fs.existsSync(path.join(ROOT, 'src/modules/plugins')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/modules/plugin-host')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts/plugin')), false);
});
