/**
 * 插件系统复盘决策文档契约：仅文档、无插件代码/注册表/钩子/依赖，自包含无内部计划路径。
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

test('结论明确：近期不做通用插件系统，仅保留 L0 配置化扩展', () => {
  const doc = read('docs/plugin-system-decision.md');
  for (const needle of [
    '不做通用插件系统',
    '插件运行时',
    '插件注册表',
    '插件市场',
    'L1 转换钩子',
    '事件钩子',
    '公开插件契约',
    'L0 配置化扩展',
    'MCP',
    '端点',
    '预设',
    'Webhook',
    '模板',
    '第三方链接导入',
    '通用文件',
  ]) {
    assert.ok(doc.includes(needle), `plugin-system-decision 缺少：${needle}`);
  }
});

test('理由覆盖隔离、兼容性、运维/供应链与维护成本', () => {
  const doc = read('docs/plugin-system-decision.md');
  for (const needle of [
    '同进程',
    'secret.key',
    '数据库',
    '出站',
    'node:vm',
    '锁死兼容',
    '兼容矩阵',
    '供应链',
    '备份',
    '审计',
    '单维护者',
    '测试',
  ]) {
    assert.ok(doc.includes(needle), `plugin-system-decision 缺少理由：${needle}`);
  }
});

test('重开条件与触发门槛完整', () => {
  const doc = read('docs/plugin-system-decision.md');
  for (const needle of [
    'W1–W4',
    '2–3 个真实第三方扩展需求',
    '维护者或用户愿意长期使用',
    '隔离、权限、打包',
    'spike',
    '单个受限转换钩子',
    '官方示例',
    'dogfooding',
    '不冻结任何插件契约',
    '近期版本火车',
  ]) {
    assert.ok(doc.includes(needle), `plugin-system-decision 缺少重开条件：${needle}`);
  }
});

test('文档自包含无内部计划路径/工具名，且无插件代码或依赖', () => {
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
    assert.doesNotMatch(name, /plugin|extension/i);
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'src/modules/plugins')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts/plugin')), false);
});
