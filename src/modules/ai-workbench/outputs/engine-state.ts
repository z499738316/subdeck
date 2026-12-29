/*
 * 产出执行引擎进程内状态与限额（Phase 3 批次 2，R4 / R5 / R8）：
 * - 评估游标（报表）：进程内单调不减（与触发器同语义；重启从恢复时刻起算、不补跑）；
 * - 独立预算：全局最小生成间隔（30 秒）、并发生成名额（2）、单产出 / 全局日上限
 *   （分别沿用单触发器日上限设置默认 10 / 全局 200）；与触发器完全分开计数，互不挤占；
 * - 日上限计数为进程内按服务器本地日界计数（重启重置，零费用外发频次防护；03 登记）；
 * - warnOnce 按（产出编号，原因）1 小时去重；不读写触发器的 lastGlobalFire / 运行名额。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { localDayKey } from './windows.js';

/** 产出全局最小生成间隔（毫秒；独立预算，不占用触发器 30 秒全局最小间隔）。 */
export const OUTPUT_ENGINE_MIN_INTERVAL_MS = 30_000;
/** 并发生成上限（独立名额池；超限丢弃、不排队、不补跑）。 */
export const OUTPUT_ENGINE_CONCURRENCY = 2;
/** 全局产出日上限（独立于触发器 200）。 */
export const OUTPUT_ENGINE_GLOBAL_DAILY_LIMIT = 200;
export const SCHEDULER_ENABLED_SETTING_KEY = 'ai_trigger_scheduler_enabled';

const cursors = new Map<number, number>();
const inFlight = new Set<number>();
let globalLastGenerateAt = 0;
let dailyState: { day: string; global: number; per: Map<number, number> } = {
  day: '',
  global: 0,
  per: new Map(),
};
const warnOnceKeys = new Map<string, number>();
/** 行级预检失败每进程启动至多记录一次（01 §4.1：每次启动至多一次）；reset 清空模拟重启。 */
const precheckSeen = new Set<string>();

export function isOutputSchedulerEnabled(db: PlatformDatabase): boolean {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(SCHEDULER_ENABLED_SETTING_KEY) as { value: unknown } | undefined;
  if (!row) return false;
  return row.value === '1' || row.value === 'true';
}

export function outputCursorOf(id: number): number {
  return cursors.get(id) ?? 0;
}

export function setOutputCursor(id: number, at: number): void {
  cursors.set(id, at);
}

export function outputInFlightHas(id: number): boolean {
  return inFlight.has(id);
}

export function outputInFlightAdd(id: number): void {
  inFlight.add(id);
}

export function outputInFlightDelete(id: number): void {
  inFlight.delete(id);
}

export function outputInFlightSize(): number {
  return inFlight.size;
}

export function outputGlobalLastGenerateAt(): number {
  return globalLastGenerateAt;
}

export function setOutputGlobalLastGenerateAt(at: number): void {
  globalLastGenerateAt = at;
}

function syncDay(now: number): void {
  const day = localDayKey(now);
  if (dailyState.day !== day) {
    dailyState = { day, global: 0, per: new Map() };
  }
}

export function outputDailyCountOf(id: number, now: number): number {
  syncDay(now);
  return dailyState.per.get(id) ?? 0;
}

export function outputGlobalDailyCount(now: number): number {
  syncDay(now);
  return dailyState.global;
}

export function bumpOutputDailyCount(id: number, now: number): void {
  syncDay(now);
  dailyState.global += 1;
  dailyState.per.set(id, (dailyState.per.get(id) ?? 0) + 1);
}

/** 告警一次：按 key 1 小时去重（有界 200 项）。 */
export function outputWarnOnce(key: string, now: number): boolean {
  const last = warnOnceKeys.get(key);
  if (last !== undefined && now - last < 3600_000) return false;
  warnOnceKeys.set(key, now);
  if (warnOnceKeys.size > 200) {
    const oldest = warnOnceKeys.keys().next().value;
    if (oldest !== undefined) warnOnceKeys.delete(oldest);
  }
  return true;
}

/** 行级预检首次遇到返回 true（本次启动首次）；之后同键返回 false。 */
export function outputPrecheckFirstSeen(key: string): boolean {
  if (precheckSeen.has(key)) return false;
  precheckSeen.add(key);
  if (precheckSeen.size > 1000) {
    const oldest = precheckSeen.values().next().value;
    if (oldest !== undefined) precheckSeen.delete(oldest);
  }
  return true;
}

/** 测试隔离：清空游标 / 在途 / 最小间隔 / 日计数 / 告警去重 / 行级预检已记录 / 投递队列计数。 */
export function resetOutputEngineState(): void {
  cursors.clear();
  inFlight.clear();
  globalLastGenerateAt = 0;
  dailyState = { day: '', global: 0, per: new Map() };
  warnOnceKeys.clear();
  precheckSeen.clear();
}
