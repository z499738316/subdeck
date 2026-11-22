import { HttpError } from '../../../errors.js';

async function runBatchWorker(deps, runOne, { queue, state, trigger, deadlineAt }) {
  while (queue.length) {
    if (Date.now() >= deadlineAt) break;
    const entry = queue.shift();
    const item = state?.items.find((candidate) => candidate.name === entry.name);
    if (item) item.status = 'running';
    const remaining = deadlineAt - Date.now();
    if (remaining < 200) {
      if (item) item.status = 'incomplete';
      if (state) {
        state.incomplete += 1;
        state.done += 1;
      }
      continue;
    }
    try {
      const result = await runOne(entry.name, {
        trigger,
        timeoutMs: Math.min(deps.PROBE_TIMEOUT_MS, remaining),
        skipNotify: false,
      });
      if (item) {
        item.status = result.ok ? 'ok' : 'failed';
        item.errorKind = result.check?.errorKind || '';
        item.errorCode = result.check?.errorCode || '';
      }
      if (state) {
        state.done += 1;
        if (result.ok) state.ok += 1;
        else state.failed += 1;
      }
    } catch (err) {
      const skipped = err instanceof HttpError && (err.status === 409 || err.status === 404);
      if (item) {
        item.status = skipped ? 'skipped' : 'failed';
        item.reason = skipped ? err.message : '体检异常';
      }
      if (state) {
        state.done += 1;
        if (skipped) state.incomplete += 1;
        else state.failed += 1;
      }
    }
  }
}

export async function runBatchWithDeps(
  deps,
  runOne,
  nameList,
  { trigger, deadlineAt, state = null },
) {
  const queue = [...nameList];
  await Promise.all(
    Array.from({ length: Math.min(deps.CONCURRENCY, Math.max(1, nameList.length)) }, () =>
      runBatchWorker(deps, runOne, { queue, state, trigger, deadlineAt }),
    ),
  );
  while (queue.length) {
    const entry = queue.shift();
    const item = state?.items.find((candidate) => candidate.name === entry.name);
    if (item) item.status = 'incomplete';
    if (state) {
      state.incomplete += 1;
      state.done += 1;
    }
  }
  if (state) {
    state.finished = true;
    state.finishedAt = deps.nowIso();
  }
}
