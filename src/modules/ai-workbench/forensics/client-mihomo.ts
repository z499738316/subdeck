/*
 * mihomo / Nikki 客户端模拟（Phase 4 批 2，AC-03）：只测 `profile` 整包聚合
 * `/profile/<slug>`；带访问密钥（query token，与复制受保护链接同形）或匿名探测失败状态；
 * 校验状态码、text/yaml、YAML 顶层映射与五类计数；不跟随 proxy-providers 链接。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { CLIENT_NOTES, kindMismatchMessage } from './client-copy.js';
import {
  buildBaseReport,
  contentTypePrefixOk,
  pushError,
  pushNote,
  sealReport,
  statusFailureCode,
  type SimReportBase,
} from './client-simulation-common.js';
import { createSimulationRunner } from './client-simulation-http.js';
import { parseProfileDocument, type MihomoCounts } from './client-simulation-parse.js';
import { resolveAggregateTarget, selectAggregateCredential } from './client-simulation-target.js';
import type { ClientSimulationPorts } from './client-simulation-types.js';
import { throwIfAborted } from '../tools/support.js';

interface MihomoReport extends SimReportBase {
  status: number;
  contentTypeOk: boolean;
  bytes: number;
  counts: MihomoCounts;
}

function nameOfTarget(resolution: ReturnType<typeof resolveAggregateTarget>): string {
  if (resolution.status === 'not_found') return '';
  if (resolution.status === 'ok') return resolution.target.name;
  if (resolution.status === 'disabled' || resolution.status === 'expired') {
    return resolution.target.name;
  }
  return resolution.name;
}

function detailOf(status: number, counts: MihomoCounts): string {
  return `HTTP ${status}，节点 ${counts.nodes} 个、节点来源 ${counts.nodeProviders} 个、策略组 ${counts.groups} 个、规则 ${counts.rules} 条、规则集 ${counts.ruleProviders} 个`;
}

function emptyMihomoReport(
  resolution: ReturnType<typeof resolveAggregateTarget>,
  aggregateId: number,
  now: () => number,
): MihomoReport {
  const report = buildBaseReport(
    'aggregate',
    aggregateId,
    nameOfTarget(resolution),
    now(),
  ) as MihomoReport;
  report.status = 0;
  report.contentTypeOk = false;
  report.bytes = 0;
  report.counts = { nodes: 0, nodeProviders: 0, groups: 0, rules: 0, ruleProviders: 0 };
  return report;
}

function pushBaseNotes(report: MihomoReport): void {
  pushNote(report, CLIENT_NOTES.latency);
  pushNote(report, CLIENT_NOTES.noSecondaryLinks);
}

async function probeDisabled(
  report: MihomoReport,
  slug: string,
  code: 'target_disabled' | 'target_expired',
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<MihomoReport> {
  const runner = createSimulationRunner(ports, now, signal);
  const outcome = await runner.request({
    method: 'GET',
    path: `/profile/${slug}`,
    auth: { kind: 'none' },
  });
  if (!outcome.ok) {
    pushError(report, 'target', outcome.code, outcome.httpStatus);
  } else {
    report.status = outcome.status;
    report.bytes = outcome.bytes;
    pushError(report, 'target', code, outcome.status);
  }
  return report;
}

async function runAuthorized(
  report: MihomoReport,
  slug: string,
  secret: string,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<MihomoReport> {
  const runner = createSimulationRunner(ports, now, signal);
  const outcome = await runner.request({
    method: 'GET',
    path: `/profile/${slug}`,
    auth: { kind: 'queryToken', value: secret },
  });
  throwIfAborted(signal);
  if (!outcome.ok) {
    pushError(report, 'fetch', outcome.code, outcome.httpStatus);
    return report;
  }
  report.status = outcome.status;
  report.bytes = outcome.bytes;
  report.contentTypeOk = contentTypePrefixOk(outcome.headers, 'text/yaml');
  if (outcome.status < 200 || outcome.status >= 300) {
    pushError(report, 'fetch', statusFailureCode(outcome.status, true), outcome.status);
    return report;
  }
  if (!report.contentTypeOk) {
    pushError(report, 'fetch', 'format_invalid', outcome.status);
    return report;
  }
  const parsed = parseProfileDocument(outcome.body);
  if (!parsed.ok) {
    pushError(report, 'fetch', 'format_invalid', outcome.status);
    return report;
  }
  report.counts = parsed.counts;
  if (parsed.counts.nodes === 0 && parsed.counts.nodeProviders === 0) {
    pushError(report, 'fetch', 'empty_content', outcome.status);
    return report;
  }
  if (parsed.counts.groups === 0) pushNote(report, CLIENT_NOTES.emptyGroups);
  if (parsed.counts.rules === 0) pushNote(report, CLIENT_NOTES.emptyRules);
  return report;
}

async function runWithoutCredential(
  report: MihomoReport,
  slug: string,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<MihomoReport> {
  const runner = createSimulationRunner(ports, now, signal);
  const outcome = await runner.request({
    method: 'GET',
    path: `/profile/${slug}`,
    auth: { kind: 'none' },
  });
  throwIfAborted(signal);
  if (!outcome.ok) {
    pushError(report, 'fetch', outcome.code, outcome.httpStatus);
    return report;
  }
  report.status = outcome.status;
  report.bytes = outcome.bytes;
  pushError(report, 'fetch', 'credential_unavailable', outcome.status);
  return report;
}

export async function simulateMihomoClient(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  throwIfAborted(signal);
  const startedAt = now();
  const aggregateId = Number(args.aggregateId);
  const resolution = resolveAggregateTarget(db, aggregateId, 'profile', now());
  const report = emptyMihomoReport(resolution, aggregateId, now);
  pushBaseNotes(report);
  if (resolution.status === 'not_found') {
    pushError(report, 'target', 'target_not_found', 0);
  } else if (resolution.status === 'kind_mismatch') {
    pushError(report, 'target', 'target_kind_mismatch', 0, kindMismatchMessage('profile'));
  } else if (resolution.status === 'invalid') {
    pushError(report, 'target', 'internal_error', 0);
  } else if (resolution.status === 'disabled' || resolution.status === 'expired') {
    await probeDisabled(
      report,
      resolution.target.slug,
      resolution.status === 'disabled' ? 'target_disabled' : 'target_expired',
      ports,
      now,
      signal,
    );
  } else {
    report.target = { kind: 'aggregate', id: resolution.target.id, name: resolution.target.name };
    const credential = selectAggregateCredential(ports.credential, resolution.target.id);
    if (credential.kind === 'secret') {
      await runAuthorized(report, resolution.target.slug, credential.value, ports, now, signal);
    } else {
      await runWithoutCredential(report, resolution.target.slug, ports, now, signal);
    }
  }
  throwIfAborted(signal);
  sealReport(
    'simulate_mihomo_client',
    '聚合',
    report,
    report.ok ? detailOf(report.status, report.counts) : null,
    startedAt,
    now,
  );
  return report;
}
