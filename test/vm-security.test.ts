import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/*
 * 安全静态契约（AC-08）：查询路由仅管理员 GET、无任意 PromQL 透传；
 * writer/查询不读对象密文或目标；前端历史代码无 HTML 注入路径；
 * Docker/Compose 不暴露 8428（T1 静态契约之外的本任务面）。
 */
const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

test('metrics 路由只有两个管理员 GET，注册表无写方法', () => {
  const hostsContract = read('src/http/fastify/contracts/b4-hosts-routes-contracts.ts');
  assert.match(hostsContract, /method: 'GET',\s*path: `\/api\/v1\/hosts\$\{ID_PATH\}\/metrics`/);
  assert.match(hostsContract, /operationId: 'hostsMetrics'/);
  const monitorsContract = read('src/http/fastify/contracts/b4-monitors-contracts.ts');
  assert.match(
    monitorsContract,
    /method: 'GET',\s*path: `\/api\/v1\/monitors\$\{ID_PATH\}\/metrics`/,
  );
  assert.match(monitorsContract, /operationId: 'monitorsMetrics'/);
  const hostsRoutes = read('src/http/fastify/routes/b4-hosts-routes.ts');
  assert.match(hostsRoutes, /metrics/);
  const monitorsRoutes = read('src/http/fastify/routes/b4-monitors-routes.ts');
  assert.match(monitorsRoutes, /metrics/);
  for (const rel of ['src/http/routes/metrics.js', 'src/http/routes/hosts-public.js']) {
    assert.equal(fs.existsSync(path.join(root, rel)), false, `${rel} 必须不存在`);
  }
});

test('vm-metrics 不 import db/http/target/token，不接受任意 PromQL 参数', () => {
  const dir = path.join(root, 'src/modules/vm-metrics');
  for (const name of fs.readdirSync(dir)) {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.doesNotMatch(
      source,
      /from\s+['"][^'"]*(db\.js|http\/|monitor-services\/(store|secret-key)|monitor-hosts\/(store|token))/,
      name,
    );
    assert.doesNotMatch(
      source,
      /\b(target_cipher|token_cipher|token_hash|decryptMonitorTarget|revealHostToken)\b/,
      name,
    );
    assert.doesNotMatch(
      source,
      /searchParams\.get\(['"](?:query|expr|metric|start|end)['"]\)/,
      name,
    );
  }
  const query = read('src/modules/vm-metrics/query-range.js');
  assert.match(query, /HOST_METRIC_NAMES/);
  assert.match(query, /host_id/);
  assert.match(query, /monitor_id/);
});

test('writer/客户端日志不拼接标签值或上游正文', () => {
  const writer = read('src/modules/vm-metrics/writer.js');
  assert.doesNotMatch(writer, /\bhost_name\b|\bmonitor_id\b|target|token|body/);
  const client = read('src/modules/vm-metrics/client.js');
  assert.match(client, /category/);
  assert.doesNotMatch(client, /logger\.(warn|error)\([^)]*error\.message/);
});

test('入队调用点只传最小对象，不把完整行交给 vm-metrics', () => {
  const entry = read('src/entry/fastify-entry.ts');
  assert.doesNotMatch(entry, /enqueueHostReportMetrics\(\s*current\s*,/);
  const monitorTasks = read('src/modules/b6a/tasks-monitor.ts');
  assert.doesNotMatch(monitorTasks, /enqueueServiceProbeMetrics\(\s*applied\.monitor\s*,/);
  const service = read('src/modules/vm-metrics/service.js');
  assert.match(service, /function hostMetricFields/);
  assert.match(service, /function serviceMetricFields/);
});

test('查询路径走契约 operation，metrics 参数不手工拼接', () => {
  const api = read('web/src/lib/api/monitor.ts');
  assert.match(api, /request<B4MetricsResponse>\('hostsMetrics'/);
  assert.match(api, /request<B4MetricsResponse>\('monitorsMetrics'/);
  assert.match(api, /query: \{ range, step \}/);
  assert.doesNotMatch(api, /\?range=/);
  assert.doesNotMatch(api, /withQuery\(/);
});

test('前端历史实现无 dangerouslySetInnerHTML/innerHTML/eval', () => {
  const files = [
    'web/src/pages/monitor/history/history-range.tsx',
    'web/src/pages/monitor/history/history-states.tsx',
    'web/src/pages/monitor/history/use-metrics-history.ts',
    'web/src/pages/monitor/hosts/host-history-dialog.tsx',
    'web/src/pages/monitor/hosts/host-history-model.ts',
    'web/src/pages/monitor/services/monitor-history-dialog.tsx',
    'web/src/pages/monitor/services/service-history-model.ts',
  ];
  for (const file of files) {
    const source = read(file);
    assert.doesNotMatch(
      source,
      /dangerouslySetInnerHTML|\binnerHTML\b|\beval\(|new Function/,
      file,
    );
    assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB/, file);
  }
  const api = read('web/src/lib/api/monitor.ts');
  assert.match(api, /hostMetrics: \(id: Id, range: MetricsRange/);
  assert.match(api, /monitorMetrics: \(id: Id, range: MetricsRange/);
});

test('容器不新增 8428 暴露或 host 网络；VM 地址只来自固定配置', () => {
  const compose = read('docker-compose.yml');
  assert.doesNotMatch(compose, /^\s*-\s*["']?[^"'\n]*8428[^"'\n]*["']?\s*$/m);
  assert.doesNotMatch(compose, /^\s*expose:/m);
  assert.doesNotMatch(compose, /network_mode:\s*host/);
  const dockerfile = read('Dockerfile');
  assert.doesNotMatch(dockerfile, /^EXPOSE\s+.*8428/m);
  assert.match(dockerfile, /VM_URL=http:\/\/127\.0\.0\.1:8428/);
});
