import { randomToken } from '../../../infra/crypto.js';

export const activeNames = new Set();
export const runs = new Map();
let autoTimer = null;
let autoInitialTimer = null;
let autoRunning = false;
let lastAutoAttemptAt = 0;

export function getAutoTimer() {
  return autoTimer;
}

export function setAutoTimer(value) {
  autoTimer = value;
}

export function getAutoInitialTimer() {
  return autoInitialTimer;
}

export function setAutoInitialTimer(value) {
  autoInitialTimer = value;
}

export function getAutoRunning() {
  return autoRunning;
}

export function setAutoRunning(value) {
  autoRunning = value;
}

export function getLastAutoAttemptAt() {
  return lastAutoAttemptAt;
}

export function setLastAutoAttemptAt(value) {
  lastAutoAttemptAt = value;
}

export function publicRunState(state) {
  if (!state) return null;
  return {
    runId: state.runId,
    trigger: state.trigger,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    finished: state.finished,
    total: state.total,
    done: state.done,
    ok: state.ok,
    failed: state.failed,
    incomplete: state.incomplete,
    skippedRecent: state.skippedRecent,
    items: state.items.map((item) => ({ ...item })),
  };
}

export function latestActiveRun() {
  let latest = null;
  for (const state of runs.values()) {
    if (!latest || Date.parse(state.startedAt) > Date.parse(latest.startedAt)) latest = state;
  }
  return latest;
}

export function pruneRuns(deps, now = Date.now()) {
  for (const [runId, state] of runs) {
    if (
      state.finished &&
      now - Date.parse(state.finishedAt || state.startedAt) > deps.RUN_STATE_TTL_MS
    ) {
      runs.delete(runId);
    }
  }
}

export function createRunState(deps, trigger, total, extra = {}) {
  const startedAt = deps.nowIso();
  return {
    runId: `${Date.now().toString(36)}-${randomToken(4)}`,
    trigger,
    startedAt,
    finishedAt: '',
    finished: false,
    total,
    done: 0,
    ok: 0,
    failed: 0,
    incomplete: 0,
    skippedRecent: extra.skippedRecent || 0,
    items: extra.items || [],
  };
}
