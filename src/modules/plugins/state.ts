/*
 * 插件内存运行状态：连续失败滑动窗口（10 分钟 / 3 次）与失败日志 60 秒限频。
 * 按 (插件 id, revision) 隔离；成功/启用/更新/停用/卸载清理；重启清零。
 * 时钟由服务注入（默认 Date.now），测试用 fake clock 推进。
 */
import {
  PLUGIN_FAILURE_LOG_WINDOW_MS,
  PLUGIN_FAILURE_WINDOW_MS,
  PLUGIN_GLOBAL_CONCURRENCY,
  PLUGIN_PER_PLUGIN_CONCURRENCY,
} from './types.js';

const MAX_FAILURE_KEYS = 512;
const MAX_LOG_KEYS = 2048;

interface PluginStateData {
  clock: () => number;
  failures: Map<string, number[]>;
  logAt: Map<string, number>;
  activeGlobal: number;
  activeByPlugin: Map<string, number>;
}

function failureKey(id: string, revision: number): string {
  return `${id}\u0000${revision}`;
}

function pluginPrefix(id: string): string {
  return `${id}\u0000`;
}

function trimOldest(map: Map<string, unknown>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (typeof oldest !== 'string') break;
    map.delete(oldest);
  }
}

function clearFailuresOf(state: PluginStateData, id: string, revision?: number): void {
  if (revision !== undefined) {
    state.failures.delete(failureKey(id, revision));
    return;
  }
  const prefix = pluginPrefix(id);
  for (const key of state.failures.keys()) {
    if (key.startsWith(prefix)) state.failures.delete(key);
  }
}

function clearPluginOf(state: PluginStateData, id: string): void {
  clearFailuresOf(state, id);
  const prefix = pluginPrefix(id);
  for (const key of state.logAt.keys()) {
    if (key.startsWith(prefix)) state.logAt.delete(key);
  }
  if ((state.activeByPlugin.get(id) || 0) <= 0) state.activeByPlugin.delete(id);
}

function recordFailureOf(
  state: PluginStateData,
  id: string,
  revision: number,
  now: number,
): number {
  const key = failureKey(id, revision);
  const cutoff = now - PLUGIN_FAILURE_WINDOW_MS;
  const kept = (state.failures.get(key) || []).filter((at) => at >= cutoff);
  kept.push(now);
  if (kept.length > 100) kept.splice(0, kept.length - 100);
  state.failures.set(key, kept);
  trimOldest(state.failures, MAX_FAILURE_KEYS);
  return kept.length;
}

function shouldLogFailureOf(state: PluginStateData, id: string, category: string): boolean {
  const now = state.clock();
  const key = `${pluginPrefix(id)}${category}`;
  const last = state.logAt.get(key);
  if (last !== undefined && now - last < PLUGIN_FAILURE_LOG_WINDOW_MS) return false;
  state.logAt.set(key, now);
  trimOldest(state.logAt, MAX_LOG_KEYS);
  return true;
}

function tryAcquireOf(state: PluginStateData, id: string): boolean {
  const active = state.activeByPlugin.get(id) || 0;
  if (state.activeGlobal >= PLUGIN_GLOBAL_CONCURRENCY) return false;
  if (active >= PLUGIN_PER_PLUGIN_CONCURRENCY) return false;
  state.activeGlobal += 1;
  state.activeByPlugin.set(id, active + 1);
  return true;
}

function releaseOf(state: PluginStateData, id: string): void {
  state.activeGlobal = Math.max(0, state.activeGlobal - 1);
  const active = (state.activeByPlugin.get(id) || 0) - 1;
  if (active <= 0) state.activeByPlugin.delete(id);
  else state.activeByPlugin.set(id, active);
}

export interface PluginRuntimeState {
  recordFailure(id: string, revision: number, now: number): number;
  clearFailures(id: string, revision?: number): void;
  clearPlugin(id: string): void;
  shouldLogFailure(id: string, category: string): boolean;
  tryAcquire(id: string): boolean;
  release(id: string): void;
  activeCount(): number;
  activeFor(id: string): number;
}

export function createPluginRuntimeState({
  clock = Date.now,
}: { clock?: () => number } = {}): PluginRuntimeState {
  const state: PluginStateData = {
    clock,
    failures: new Map(),
    logAt: new Map(),
    activeGlobal: 0,
    activeByPlugin: new Map(),
  };
  return {
    recordFailure: (id, revision, now) => recordFailureOf(state, id, revision, now),
    clearFailures: (id, revision) => clearFailuresOf(state, id, revision),
    clearPlugin: (id) => clearPluginOf(state, id),
    shouldLogFailure: (id, category) => shouldLogFailureOf(state, id, category),
    tryAcquire: (id) => tryAcquireOf(state, id),
    release: (id) => releaseOf(state, id),
    activeCount: () => state.activeGlobal,
    activeFor: (id) => state.activeByPlugin.get(id) || 0,
  };
}
