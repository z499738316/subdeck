import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  assertLockfileDependencies,
  assertRuntimeDependencyGovernance,
} from './helpers/runtime-deps.ts';

/*
 * 文档/配置契约（AC-07/09）：VM_URL/VM_QUEUE_MAX/保留期/估算/备份/回滚/
 * 长期指标说明可检索；版本与 CHANGELOG 一致；无运行时依赖；无 schema 改动。
 */
const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));

test('usage 文档覆盖 VM 变量、指标、查询、保留、估算、备份、回滚与安全边界', () => {
  const usage = read('docs/usage.md');
  for (const needle of [
    'VM_URL',
    'VM_QUEUE_MAX',
    'VM_RETENTION_PERIOD',
    'VM_LATENCY_OFFSET',
    'latencyOffsetSeconds',
    'AI 工具豁免',
    '非 loopback',
    '长期指标',
    'subdeck_host_cpu_percent',
    'subdeck_service_up',
    '/api/v1/hosts/:id/metrics',
    '/api/v1/monitors/:id/metrics',
    '10 秒',
    '2000',
    '233M',
    '冷备份',
    '不回填',
    '无鉴权',
    'loopback',
  ]) {
    assert.match(usage, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), needle);
  }
});

test('architecture 文档记录异步写入、查询端点与关闭依赖', () => {
  const architecture = read('docs/architecture.md');
  for (const needle of [
    'vm-metrics',
    'import/prometheus',
    '/api/v1/hosts/<id>/metrics',
    '/api/v1/monitors/<id>/metrics',
    'enabled:false',
    'vm_unavailable',
    'latencyOffsetSeconds',
    'AI/MCP 指标查询工具',
    'flushVmMetrics',
    'SQLite 事务提交后',
  ]) {
    assert.match(architecture, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), needle);
  }
});

test('版本、README 与 CHANGELOG 一致；运行时依赖符合治理约束', () => {
  assertRuntimeDependencyGovernance(pkg, 'package.json');
  assertLockfileDependencies(pkg, lock, 'package-lock.json');
  assert.match(read('README.md'), new RegExp(`当前版本：\\*\\*${pkg.version}\\*\\*`));
  assert.match(read('CHANGELOG.md'), new RegExp(`### ${pkg.version.replace(/\./g, '\\.')}（`));
  assert.match(read('README.md'), /VM_URL/);
  assert.match(read('.env.example'), /VM_URL=http:\/\/127\.0\.0\.1:8428/);
  assert.match(read('.env.example'), /VM_QUEUE_MAX=2000/);
});

test('无 schema/迁移改动：vm-metrics 不建表、不写 SQLite', () => {
  const dir = path.join(root, 'src/modules/vm-metrics');
  for (const name of fs.readdirSync(dir)) {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.doesNotMatch(source, /CREATE TABLE|ALTER TABLE|INSERT INTO|UPDATE\s+\w+\s+SET/i, name);
  }
  const schema = read('src/platform/migrations/sql/001_baseline_3_0.sql');
  assert.doesNotMatch(schema, /vm_metrics|metric_samples|victoria/i, '不得新增指标表');
});
