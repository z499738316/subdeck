/*
 * MCP 客户端模拟（Phase 4 批 2，AC-07 / AC-13）：匿名鉴权探针走真实处理器（inject），
 * 虚拟令牌上下文经 b5b seam 执行 initialize + cache-only tools/list；
 * 只输出布尔与计数（profile / scopeLimited / toolCount / truncated），不出工具名/令牌/地址。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { CLIENT_BUILTIN_MCP_NAME, CLIENT_NOTES } from './client-copy.js';
import {
  buildBaseReport,
  pushError,
  pushNote,
  sealReport,
  type SimReportBase,
} from './client-simulation-common.js';
import {
  createSimulationRunner,
  headerOf,
  SIM_TOTAL_TIMEOUT_MS,
} from './client-simulation-http.js';
import type {
  ClientSimulationPorts,
  McpSimulationOutcome,
  McpSimulationTargetInput,
} from './client-simulation-types.js';
import { ToolDispatchError } from '../tools/types.js';
import { throwIfAborted } from '../tools/support.js';

interface McpProbeEntry {
  status: number;
  rejected: boolean;
}

interface McpStepEntry {
  status: number;
  latencyMs: number;
  ok: boolean;
}

interface McpInitializeEntry extends McpStepEntry {
  protocolVersionOk: boolean;
}

interface McpToolsListEntry extends McpStepEntry {
  toolCount: number;
  truncated: boolean;
}

interface McpReport extends SimReportBase {
  virtualIdentity: boolean;
  profile: string;
  scopeLimited: boolean;
  anonymousProbe: McpProbeEntry;
  initialize: McpInitializeEntry;
  toolsList: McpToolsListEntry;
}

interface SeamCall {
  ok: true;
  outcome: McpSimulationOutcome;
}
interface SeamFailure {
  ok: false;
  code: string;
  httpStatus: number;
}

const PROBE_BODY = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
const PROBE_PATH = /^\/mcp(?:\/[sg]\/[A-Za-z0-9_-]+)?$/;
const PROFILE_VALUES = ['readonly', 'builder', 'full', 'admin'];
const STEP_ERROR_CODES = new Set([
  'rpc_error',
  'cache_cold',
  'timeout',
  'response_too_large',
  'format_invalid',
  'internal_error',
]);

function parseMcpArgs(args: Record<string, unknown>): McpSimulationTargetInput {
  const type = args.targetType;
  if (type !== 'builtin' && type !== 'server' && type !== 'aggregation') {
    throw new ToolDispatchError('invalid_args', 'MCP 端点类型不合法');
  }
  const targetId = args.targetId;
  if (type === 'builtin') {
    if (targetId !== undefined) throw new ToolDispatchError('invalid_args', '内置端点不接受编号');
    return { type, id: 0 };
  }
  if (typeof targetId !== 'number' || !Number.isInteger(targetId) || targetId < 1) {
    throw new ToolDispatchError('invalid_args', '该端点类型须提供正整数编号');
  }
  return { type, id: targetId };
}

function emptyReport(type: string, id: number, name: string, now: number): McpReport {
  const report = buildBaseReport(type, id, name, now) as McpReport;
  report.virtualIdentity = true;
  report.profile = '';
  report.scopeLimited = false;
  report.anonymousProbe = { status: 0, rejected: false };
  report.initialize = { status: 0, latencyMs: 0, ok: false, protocolVersionOk: false };
  report.toolsList = { status: 0, latencyMs: 0, ok: false, toolCount: 0, truncated: false };
  return report;
}

async function callSeam(
  ports: ClientSimulationPorts,
  input: McpSimulationTargetInput,
  startedAt: number,
  now: () => number,
  signal: AbortSignal,
): Promise<SeamCall | SeamFailure> {
  const fn = ports.mcp;
  if (typeof fn !== 'function') {
    return { ok: false, code: 'internal_error', httpStatus: 0 };
  }
  const remaining = SIM_TOTAL_TIMEOUT_MS - (Number(now()) - startedAt);
  if (remaining <= 0) return { ok: false, code: 'timeout', httpStatus: 0 };
  const timeoutMs = Math.min(5000, remaining);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<SeamFailure>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, code: 'timeout', httpStatus: 0 }), timeoutMs);
    if (timer && typeof timer === 'object' && 'unref' in timer) timer.unref();
  });
  const pending = Promise.resolve()
    .then(() => fn(input))
    .then(
      (outcome): SeamCall => ({ ok: true, outcome }),
      (): SeamFailure => ({ ok: false, code: 'internal_error', httpStatus: 0 }),
    );
  pending.catch((): undefined => undefined);
  const result = await Promise.race([pending, timeout]);
  if (timer) clearTimeout(timer);
  if (signal.aborted) return { ok: false, code: 'timeout', httpStatus: 0 };
  return result;
}

async function runProbe(
  report: McpReport,
  path: string,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<void> {
  const runner = createSimulationRunner(ports, now, signal);
  const outcome = await runner.request({
    method: 'POST',
    path,
    auth: { kind: 'none' },
    body: PROBE_BODY,
  });
  throwIfAborted(signal);
  if (!outcome.ok) {
    report.anonymousProbe = { status: outcome.httpStatus, rejected: false };
    pushError(report, 'anonymousProbe', outcome.code, outcome.httpStatus);
    return;
  }
  const challenge = headerOf(outcome.headers, 'www-authenticate').toLowerCase();
  const rejected = outcome.status === 401 && challenge.includes('bearer');
  report.anonymousProbe = { status: outcome.status, rejected };
  if (!rejected) pushError(report, 'anonymousProbe', 'auth_failed', outcome.status);
}

function mappedStepCode(code: string): string {
  return STEP_ERROR_CODES.has(code) ? code : 'internal_error';
}

function errorOfStep(error: { code: string; httpStatus: number } | undefined): string {
  return mappedStepCode(String(error?.code ?? ''));
}

function analyzeInitialize(report: McpReport, outcome: McpSimulationOutcome): void {
  const init = outcome.initialize;
  if (!init) {
    pushError(report, 'initialize', 'format_invalid', 0);
    return;
  }
  report.initialize = {
    status: Number(init.status) || 0,
    latencyMs: Math.max(0, Number(init.latencyMs) || 0),
    ok: Boolean(init.ok),
    protocolVersionOk: Boolean(init.protocolVersionOk),
  };
  if (init.error) {
    pushError(
      report,
      'initialize',
      errorOfStep(init.error),
      Number(init.error.httpStatus) || Number(init.status) || 0,
    );
    return;
  }
  if (!init.ok || !init.protocolVersionOk) {
    pushError(report, 'initialize', 'format_invalid', Number(init.status) || 200);
  }
}

function analyzeToolsList(report: McpReport, outcome: McpSimulationOutcome): void {
  const list = outcome.toolsList;
  if (!list) {
    pushError(report, 'toolsList', 'format_invalid', 0);
    return;
  }
  report.toolsList = {
    status: Number(list.status) || 0,
    latencyMs: Math.max(0, Number(list.latencyMs) || 0),
    ok: Boolean(list.ok),
    toolCount: Math.max(0, Number(list.toolCount) || 0),
    truncated: Boolean(list.truncated),
  };
  if (list.error) {
    pushError(
      report,
      'toolsList',
      errorOfStep(list.error),
      Number(list.error.httpStatus) || Number(list.status) || 0,
    );
  } else if (!list.ok) {
    pushError(report, 'toolsList', 'format_invalid', Number(list.status) || 0);
  } else if (report.toolsList.toolCount === 0 && !report.toolsList.truncated) {
    pushError(report, 'toolsList', 'empty_content', Number(list.status) || 200);
  }
  if (report.toolsList.truncated) pushNote(report, CLIENT_NOTES.toolsTruncated);
}

function applyVirtualOutcome(report: McpReport, outcome: McpSimulationOutcome): void {
  if (outcome.status === 'disabled') {
    pushError(report, 'target', 'target_disabled', 0);
    return;
  }
  if (outcome.status === 'expired') {
    pushError(report, 'target', 'target_expired', 0);
    return;
  }
  if (outcome.credential !== 'ok') {
    pushError(report, 'target', 'credential_unavailable', 0);
    return;
  }
  const profile = String(outcome.profile || '');
  if (profile && !PROFILE_VALUES.includes(profile)) {
    pushError(report, 'target', 'internal_error', 0);
    return;
  }
  report.profile = profile;
  report.scopeLimited = Boolean(outcome.scopeLimited);
  analyzeInitialize(report, outcome);
  analyzeToolsList(report, outcome);
}

function targetIdOf(input: McpSimulationTargetInput): number {
  return input.type === 'builtin' ? 0 : input.id;
}

function seamErrorCode(failure: SeamFailure): string {
  return STEP_ERROR_CODES.has(failure.code) ? failure.code : 'internal_error';
}

export async function simulateMcpClient(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  ports: ClientSimulationPorts,
  now: () => number,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  void db;
  throwIfAborted(signal);
  const input = parseMcpArgs(args);
  const startedAt = now();
  const initialName = input.type === 'builtin' ? CLIENT_BUILTIN_MCP_NAME : '';
  const report = emptyReport(input.type, targetIdOf(input), initialName, now());
  pushNote(report, CLIENT_NOTES.latency);
  pushNote(report, CLIENT_NOTES.mcpVirtualAuth);
  const seam = await callSeam(ports, input, startedAt, now, signal);
  throwIfAborted(signal);
  if (!seam.ok) {
    pushError(report, 'target', seamErrorCode(seam), seam.httpStatus);
    sealReport('simulate_mcp_client', '端点', report, null, startedAt, now);
    return report;
  }
  const outcome = seam.outcome;
  if (outcome.status === 'not_found') {
    pushError(report, 'target', 'target_not_found', 0);
    sealReport('simulate_mcp_client', '端点', report, null, startedAt, now);
    return report;
  }
  if (outcome.status === 'invalid' || !PROBE_PATH.test(String(outcome.path || ''))) {
    pushError(report, 'target', 'internal_error', 0);
    sealReport('simulate_mcp_client', '端点', report, null, startedAt, now);
    return report;
  }
  if (outcome.name) report.target.name = String(outcome.name);
  await runProbe(report, outcome.path, ports, now, signal);
  applyVirtualOutcome(report, outcome);
  throwIfAborted(signal);
  sealReport(
    'simulate_mcp_client',
    '端点',
    report,
    report.ok ? `工具 ${report.toolsList.toolCount} 个` : null,
    startedAt,
    now,
  );
  return report;
}
