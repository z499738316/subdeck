/*
 * Legado / 阅读书源客户端模拟（Phase 4 批 2，AC-05）：book_source 聚合 `/booksource/<slug>`；
 * 校验状态码、application/json、顶层数组与条数；跳过数取响应头；0 条归 empty_content；
 * 零密钥为匿名可读并写 notes；不返回任何书源名或站点地址。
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
import {
  createSimulationRunner,
  headerOf,
  type SimRequestOutcome,
} from './client-simulation-http.js';
import { parseBookSourceDocument } from './client-simulation-parse.js';
import { resolveAggregateTarget, selectAggregateCredential } from './client-simulation-target.js';
import type { ClientSimulationPorts } from './client-simulation-types.js';
import { throwIfAborted } from '../tools/support.js';

interface LegadoCounts {
  bookSources: number;
  skipped: number;
}

interface LegadoReport extends SimReportBase {
  status: number;
  contentTypeOk: boolean;
  bytes: number;
  counts: LegadoCounts;
  countsConsistent: boolean;
}

type CredentialState = 'secret' | 'no_keys' | 'unavailable';

function targetNameOf(resolution: ReturnType<typeof resolveAggregateTarget>): string {
  if (resolution.status === 'not_found') return '';
  if (
    resolution.status === 'ok' ||
    resolution.status === 'disabled' ||
    resolution.status === 'expired'
  ) {
    return resolution.target.name;
  }
  return resolution.name;
}

function emptyReport(
  resolution: ReturnType<typeof resolveAggregateTarget>,
  aggregateId: number,
  now: () => number,
): LegadoReport {
  const report = buildBaseReport(
    'aggregate',
    aggregateId,
    targetNameOf(resolution),
    now(),
  ) as LegadoReport;
  report.status = 0;
  report.contentTypeOk = false;
  report.bytes = 0;
  report.counts = { bookSources: 0, skipped: 0 };
  report.countsConsistent = false;
  return report;
}

function headerNumber(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): number | null {
  const raw = headerOf(headers, name).trim();
  if (!/^\d+$/.test(raw)) return null;
  return Number(raw);
}

function analyzeOk(
  report: LegadoReport,
  outcome: Extract<SimRequestOutcome, { ok: true }>,
  credential: CredentialState,
): void {
  if (credential === 'unavailable') {
    pushError(report, 'fetch', 'credential_unavailable', outcome.status);
    return;
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    const code = statusFailureCode(outcome.status, credential === 'secret');
    pushError(report, 'fetch', code, outcome.status);
    return;
  }
  if (!report.contentTypeOk) {
    pushError(report, 'fetch', 'format_invalid', outcome.status);
    return;
  }
  const parsed = parseBookSourceDocument(outcome.body);
  if (!parsed.ok) {
    pushError(report, 'fetch', 'format_invalid', outcome.status);
    return;
  }
  report.counts = {
    bookSources: parsed.count,
    skipped: headerNumber(outcome.headers, 'x-subdeck-skipped') ?? 0,
  };
  const headerCount = headerNumber(outcome.headers, 'x-subdeck-book-sources');
  report.countsConsistent = headerCount === parsed.count;
  if (parsed.count === 0) {
    pushError(report, 'fetch', 'empty_content', outcome.status);
  }
}

async function runRequest(
  report: LegadoReport,
  slug: string,
  credential: CredentialState,
  secret: string,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<void> {
  const runner = createSimulationRunner(ports, now, signal);
  const outcome = await runner.request({
    method: 'GET',
    path: `/booksource/${slug}`,
    auth: credential === 'secret' ? { kind: 'queryToken', value: secret } : { kind: 'none' },
  });
  throwIfAborted(signal);
  if (!outcome.ok) {
    pushError(report, 'fetch', outcome.code, outcome.httpStatus);
    return;
  }
  report.status = outcome.status;
  report.bytes = outcome.bytes;
  report.contentTypeOk = contentTypePrefixOk(outcome.headers, 'application/json');
  analyzeOk(report, outcome, credential);
}

async function probeDisabled(
  report: LegadoReport,
  resolution: Extract<
    ReturnType<typeof resolveAggregateTarget>,
    { status: 'disabled' | 'expired' }
  >,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<void> {
  const runner = createSimulationRunner(ports, now, signal);
  const outcome = await runner.request({
    method: 'GET',
    path: `/booksource/${resolution.target.slug}`,
    auth: { kind: 'none' },
  });
  const code = resolution.status === 'disabled' ? 'target_disabled' : 'target_expired';
  if (!outcome.ok) {
    pushError(report, 'target', outcome.code, outcome.httpStatus);
    return;
  }
  report.status = outcome.status;
  report.bytes = outcome.bytes;
  pushError(report, 'target', code, outcome.status);
}

function detailOf(report: LegadoReport): string {
  return `HTTP ${report.status}，书源 ${report.counts.bookSources} 条、跳过 ${report.counts.skipped} 条`;
}

export async function simulateLegadoClient(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  throwIfAborted(signal);
  const startedAt = now();
  const aggregateId = Number(args.aggregateId);
  const resolution = resolveAggregateTarget(db, aggregateId, 'book_source', now());
  const report = emptyReport(resolution, aggregateId, now);
  pushNote(report, CLIENT_NOTES.latency);
  if (resolution.status === 'not_found') {
    pushError(report, 'target', 'target_not_found', 0);
  } else if (resolution.status === 'kind_mismatch') {
    pushError(report, 'target', 'target_kind_mismatch', 0, kindMismatchMessage('book_source'));
  } else if (resolution.status === 'invalid') {
    pushError(report, 'target', 'internal_error', 0);
  } else if (resolution.status === 'disabled' || resolution.status === 'expired') {
    await probeDisabled(report, resolution, ports, now, signal);
  } else {
    report.target = { type: 'aggregate', id: resolution.target.id, name: resolution.target.name };
    const credential = selectAggregateCredential(ports.credential, resolution.target.id);
    if (credential.kind === 'no_keys') pushNote(report, CLIENT_NOTES.anonymousReadable);
    await runRequest(
      report,
      resolution.target.slug,
      credential.kind,
      credential.kind === 'secret' ? credential.value : '',
      ports,
      now,
      signal,
    );
  }
  throwIfAborted(signal);
  sealReport(
    'simulate_legado_client',
    '聚合',
    report,
    report.ok ? detailOf(report) : null,
    startedAt,
    now,
  );
  return report;
}
