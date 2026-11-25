/* S4-22 C2：可变 run 状态唯一事实源（activeRuns/activeRunId，自 src/tvbox-checks.js 随迁）。 */

export const activeRuns = new Map();
export const activeRunState = { id: '' };

export function getActiveRunState() {
  return activeRunState.id ? activeRuns.get(activeRunState.id) || null : null;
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

function publicRunTvbox(row, state) {
  return {
    sampleChannels: Boolean(row?.sample_channels ?? state?.sampleChannels),
    liveLists: Number(row?.live_lists ?? state?.liveLists ?? 0) || 0,
    channels: Number(row?.channels ?? state?.channels ?? 0) || 0,
    badLines: Number(row?.bad_lines ?? state?.badLines ?? 0) || 0,
  };
}

export function publicRun(row, state = null) {
  if (!row && !state) return null;
  const progress = publicRunProgress(row, state);
  return {
    ...publicRunIdentity(row, state),
    ...progress,
    ...publicRunOutcome(row, state),
    ...publicRunTvbox(row, state),
  };
}
