/*
 * Prometheus 文本格式生成（VictoriaMetrics /api/v1/import/prometheus）。
 *
 * 指标名只来自本文件白名单；标签键只有 host_id/host_name/group 与
 * monitor_id/name/group。标签值按 Prometheus 规则转义：`\`→`\\`、`"`→`\"`、
 * CR/LF→两字符 `\n`；不输出裸换行。数值必须有限，时间戳必须是整数毫秒。
 * 缺失的可选指标不生成行，不写 0/NaN/Infinity。
 */

export const HOST_LABEL_KEYS = Object.freeze(['host_id', 'host_name', 'group']);
export const SERVICE_LABEL_KEYS = Object.freeze(['monitor_id', 'name', 'group']);

export const HOST_METRICS = Object.freeze({
  cpu: 'subdeck_host_cpu_percent',
  load1: 'subdeck_host_load1',
  load5: 'subdeck_host_load5',
  load15: 'subdeck_host_load15',
  memoryUsed: 'subdeck_host_memory_used_bytes',
  memoryTotal: 'subdeck_host_memory_total_bytes',
  diskUsed: 'subdeck_host_disk_used_bytes',
  diskTotal: 'subdeck_host_disk_total_bytes',
  networkReceiveTotal: 'subdeck_host_network_receive_bytes_total',
  networkTransmitTotal: 'subdeck_host_network_transmit_bytes_total',
  uptime: 'subdeck_host_uptime_seconds',
  latency: 'subdeck_host_latency_ms',
  packetLoss: 'subdeck_host_packet_loss_percent',
  up: 'subdeck_host_up',
});

export const SERVICE_METRICS = Object.freeze({
  up: 'subdeck_service_up',
  latency: 'subdeck_service_latency_ms',
  httpStatus: 'subdeck_service_http_status',
  certExpires: 'subdeck_service_cert_expires_timestamp_seconds',
});

// 查询白名单：只允许这些指标名进入 PromQL / 响应。
export const HOST_METRIC_NAMES = Object.freeze(Object.values(HOST_METRICS));
export const SERVICE_METRIC_NAMES = Object.freeze(Object.values(SERVICE_METRICS));

const HOST_QUERY_METRICS = Object.freeze(
  HOST_METRIC_NAMES.filter(
    (name) =>
      name !== HOST_METRICS.networkReceiveTotal && name !== HOST_METRICS.networkTransmitTotal,
  ),
);

export const HOST_QUERY_NAMES = Object.freeze([
  ...HOST_QUERY_METRICS,
  'subdeck_host_network_receive_bytes_per_second',
  'subdeck_host_network_transmit_bytes_per_second',
]);

export const SERVICE_QUERY_NAMES = Object.freeze([
  'subdeck_service_availability_percent',
  SERVICE_METRICS.latency,
  SERVICE_METRICS.httpStatus,
  SERVICE_METRICS.certExpires,
]);

/** Prometheus 标签值转义；顺序固定：反斜杠 → 引号 → CR/LF。 */
export function escapeLabelValue(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r\n|\r|\n/g, '\\n');
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function formatSample(name, labels, value, timestampMs) {
  if (typeof name !== 'string' || !name) return null;
  if (!finite(value)) return null;
  if (!Number.isSafeInteger(timestampMs)) return null;
  const pairs = [];
  for (const [key, labelValue] of Object.entries(labels || {})) {
    pairs.push(`${key}="${escapeLabelValue(labelValue)}"`);
  }
  return `${name}{${pairs.join(',')}} ${value} ${timestampMs}`;
}

function hostLabels(host) {
  return {
    host_id: String(host.id),
    host_name: String(host.name ?? ''),
    group: String(host.group_name ?? host.group ?? ''),
  };
}

function serviceLabels(monitor) {
  return {
    monitor_id: String(monitor.id),
    name: String(monitor.name ?? ''),
    group: String(monitor.group_name ?? monitor.group ?? ''),
  };
}

function pushHostMetric(lines, labels, name, value, timestampMs) {
  const line = formatSample(name, labels, value, timestampMs);
  if (line) lines.push(line);
}

/**
 * 主机一次成功上报的样本行（最多 14 行）。payload 为 parseReportPayload 的结果：
 * 时间戳用上报 ts（秒）换算为毫秒；可选延迟/丢包缺失时不生成行。
 */
export function buildHostSamples(host, payload) {
  const labels = hostLabels(host);
  const sample = payload?.sample || {};
  const snapshot = payload?.snapshot || {};
  const timestampMs = Number(payload?.ts) * 1000;
  if (!Number.isSafeInteger(timestampMs)) return [];
  const lines = [];
  pushHostMetric(lines, labels, HOST_METRICS.cpu, sample.cpuPct, timestampMs);
  pushHostMetric(lines, labels, HOST_METRICS.load1, sample.load1, timestampMs);
  pushHostMetric(lines, labels, HOST_METRICS.load5, sample.load5, timestampMs);
  pushHostMetric(lines, labels, HOST_METRICS.load15, sample.load15, timestampMs);
  pushHostMetric(lines, labels, HOST_METRICS.memoryUsed, sample.memUsedBytes, timestampMs);
  pushHostMetric(lines, labels, HOST_METRICS.memoryTotal, sample.memTotalBytes, timestampMs);
  pushHostMetric(lines, labels, HOST_METRICS.diskUsed, sample.diskUsedBytes, timestampMs);
  pushHostMetric(lines, labels, HOST_METRICS.diskTotal, sample.diskTotalBytes, timestampMs);
  pushHostMetric(
    lines,
    labels,
    HOST_METRICS.networkReceiveTotal,
    sample.netRxTotalBytes,
    timestampMs,
  );
  pushHostMetric(
    lines,
    labels,
    HOST_METRICS.networkTransmitTotal,
    sample.netTxTotalBytes,
    timestampMs,
  );
  pushHostMetric(lines, labels, HOST_METRICS.uptime, sample.uptimeSeconds, timestampMs);
  pushHostMetric(lines, labels, HOST_METRICS.latency, snapshot.latencyMs, timestampMs);
  pushHostMetric(lines, labels, HOST_METRICS.packetLoss, snapshot.packetLossPct, timestampMs);
  pushHostMetric(lines, labels, HOST_METRICS.up, 1, timestampMs);
  return lines;
}

function certSeconds(value) {
  if (finite(value)) return value > 1e12 ? value / 1000 : value;
  if (typeof value !== 'string' || !value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed / 1000 : null;
}

/**
 * 服务一次已应用探测的样本行。只在 applyProbeResult 返回 applied:true 后调用；
 * 失败探测不写延迟；HTTP 状态只在类型为 http 且 >0 时写；证书由 HTTPS 探测返回。
 */
export function buildServiceSamples(monitor, result, checkedAtIso) {
  const labels = serviceLabels(monitor);
  const timestampMs = Date.parse(String(checkedAtIso ?? ''));
  if (!Number.isSafeInteger(timestampMs)) return [];
  const lines = [];
  const up = result?.ok ? 1 : 0;
  pushHostMetric(lines, labels, SERVICE_METRICS.up, up, timestampMs);
  if (result?.ok && finite(result.responseMs) && result.responseMs >= 0) {
    pushHostMetric(lines, labels, SERVICE_METRICS.latency, result.responseMs, timestampMs);
  }
  if (monitor?.type === 'http' && finite(result?.httpStatus) && result.httpStatus > 0) {
    pushHostMetric(lines, labels, SERVICE_METRICS.httpStatus, result.httpStatus, timestampMs);
  }
  const cert = certSeconds(result?.certExpiresAt);
  if (cert !== null && Number.isFinite(cert) && cert > 0) {
    pushHostMetric(lines, labels, SERVICE_METRICS.certExpires, cert, timestampMs);
  }
  return lines;
}
