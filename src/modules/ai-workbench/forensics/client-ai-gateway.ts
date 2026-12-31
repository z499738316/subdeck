/*
 * AI 网关兼容客户端模拟（Phase 4 批 2，AC-06 / AC-14）：ai 聚合 `GET /ai/<slug>/v1/models`，
 * 以 OpenAI 形态（Authorization: Bearer）与 Anthropic 形态（x-api-key + anthropic-version）
 * 各请求一次；只验证协议/模型清单结构，不发推理、不调用上游、不消耗额度。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { CLIENT_NOTES, kindMismatchMessage } from './client-copy.js';
import {
  buildBaseReport,
  pushError,
  pushNote,
  sealReport,
  statusFailureCode,
  type SimReportBase,
} from './client-simulation-common.js';
import {
  createSimulationRunner,
  type SimRequestOutcome,
  type SimulationRunner,
} from './client-simulation-http.js';
import { parseModelListDocument } from './client-simulation-parse.js';
import {
  resolveAggregateTarget,
  selectAggregateCredential,
  type AggregateTargetRow,
} from './client-simulation-target.js';
import type { ClientSimulationPorts, SimulationAuthSpec } from './client-simulation-types.js';
import { throwIfAborted } from '../tools/support.js';

type Protocol = 'openai' | 'anthropic';

interface AiProtocolEntry {
  protocol: Protocol;
  status: number;
  latencyMs: number;
  bytes: number;
  modelCount: number;
  structureOk: boolean;
}

interface AiReport extends SimReportBase {
  protocols: AiProtocolEntry[];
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

function emptyEntry(protocol: Protocol): AiProtocolEntry {
  return { protocol, status: 0, latencyMs: 0, bytes: 0, modelCount: 0, structureOk: false };
}

function authFor(
  protocol: Protocol,
  credential: 'secret' | 'no_keys' | 'unavailable',
  secret: string,
): SimulationAuthSpec {
  if (credential !== 'secret') return { kind: 'none' };
  return protocol === 'openai'
    ? { kind: 'bearer', value: secret }
    : { kind: 'anthropic', value: secret };
}

async function runProtocol(
  report: AiReport,
  slug: string,
  protocol: Protocol,
  credential: 'secret' | 'no_keys' | 'unavailable',
  secret: string,
  runner: SimulationRunner,
  signal: AbortSignal,
): Promise<void> {
  const entry = emptyEntry(protocol);
  report.protocols.push(entry);
  const outcome = await runner.request({
    method: 'GET',
    path: `/ai/${slug}/v1/models`,
    auth: authFor(protocol, credential, secret),
  });
  throwIfAborted(signal);
  analyzeProtocol(report, entry, outcome, credential);
}

function analyzeProtocol(
  report: AiReport,
  entry: AiProtocolEntry,
  outcome: SimRequestOutcome,
  credential: 'secret' | 'no_keys' | 'unavailable',
): void {
  if (!outcome.ok) {
    entry.status = outcome.httpStatus;
    entry.latencyMs = outcome.latencyMs;
    pushError(report, entry.protocol, outcome.code, outcome.httpStatus);
    return;
  }
  entry.status = outcome.status;
  entry.bytes = outcome.bytes;
  entry.latencyMs = outcome.latencyMs;
  if (credential !== 'secret') {
    pushError(report, entry.protocol, 'credential_unavailable', outcome.status);
    return;
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    pushError(report, entry.protocol, statusFailureCode(outcome.status, true), outcome.status);
    return;
  }
  const parsed = parseModelListDocument(outcome.body);
  if (!parsed.ok) {
    pushError(report, entry.protocol, 'format_invalid', outcome.status);
    return;
  }
  entry.structureOk = true;
  entry.modelCount = parsed.count;
  if (parsed.count === 0) {
    pushError(report, entry.protocol, 'empty_content', outcome.status);
  }
}

function pushBaseNotes(report: AiReport): void {
  pushNote(report, CLIENT_NOTES.latency);
  pushNote(report, CLIENT_NOTES.noInference);
}

async function probeDisabled(
  report: AiReport,
  target: AggregateTargetRow,
  code: 'target_disabled' | 'target_expired',
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<void> {
  const runner = createSimulationRunner(ports, now, signal);
  let httpStatus = 0;
  let failed = false;
  for (const protocol of ['openai', 'anthropic'] as const) {
    const entry = emptyEntry(protocol);
    report.protocols.push(entry);
    const outcome = await runner.request({
      method: 'GET',
      path: `/ai/${target.slug}/v1/models`,
      auth: { kind: 'none' },
    });
    throwIfAborted(signal);
    if (!outcome.ok) {
      entry.status = outcome.httpStatus;
      entry.latencyMs = outcome.latencyMs;
      pushError(report, 'target', outcome.code, outcome.httpStatus);
      failed = true;
      continue;
    }
    entry.status = outcome.status;
    entry.bytes = outcome.bytes;
    entry.latencyMs = outcome.latencyMs;
    if (!failed) httpStatus = outcome.status;
  }
  if (!failed) pushError(report, 'target', code, httpStatus);
}

function detailOf(report: AiReport): string {
  const openai = report.protocols.find((item) => item.protocol === 'openai');
  const anthropic = report.protocols.find((item) => item.protocol === 'anthropic');
  const count = openai?.modelCount ?? anthropic?.modelCount ?? 0;
  return `模型 ${count} 个`;
}

async function handleResolution(
  report: AiReport,
  resolution: ReturnType<typeof resolveAggregateTarget>,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<boolean> {
  if (resolution.status === 'not_found') {
    pushError(report, 'target', 'target_not_found', 0);
    return true;
  }
  if (resolution.status === 'kind_mismatch') {
    pushError(report, 'target', 'target_kind_mismatch', 0, kindMismatchMessage('ai'));
    return true;
  }
  if (resolution.status === 'invalid') {
    pushError(report, 'target', 'internal_error', 0);
    return true;
  }
  if (resolution.status === 'disabled' || resolution.status === 'expired') {
    await probeDisabled(
      report,
      resolution.target,
      resolution.status === 'disabled' ? 'target_disabled' : 'target_expired',
      ports,
      now,
      signal,
    );
    return true;
  }
  return false;
}

async function runBothProtocols(
  report: AiReport,
  resolution: ReturnType<typeof resolveAggregateTarget>,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<void> {
  if (resolution.status !== 'ok') return;
  report.target = { type: 'aggregate', id: resolution.target.id, name: resolution.target.name };
  const credential = selectAggregateCredential(ports.credential, resolution.target.id);
  const secret = credential.kind === 'secret' ? credential.value : '';
  const runner = createSimulationRunner(ports, now, signal);
  for (const protocol of ['openai', 'anthropic'] as const) {
    await runProtocol(
      report,
      resolution.target.slug,
      protocol,
      credential.kind,
      secret,
      runner,
      signal,
    );
  }
}

export async function simulateAiGatewayClient(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  throwIfAborted(signal);
  const startedAt = now();
  const aggregateId = Number(args.aggregateId);
  const resolution = resolveAggregateTarget(db, aggregateId, 'ai', now());
  const report = buildBaseReport(
    'aggregate',
    aggregateId,
    targetNameOf(resolution),
    now(),
  ) as AiReport;
  report.protocols = [];
  pushBaseNotes(report);
  if (!(await handleResolution(report, resolution, ports, now, signal))) {
    await runBothProtocols(report, resolution, ports, now, signal);
  }
  throwIfAborted(signal);
  sealReport(
    'simulate_ai_gateway_client',
    '聚合',
    report,
    report.ok ? detailOf(report) : null,
    startedAt,
    now,
  );
  return report;
}
