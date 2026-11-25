/*
 * 书源体检 run 域运行状态（S4-17 自 src/book-source-checks.js 原样移出）。
 *
 * activeRuns/activeRunId 是全模块唯一单主状态：execute/start/get/cancel 与根门面的
 * stopBookSourceChecks/runAutoTick/看板经同一 Map 与访问器读写，禁止复制第二份。
 * runLimitState/singleLimitState 的 timing（manualCooldownMs/singleCooldownMs）与
 * isoFrom 由根门面注入；timing 经 deps.getTiming() 活引用读取。
 */
import { db } from '../../../db.js';

const activeRuns = new Map();
let activeRunId = '';

function getActiveRunState() {
  return activeRunId ? activeRuns.get(activeRunId) || null : null;
}

function setActiveRunId(runId) {
  activeRunId = runId;
}

function clearActiveRunId(runId) {
  if (activeRunId === runId) activeRunId = '';
}

function publicRunIdentity(row, state) {
  return {
    runId: row?.run_id || state?.runId || '',
    trigger: row?.trigger || state?.trigger || 'manual',
    scopeMode: row?.scope_mode || state?.scopeMode || 'all',
    scopeNames: parseJsonArray(row?.scope_names ?? state?.scopeNames),
    startedAt: row?.started_at || state?.startedAt || '',
    finishedAt: row?.finished_at || state?.finishedAt || '',
    finished: Boolean(row?.finished_at || state?.finished),
  };
}

function publicRunProgress(row, state) {
  const checked = Number(row?.checked ?? state?.checked ?? 0) || 0;
  const total = Number(row?.total ?? state?.total ?? 0) || 0;
  return {
    total,
    checked,
    done: checked,
    passed: Number(row?.passed ?? state?.passed ?? 0) || 0,
    suspect: Number(row?.suspect ?? state?.suspect ?? 0) || 0,
    unknown: Number(row?.unknown ?? state?.unknown ?? 0) || 0,
    notStarted: Number(row?.not_started ?? Math.max(0, total - checked)) || 0,
    remaining: Math.max(0, total - checked),
  };
}

function publicRunOutcome(row, state) {
  return {
    cancelled: Boolean(row?.cancelled ?? state?.cancelled),
    timedOut: Boolean(row?.timed_out ?? state?.timedOut),
    interrupted: Boolean(row?.interrupted),
    requestCount: Number(row?.request_count ?? state?.requestCount ?? 0) || 0,
    durationMs: Number(row?.duration_ms ?? 0) || 0,
  };
}

function publicRun(row, state = null) {
  if (!row && !state) return null;
  const progress = publicRunProgress(row, state);
  return { ...publicRunIdentity(row, state), ...progress, ...publicRunOutcome(row, state) };
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function runLimitStateWithDeps(deps, now = Date.now(), trigger = 'manual') {
  const row = db
    .prepare(
      `SELECT started_at FROM book_source_check_runs
       WHERE trigger = ? ORDER BY started_at DESC LIMIT 1`,
    )
    .get(trigger);
  if (!row) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const started = Date.parse(row.started_at);
  if (!Number.isFinite(started)) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const next = started + deps.getTiming().manualCooldownMs;
  if (now >= next) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  return {
    limited: true,
    retryAfterSeconds: Math.ceil((next - now) / 1000),
    nextAllowedAt: deps.isoFrom(next),
  };
}

function singleLimitStateWithDeps(deps, hash, now = Date.now()) {
  const row = db
    .prepare(
      `SELECT checked_at FROM book_source_checks
       WHERE source_hash = ? AND trigger = 'single'
       ORDER BY id DESC LIMIT 1`,
    )
    .get(String(hash));
  if (!row) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const checked = Date.parse(row.checked_at);
  if (!Number.isFinite(checked)) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const next = checked + deps.getTiming().singleCooldownMs;
  if (now >= next) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  return {
    limited: true,
    retryAfterSeconds: Math.ceil((next - now) / 1000),
    nextAllowedAt: deps.isoFrom(next),
  };
}

export {
  activeRuns,
  getActiveRunState,
  setActiveRunId,
  clearActiveRunId,
  publicRun,
  parseJsonArray,
  runLimitStateWithDeps,
  singleLimitStateWithDeps,
};
