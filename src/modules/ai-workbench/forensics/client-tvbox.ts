/*
 * TVBox 客户端模拟（Phase 4 批 2，AC-04）：tvbox 聚合的多仓 `/tvbox/<slug>` 与
 * 单仓 `/tvbox/<slug>?format=single` 各一次；校验状态码、JSON、计数与计数响应头；
 * 过期快照 / 部分成员失败 / 匿名可读只进 notes，不影响 ok；不跟随子源链接。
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
  type SimulationRunner,
} from './client-simulation-http.js';
import { parseTvboxDocument, type TvboxCounts } from './client-simulation-parse.js';
import {
  resolveAggregateTarget,
  selectAggregateCredential,
  type AggregateTargetRow,
} from './client-simulation-target.js';
import type { ClientSimulationPorts, SimulationAuthSpec } from './client-simulation-types.js';
import { throwIfAborted } from '../tools/support.js';

interface TvboxVariant {
  variant: 'multi' | 'single';
  status: number;
  contentTypeOk: boolean;
  bytes: number;
  latencyMs: number;
  stale: boolean;
  partial: boolean;
  countsConsistent: boolean;
  counts: TvboxCounts;
}

interface TvboxReport extends SimReportBase {
  variants: TvboxVariant[];
}

type CredentialState = 'secret' | 'no_keys' | 'unavailable';

function emptyVariant(variant: 'multi' | 'single'): TvboxVariant {
  return {
    variant,
    status: 0,
    contentTypeOk: false,
    bytes: 0,
    latencyMs: 0,
    stale: false,
    partial: false,
    countsConsistent: false,
    counts: { sources: 0, sites: 0, parses: 0, lives: 0 },
  };
}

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

function headerNumber(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): number | null {
  const raw = headerOf(headers, name).trim();
  if (!/^\d+$/.test(raw)) return null;
  return Number(raw);
}

function headerMatchOf(
  variant: 'multi' | 'single',
  headers: Readonly<Record<string, string | string[] | undefined>>,
  counts: TvboxCounts,
): boolean {
  if (variant === 'multi') {
    const urls = headerNumber(headers, 'x-subdeck-urls');
    return urls !== null && urls === counts.sources;
  }
  const sites = headerNumber(headers, 'x-subdeck-sites');
  const lives = headerNumber(headers, 'x-subdeck-lives');
  return sites === counts.sites && lives === counts.lives;
}

function staleOf(headers: Readonly<Record<string, string | string[] | undefined>>): boolean {
  if (headerOf(headers, 'x-subdeck-cache').trim().toLowerCase() === 'stale') return true;
  return headerOf(headers, 'warning').includes('110');
}

function requestForVariant(
  runner: SimulationRunner,
  slug: string,
  variant: 'multi' | 'single',
  credential: CredentialState,
  secret: string,
): Promise<SimRequestOutcome> {
  const auth: SimulationAuthSpec =
    credential === 'secret' ? { kind: 'queryToken', value: secret } : { kind: 'none' };
  return runner.request({
    method: 'GET',
    path: `/tvbox/${slug}`,
    ...(variant === 'single' ? { query: [{ name: 'format', value: 'single' }] } : {}),
    auth,
  });
}

function failureCodeFor(status: number, credential: CredentialState): string {
  if (credential === 'unavailable') return 'credential_unavailable';
  if (credential === 'secret') return statusFailureCode(status, true);
  return status === 429 ? 'rate_limited' : 'http_error';
}

function analyzeVariant(
  report: TvboxReport,
  entry: TvboxVariant,
  outcome: SimRequestOutcome,
  credential: CredentialState,
): void {
  if (!outcome.ok) {
    entry.status = outcome.httpStatus;
    entry.latencyMs = outcome.latencyMs;
    pushError(report, entry.variant, outcome.code, outcome.httpStatus);
    return;
  }
  entry.status = outcome.status;
  entry.bytes = outcome.bytes;
  entry.latencyMs = outcome.latencyMs;
  entry.contentTypeOk = contentTypePrefixOk(outcome.headers, 'application/json');
  entry.stale = staleOf(outcome.headers);
  entry.partial = headerOf(outcome.headers, 'x-subdeck-partial').trim() === '1';
  if (credential === 'unavailable') {
    pushError(report, entry.variant, 'credential_unavailable', outcome.status);
    return;
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    pushError(report, entry.variant, failureCodeFor(outcome.status, credential), outcome.status);
    return;
  }
  if (!entry.contentTypeOk) {
    pushError(report, entry.variant, 'format_invalid', outcome.status);
    return;
  }
  const parsed = parseTvboxDocument(outcome.body, entry.variant);
  if (!parsed.ok) {
    pushError(report, entry.variant, 'format_invalid', outcome.status);
    return;
  }
  entry.counts = parsed.counts;
  entry.countsConsistent = headerMatchOf(entry.variant, outcome.headers, parsed.counts);
  if (entry.stale) pushNote(report, CLIENT_NOTES.staleSnapshot);
  if (entry.partial) pushNote(report, CLIENT_NOTES.partialMembers);
  if (entry.variant === 'multi' ? parsed.counts.sources === 0 : parsed.counts.sites === 0) {
    pushError(report, entry.variant, 'empty_content', outcome.status);
  }
}

async function runVariants(
  report: TvboxReport,
  slug: string,
  credential: CredentialState,
  secret: string,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<void> {
  const runner = createSimulationRunner(ports, now, signal);
  for (const variant of ['multi', 'single'] as const) {
    const entry = emptyVariant(variant);
    report.variants.push(entry);
    const outcome = await requestForVariant(runner, slug, variant, credential, secret);
    throwIfAborted(signal);
    analyzeVariant(report, entry, outcome, credential);
  }
}

function pushBaseNotes(report: TvboxReport): void {
  pushNote(report, CLIENT_NOTES.latency);
  pushNote(report, CLIENT_NOTES.noSecondaryLinks);
}

function successDetail(report: TvboxReport): string | null {
  const multi = report.variants.find((item) => item.variant === 'multi');
  const single = report.variants.find((item) => item.variant === 'single');
  if (!multi || !single) return null;
  return `多仓来源 ${multi.counts.sources} 个、单仓站点 ${single.counts.sites} 个`;
}

async function probeDisabledTarget(
  report: TvboxReport,
  target: AggregateTargetRow,
  code: 'target_disabled' | 'target_expired',
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<void> {
  const runner = createSimulationRunner(ports, now, signal);
  for (const variant of ['multi', 'single'] as const) {
    const entry = emptyVariant(variant);
    report.variants.push(entry);
    const outcome = await requestForVariant(runner, target.slug, variant, 'no_keys', '');
    throwIfAborted(signal);
    if (outcome.ok) {
      entry.status = outcome.status;
      entry.bytes = outcome.bytes;
      entry.latencyMs = outcome.latencyMs;
      if (variant === 'multi') pushError(report, 'target', code, outcome.status);
    } else {
      entry.status = outcome.httpStatus;
      entry.latencyMs = outcome.latencyMs;
      if (variant === 'multi') pushError(report, 'target', outcome.code, outcome.httpStatus);
    }
  }
}

export async function simulateTvboxClient(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  throwIfAborted(signal);
  const startedAt = now();
  const aggregateId = Number(args.aggregateId);
  const resolution = resolveAggregateTarget(db, aggregateId, 'tvbox', now());
  const report = buildBaseReport(
    'aggregate',
    aggregateId,
    targetNameOf(resolution),
    now(),
  ) as TvboxReport;
  report.variants = [];
  pushBaseNotes(report);
  if (resolution.status === 'not_found') {
    pushError(report, 'target', 'target_not_found', 0);
  } else if (resolution.status === 'kind_mismatch') {
    pushError(report, 'target', 'target_kind_mismatch', 0, kindMismatchMessage('tvbox'));
  } else if (resolution.status === 'invalid') {
    pushError(report, 'target', 'internal_error', 0);
  } else if (resolution.status === 'disabled' || resolution.status === 'expired') {
    await probeDisabledTarget(
      report,
      resolution.target,
      resolution.status === 'disabled' ? 'target_disabled' : 'target_expired',
      ports,
      now,
      signal,
    );
  } else {
    report.target = { kind: 'aggregate', id: resolution.target.id, name: resolution.target.name };
    const credential = selectAggregateCredential(ports.credential, resolution.target.id);
    if (credential.kind === 'no_keys') pushNote(report, CLIENT_NOTES.anonymousReadable);
    const secret = credential.kind === 'secret' ? credential.value : '';
    await runVariants(report, resolution.target.slug, credential.kind, secret, ports, now, signal);
  }
  throwIfAborted(signal);
  sealReport(
    'simulate_tvbox_client',
    '聚合',
    report,
    report.ok ? successDetail(report) : null,
    startedAt,
    now,
  );
  return report;
}
