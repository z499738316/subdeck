/* 登录失败限流状态（3.0-B3a 从 auth service 抽出，体积门禁用）。 */
export const MAX_ATTEMPTS = 6;
const LOCK_MS = 60 * 1000;
const ATTEMPT_TTL_MS = 15 * 60 * 1000;
const MAX_ATTEMPT_ENTRIES = 10_000;

interface AttemptRecord {
  count: number;
  until: number;
  lastSeen: number;
  pending: number;
}

type AttemptMap = Map<string, AttemptRecord>;

export interface LoginAttempts {
  begin(ip: string): boolean;
  finish(ip: string, success: boolean): void;
  abandon(ip: string): void;
  clear(ip: string): void;
  prune(): number;
}

function pruneAttemptEntries(attempts: AttemptMap, now: number): number {
  let removed = 0;
  for (const [ip, record] of attempts) {
    if (Number(record?.pending) > 0) continue;
    const until = Number(record?.until) || 0;
    const lastSeen = Number(record?.lastSeen) || 0;
    if (until > now) continue;
    if (!lastSeen || lastSeen < now - ATTEMPT_TTL_MS) {
      attempts.delete(ip);
      removed += 1;
    }
  }
  if (attempts.size <= MAX_ATTEMPT_ENTRIES) return removed;
  const excess = attempts.size - MAX_ATTEMPT_ENTRIES;
  let extra = 0;
  for (const [ip, record] of attempts) {
    if (Number(record?.pending) > 0) continue;
    attempts.delete(ip);
    extra += 1;
    if (extra >= excess) break;
  }
  return removed + extra;
}

function beginAttempt(attempts: AttemptMap, ip: string, now: number): boolean {
  const record = attempts.get(ip) || { count: 0, until: 0, lastSeen: now, pending: 0 };
  if (record.until > now) return false;
  if (record.count + record.pending >= MAX_ATTEMPTS) return false;
  record.pending += 1;
  record.lastSeen = now;
  attempts.set(ip, record);
  return true;
}

function finishAttempt(attempts: AttemptMap, ip: string, success: boolean, now: number): void {
  const record = attempts.get(ip);
  if (!record) return;
  record.pending = Math.max(0, Number(record.pending) - 1);
  if (success) {
    record.count = 0;
    record.until = 0;
  } else {
    record.count += 1;
    record.lastSeen = now;
    if (record.count >= MAX_ATTEMPTS) {
      record.until = now + LOCK_MS;
      record.count = 0;
    }
  }
  if (record.pending === 0 && record.until <= now && record.count === 0) {
    attempts.delete(ip);
  }
  if (attempts.size > MAX_ATTEMPT_ENTRIES) pruneAttemptEntries(attempts, now);
}

function abandonAttempt(attempts: AttemptMap, ip: string, now: number): void {
  const record = attempts.get(ip);
  if (!record) return;
  record.pending = Math.max(0, Number(record.pending) - 1);
  if (record.pending === 0 && record.until <= now && record.count === 0) {
    attempts.delete(ip);
  }
}

function clearFailures(attempts: AttemptMap, ip: string): void {
  const record = attempts.get(ip);
  if (!record) return;
  if (Number(record.pending) > 0) {
    record.count = 0;
    record.until = 0;
    return;
  }
  attempts.delete(ip);
}

export function createLoginAttempts({
  now = () => Date.now(),
}: { now?: () => number } = {}): LoginAttempts {
  const attempts: AttemptMap = new Map();
  return {
    begin: (ip) => beginAttempt(attempts, ip, now()),
    finish: (ip, success) => finishAttempt(attempts, ip, success, now()),
    abandon: (ip) => abandonAttempt(attempts, ip, now()),
    clear: (ip) => clearFailures(attempts, ip),
    prune: () => pruneAttemptEntries(attempts, now()),
  };
}
