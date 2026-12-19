/*
 * L1 插件系统移除守卫（4.26.0，借鉴 fastify-no-plugin-effects 做法）。
 *
 * 长期锁定三件事：
 *  (a) 运行时源码不得再 import/注册 L1 模块、路由、契约、公开输出钩子；
 *  (b) PAT Cookie-only 策略不得含任何 `/api/v1/plugins` L1 模板（防未来重注册时
 *      静默变成 PAT 可用或遗漏 Cookie-only），且 L2 条目必须原样保留；
 *  (c) L2 插件宿主面（契约路径/操作、宿主三表、审计动作、前端入口）不受 L1 删除影响。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { COOKIE_ONLY_ROUTES } from '../src/modules/auth/pat/policy.js';
import { API_ROUTES as CONTRACT_ROUTES } from '../src/http/fastify/contracts/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function readRuntimeSources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      // 排除测试文件：旧深链回退等回归用例需要引用 `section=plugins` 等字面量（AC-01-3）。
      else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) {
        out.push(full);
      }
    }
  };
  walk(path.join(ROOT, 'src'));
  walk(path.join(ROOT, 'web', 'src'));
  const server = path.join(ROOT, 'server.ts');
  if (fs.existsSync(server)) out.push(server);
  return out;
}

const L1_PATTERNS: Array<[string, RegExp]> = [
  ['modules/plugins 导入', /from\s+'[^']*modules\/plugins\//],
  ['plugins-routes 引用', /plugins-routes/],
  ['plugins-contracts 引用', /plugins-contracts/],
  ['PublicRulesTransformPort 引用', /PublicRulesTransformPort/],
  ['rules.output.transform 钩子', /rules\.output\.transform/],
  ['官方示例 rules-append-example', /rules-append-example/],
  ['plugin_aggregate_bindings SQL', /plugin_aggregate_bindings/],
  ['L1 API 路径', /\/api\/v1\/plugins(?![\w-])/],
  ['设置页 plugins 分区', /settings\/plugins|section=plugins/],
];

test('守卫(a)：运行时源码零 L1 残留', () => {
  const offenders: string[] = [];
  for (const file of readRuntimeSources()) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [label, pattern] of L1_PATTERNS) {
      if (pattern.test(text)) offenders.push(`${path.relative(ROOT, file)}：${label}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('守卫(b)：PAT Cookie-only 策略无 L1 模板且 L2 条目完整', () => {
  const templates = COOKIE_ONLY_ROUTES.map((route) => String(route));
  for (const template of templates) {
    assert.equal(
      /^\/api\/v1\/plugins(\/|$)/.test(template),
      false,
      `Cookie-only 策略不得含 L1 模板：${template}`,
    );
  }
  for (const expected of [
    '/api/v1/extensions/plugins',
    '/api/v1/extensions/plugins/preview',
    '/api/v1/extensions/plugins/check-updates',
  ]) {
    assert.ok(
      templates.some((template) => template.startsWith(expected)),
      `L2 Cookie-only 条目缺失：${expected}`,
    );
  }
  const policyText = fs.readFileSync(path.join(ROOT, 'src/modules/auth/pat/policy.ts'), 'utf8');
  assert.equal(
    /\/api\/v1\/plugins(?![\w-])/.test(policyText),
    false,
    'policy.ts 源码不得再含 L1 路径字面量',
  );
});

test('守卫(c)：L2 契约路径与宿主面保留', () => {
  const paths = CONTRACT_ROUTES.map((route: { path: string }) => String(route.path));
  for (const expected of [
    '/api/v1/extensions/plugins',
    '/api/v1/extensions/plugins/preview',
    '/api/v1/extensions/plugins/check-updates',
    '/api/v1/extensions/plugins/:id',
    '/api/v1/extensions/plugins/:id/actions/start',
    '/api/v1/extensions/plugins/:id/actions/stop',
    '/api/v1/extensions/plugins/:id/config',
  ]) {
    assert.ok(paths.includes(expected), `L2 契约路径缺失：${expected}`);
  }
  const pluginHostDir = path.join(ROOT, 'src/modules/plugin-host');
  assert.ok(fs.existsSync(pluginHostDir), 'L2 插件宿主模块必须保留');
  assert.ok(
    fs.existsSync(path.join(ROOT, 'src/platform/restore-plugins.ts')),
    'L2 备份恢复链路必须保留',
  );
  const navigation = fs.readFileSync(path.join(ROOT, 'web/src/app/navigation.ts'), 'utf8');
  assert.match(navigation, /key: 'plugins'/, '侧栏扩展 → 插件管理（L2）入口保留');
});
