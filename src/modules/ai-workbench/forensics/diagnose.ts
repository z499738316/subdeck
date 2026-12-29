/*
 * 确定性全链路诊断核心 `diagnose_issue`（Phase 3 批次 2，R21 / AC-10）：
 * - 纯只读聚合：同一核心同时服务工具与复盘草稿根因段（引擎调用不经能力行）；
 * - 入参是提示不是指令：无论是否给 hint / 对象，5 类判定都全部执行；
 * - 输出结构冻结：window / timeline（≤50 升序）/ findings（恰 5 条，含 confirmed /
 *   suspected / excluded）/ rootCause（三态 + 候选排序）/ fixSteps（模板文本，不执行）/
 *   coverage（取证面可用性 + 保留期说明）/ truncated；
 * - confirmed 仅在窗口内有与症状吻合的直接记录时成立；证据位于窗口边缘降为 suspected；
 *   无命中时 rootCause=undetermined 且 fixSteps 为空。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { safeLabel } from '../outputs/safe-text.js';
import { logRetentionDaysOf } from '../outputs/report-data.js';
import { findEventRow, listEventUpdates } from '../../b4/status-events/store.js';
import { detectMemberDisabled, detectSubscriptionFallback } from './diagnose-evidence.js';
import { detectRuleError } from './diagnose-rule-error.js';
import {
  detectAiUpstreamFailure,
  detectMcpCheckFailed,
  monitorTimeline,
  objectAuditTimeline,
} from './diagnose-ai-mcp.js';
import { fixStepsFor, type Detection, type Finding, type TimelineItem } from './diagnose-types.js';
import {
  EDGE_MARGIN_MS,
  isEdgeTime,
  isoOf,
  isoToMs,
  resolveObjectSelector,
  safeText,
  type ForensicsFaultType,
  type ForensicsWindow,
  type ObjectSelectorInput,
} from './shared.js';

const DAY_MS = 24 * 60 * 60_000;
const TIMELINE_LIMIT = 50;
const RETENTION_NOTE =
  '访问日志默认保留 90 天（可配 7–365）；监控心跳 30 天；已恢复状态页事件 90 天；AI 采样默认关闭';

export interface DiagnoseInput extends ObjectSelectorInput {
  rangeLabel: string;
  fromMs: number;
  toMs: number;
  hint?: string;
}

export interface DiagnoseResult {
  range: string;
  window: { from: number; to: number };
  timeline: TimelineItem[];
  findings: Finding[];
  rootCause: {
    status: 'confirmed' | 'suspected' | 'undetermined';
    findingId: string;
    candidates: Array<{
      type: string;
      typeLabel: string;
      status: string;
      confidence: string;
    }>;
  };
  fixSteps: Array<{ id: string; mode: string; text: string; proposalHint: string }>;
  coverage: {
    faces: Array<{ face: string; status: string; note: string }>;
    retentionNote: string;
  };
  truncated: boolean;
}

function faceOf(
  face: string,
  window: ForensicsWindow,
  now: number,
  retentionDays: number | null,
  fixedNote = '',
): { face: string; status: string; note: string } {
  if (retentionDays === null) return { face, status: 'available', note: fixedNote };
  const cutoff = now - retentionDays * DAY_MS;
  if (cutoff >= window.toMs) {
    return { face, status: 'unavailable', note: `时段已过保留期（保留 ${retentionDays} 天）` };
  }
  if (cutoff > window.fromMs) {
    return { face, status: 'partial', note: `部分时段已过保留期（保留 ${retentionDays} 天）` };
  }
  return { face, status: 'available', note: fixedNote };
}

function coverageOf(
  db: PlatformDatabase,
  window: ForensicsWindow,
  now: number,
): DiagnoseResult['coverage'] {
  const logDays = logRetentionDaysOf(db);
  return {
    faces: [
      faceOf('access_logs', window, now, logDays),
      faceOf('subscription_checks', window, now, 90),
      faceOf('audit_logs', window, now, null),
      faceOf('status_events', window, now, 90),
      faceOf('monitor_heartbeats', window, now, 30),
      {
        face: 'mcp_checks',
        status: 'partial',
        note: '仅保留最近一次检查状态，无历史记录',
      },
      faceOf('resource_versions', window, now, null),
    ],
    retentionNote: RETENTION_NOTE,
  };
}

function rootCauseOf(findings: Finding[]): DiagnoseResult['rootCause'] {
  const active = findings
    .filter((finding) => finding.status === 'confirmed' || finding.status === 'suspected')
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'confirmed' ? -1 : 1;
      return a.id.localeCompare(b.id);
    });
  const topStatus = active[0]?.status;
  return {
    status: topStatus === 'confirmed' || topStatus === 'suspected' ? topStatus : 'undetermined',
    findingId: active[0]?.id ?? '',
    candidates: active.map((finding) => ({
      type: finding.type,
      typeLabel: finding.typeLabel,
      status: finding.status,
      confidence: finding.confidence,
    })),
  };
}

function dedupeTimeline(items: TimelineItem[]): TimelineItem[] {
  const seen = new Set<string>();
  const out: TimelineItem[] = [];
  for (const item of items) {
    const key = `${item.at}|${item.evidence}|${item.source}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * 诊断核心（确定性；同一核心供诊断工具与复盘草稿根因段复用）。
 * 窗口内无任何相关记录 → timeline 为空、5 条判定均 excluded、rootCause=undetermined、fixSteps=[]。
 */
export function runDiagnoseCore(db: PlatformDatabase, input: DiagnoseInput): DiagnoseResult {
  const window: ForensicsWindow = { fromMs: input.fromMs, toMs: input.toMs };
  const object = resolveObjectSelector(db, input);
  const detections: Detection[] = [
    detectSubscriptionFallback(db, window, object),
    detectMemberDisabled(db, window, object),
    detectRuleError(db, window, object),
    detectAiUpstreamFailure(db, window, object),
    detectMcpCheckFailed(db, window, object),
  ];
  // hint 只是提示，不改变判定逻辑（全部 5 类始终执行）。
  void input.hint;
  const findings = detections.map((item) => item.finding);
  const extraTimeline = [
    ...monitorTimeline(db, window),
    ...objectAuditTimeline(db, window, object),
  ];
  const timeline = dedupeTimeline(
    [...detections.flatMap((item) => item.timeline), ...extraTimeline].sort(
      (a, b) => a.at - b.at || a.evidence.localeCompare(b.evidence),
    ),
  ).slice(0, TIMELINE_LIMIT);
  const rootCause = rootCauseOf(findings);
  const rootFinding = findings.find((finding) => finding.id === rootCause.findingId);
  const fixSteps =
    rootFinding && rootCause.status !== 'undetermined'
      ? fixStepsFor(rootFinding.type as ForensicsFaultType)
      : [];
  return {
    range: input.rangeLabel,
    window: { from: window.fromMs, to: window.toMs },
    timeline,
    findings,
    rootCause,
    fixSteps,
    coverage: coverageOf(db, window, input.toMs),
    truncated: timeline.length >= TIMELINE_LIMIT,
  };
}

/** 供复盘草稿根因段复用：基于事件窗口的确定性判定摘要（不暴露时间线原文）。 */
export function summarizeDiagnosisForPostmortem(
  db: PlatformDatabase,
  eventId: number,
): {
  status: 'confirmed' | 'suspected' | 'undetermined';
  statusLabel: string;
  typeLabel: string;
  candidates: string[];
  findingType: ForensicsFaultType | null;
} {
  const event = findEventRow(db, eventId);
  if (!event) {
    return {
      status: 'undetermined',
      statusLabel: '待分析',
      typeLabel: '',
      candidates: [],
      findingType: null,
    };
  }
  const createdMs = isoToMs(event.createdAt);
  const updatedMs = Math.max(isoToMs(event.updatedAt), isoToMs(event.resolvedAt));
  const fromMs = Number.isFinite(createdMs) ? createdMs : Date.now();
  const toMs = Number.isFinite(updatedMs) && updatedMs > fromMs ? updatedMs + 1000 : Date.now();
  const result = runDiagnoseCore(db, {
    rangeLabel: 'event',
    fromMs,
    toMs,
  });
  const labels: Record<string, string> = {
    confirmed: '已确认',
    suspected: '疑似',
    undetermined: '待分析',
  };
  const top = result.findings.find((finding) => finding.id === result.rootCause.findingId);
  return {
    status: result.rootCause.status,
    statusLabel: labels[result.rootCause.status] ?? '未确定',
    typeLabel: top?.typeLabel ?? '',
    candidates: result.rootCause.candidates.map(
      (item) =>
        `${item.typeLabel}（${item.status === 'confirmed' ? '已确认' : '疑似'}，置信度${item.confidence}）`,
    ),
    findingType: top ? (top.type as ForensicsFaultType) : null,
  };
}

export { EDGE_MARGIN_MS, isEdgeTime, isoOf, safeLabel, safeText, listEventUpdates };
