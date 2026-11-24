/*
 * family 探测编排、调度与手动全检限频（S6-6b-3 自 src/family.js 移出）。
 *
 * 模块级状态 lastManualCheckAllAt/schedulerTimer/dueRunInFlight 只在本文件声明一份；
 * 并发 5、手动 60s 冷却、定时 tickMs=30_000、timer unref 与 LOG_MODULE='family'
 * 均与 base 一致（3 处 .prepare）。
 */
import { db, getSetting, setSetting } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import {
  FAMILY_CHECK_ALL_COOLDOWN_MS,
  FAMILY_CHECK_CONCURRENCY,
  FAMILY_INTERVAL_DEFAULT,
  PROBE_ENABLED_KEY,
} from './constants.js';
import { decodedUrl, getFamilyServiceRow, recordFamilyCheck } from './crud.js';
import { probeFamilyUrl } from './probe.js';
import { nowIso } from './time.js';

let lastManualCheckAllAt = 0;
let schedulerTimer = null;
let dueRunInFlight = false;

async function checkServiceRow(row) {
  const url = decodedUrl(row);
  const result = url
    ? await probeFamilyUrl(url, { allowPrivate: Boolean(row.allow_private) })
    : { status: 'offline', httpStatus: 0, elapsedMs: 0, errorCode: 'missing_url' };
  const checkedAt = recordFamilyCheck(row.id, result);
  return {
    serviceId: Number(row.id),
    name: row.name,
    status: result.status,
    httpStatus: result.httpStatus || 0,
    elapsedMs: result.elapsedMs || 0,
    errorCode: result.errorCode || '',
    checkedAt,
  };
}

export async function checkFamilyService(id) {
  const row = getFamilyServiceRow(id);
  if (!row) throw new HttpError(404, '家庭服务不存在');
  if (!row.enabled) throw new HttpError(400, '家庭服务已停用，请先启用');
  return checkServiceRow(row);
}

export function isFamilyProbeEnabled() {
  return getSetting(PROBE_ENABLED_KEY, '1') !== '0';
}

export function setFamilyProbeEnabled(enabled) {
  setSetting(PROBE_ENABLED_KEY, enabled ? '1' : '0');
  return isFamilyProbeEnabled();
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

function summarizeChecks(results) {
  const summary = { checked: results.length, online: 0, auth: 0, error: 0, offline: 0 };
  for (const result of results) {
    if (summary[result.status] !== undefined) summary[result.status] += 1;
  }
  return summary;
}

export async function checkAllFamilyServices({ manual = false } = {}) {
  if (!isFamilyProbeEnabled()) {
    throw new HttpError(400, '全局探测开关已关闭');
  }
  if (manual) {
    const elapsed = Date.now() - lastManualCheckAllAt;
    if (lastManualCheckAllAt && elapsed < FAMILY_CHECK_ALL_COOLDOWN_MS) {
      const retryAfterSeconds = Math.ceil((FAMILY_CHECK_ALL_COOLDOWN_MS - elapsed) / 1000);
      throw new HttpError(429, '全部检查过于频繁，请稍后再试', {
        retryAfterSeconds,
      });
    }
    lastManualCheckAllAt = Date.now();
  }

  const rows = db.prepare('SELECT * FROM family_services WHERE enabled = 1 ORDER BY id ASC').all();
  if (!rows.length) return { ...summarizeChecks([]), at: nowIso() };

  const results = await mapLimit(rows, FAMILY_CHECK_CONCURRENCY, async (row) => {
    try {
      return await checkServiceRow(row);
    } catch {
      return {
        serviceId: Number(row.id),
        name: row.name,
        status: 'offline',
        httpStatus: 0,
        elapsedMs: 0,
        errorCode: 'probe_failed',
        checkedAt: nowIso(),
      };
    }
  });

  return { ...summarizeChecks(results), at: nowIso() };
}

/** 调度器只挑启用且到达各自检查间隔的服务，避免每次全量探测。 */
export async function runDueFamilyChecks(now = Date.now()) {
  if (!isFamilyProbeEnabled()) return { checked: 0, skipped: 0 };
  if (dueRunInFlight) return { checked: 0, skipped: 0, busy: true };
  dueRunInFlight = true;
  try {
    const due = db
      .prepare('SELECT * FROM family_services WHERE enabled = 1 ORDER BY id ASC')
      .all()
      .filter((row) => {
        const latest = db
          .prepare(
            'SELECT checked_at FROM family_service_checks WHERE service_id = ? ORDER BY checked_at DESC, id DESC LIMIT 1',
          )
          .get(row.id);
        const lastAt = latest?.checked_at ? Date.parse(latest.checked_at) : 0;
        const interval = (Number(row.interval_seconds) || FAMILY_INTERVAL_DEFAULT) * 1000;
        return !lastAt || now - lastAt >= interval;
      });
    if (!due.length) return { checked: 0, skipped: 0 };
    const results = await mapLimit(due, FAMILY_CHECK_CONCURRENCY, async (row) => {
      try {
        return await checkServiceRow(row);
      } catch {
        return { status: 'offline' };
      }
    });
    return { ...summarizeChecks(results), at: nowIso() };
  } finally {
    dueRunInFlight = false;
  }
}

// 定时探测失败只记去 URL 的错误摘要；logger/run 仅测试注入，生产走默认值。
const LOG_MODULE = 'family';
const familyLogger = moduleLogger(LOG_MODULE);
export function startFamilyChecks({
  tickMs = 30_000,
  logger = familyLogger,
  run = runDueFamilyChecks,
} = {}) {
  if (schedulerTimer) return schedulerTimer;
  const tick = () =>
    run().catch((err) =>
      moduleLogger(LOG_MODULE, logger).error('定时探测失败', { error: errText(err) }),
    );
  schedulerTimer = setInterval(tick, tickMs);
  if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
  return schedulerTimer;
}

export function stopFamilyChecks() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = null;
}

/* 仅测试使用：重置“全部检查”进程内限频。 */
export function resetFamilyCheckAllLimitForTest() {
  lastManualCheckAllAt = 0;
}
