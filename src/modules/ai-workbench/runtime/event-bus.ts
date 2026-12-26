/*
 * 运行事件总线与事件流登记表（Phase 1 批次 2；批次 4 增心跳会话复核）：
 * - 实时推送与断线回放共用同一份已落库的脱敏 payload：帧由 (seq,type,at,payload) 同一函数格式化，
 *   回放只读不重拼（T6-06 / T9-03）；
 * - 连接额度独立于运行名额：每运行 ≤ SSE_MAX_PER_RUN、每实例 ≤ SSE_MAX_PER_INSTANCE，建流前同步占用；
 * - 注销五路：客户端断开（route 调 close）、服务端回放完结束、写异常、运行终态、关闭链（T8-04-2）；
 *   批次 4 增第六路：心跳复核绑定会话已失效（T19-01/T19-02）——与五路共用同一幂等注销函数；
 * - 建流与回放之间无 await：登记 → 读库回放 → 转实时，单线程内不存在窗口（不丢不重）。
 * 不含任何正文拼装；sink 抛错即注销该连接，不向运行传播。
 * 会话身份只持令牌哈希（不持原始令牌），不进日志与统计（T19-02）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { SSE_MAX_PER_INSTANCE, SSE_MAX_PER_RUN } from './constants.js';
import { listRunEvents, type RunEventRow } from './store.js';

/** SSE 事件对象（契约 §4）：恰 {seq,type,at,data} 四字段；data 为已脱敏 payload 的解析值。 */
export interface EventFrame {
  seq: number;
  type: string;
  at: number;
  data: unknown;
}

function parsePayload(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 库行 → 帧（实时与回放唯一格式化路径）。 */
export function formatEventFrame(row: RunEventRow): EventFrame {
  return { seq: row.seq, type: row.type, at: row.createdAt, data: parsePayload(row.payload) };
}

/** 单行 JSON（JSON.stringify 天然转义换行），供 `data:` 行使用。 */
export function serializeFrame(frame: EventFrame): string {
  return JSON.stringify(frame);
}

interface Subscriber {
  afterSeq: number;
  sink: (frame: EventFrame) => void;
  onClose: () => void;
  closed: boolean;
  /** 绑定的会话身份：令牌哈希（不持原始令牌）；未绑定/空哈希按失败关闭处理（T19-01）。 */
  sessionTokenHash?: string;
}

/** 会话复核注入（组合根绑定 auth 层只读查询）：isSessionActive 同步返回哈希是否仍有效。 */
export interface EventBusSessionCheck {
  isSessionActive?: (tokenHash: string) => boolean;
  /** 复核实现抛错（存储故障）的告警缝：失败关闭并告警，不记哈希与内容（T19-02）。 */
  onSessionCheckError?: (err: unknown) => void;
}

export type StreamOpenError = 'run_stream_limit' | 'instance_stream_limit';

export interface StreamHandle {
  /** 幂等注销：归还连接额度并通知路由层结束响应。 */
  close(): void;
  /**
   * 心跳复核（T19-01/T19-02，由路由每跳调用）：绑定了会话且复核失效、或未绑定会话身份/
   * 未注入复核时走第六路注销（清心跳 → 结束响应回调 → 归还额度）并返回 false；
   * 仅绑定有效且复核通过时返回 true。返回 false 后调用方不得再写响应。
   */
  recheckSession(): boolean;
}

export interface RuntimeEventBus {
  /** 运行内连接数与实例总连接数。 */
  counts(): { instance: number; runs: number };
  /** 事件落库后调用：向该运行 seq>afterSeq 的连接投递。 */
  publish(runId: number, frame: EventFrame): void;
  /**
   * 建流：登记 → 回放 seq>afterSeq → 转实时。运行不存在返回 undefined。
   * sessionTokenHash（T19-01）：绑定会话身份参与心跳复核；不传/空哈希按失败关闭关流（B-1）。
   */
  openStream(
    runId: number,
    afterSeq: number,
    sink: (frame: EventFrame) => void,
    onClose: () => void,
    sessionTokenHash?: string,
  ):
    | { ok: true; handle: StreamHandle; replay: EventFrame[] }
    | { ok: false; code: StreamOpenError }
    | undefined;
  /** 运行终态后关闭该运行全部连接并清空登记。 */
  finish(runId: number): void;
  /** 关闭链：关闭全部连接，返回关闭数。 */
  closeAll(): number;
}

interface Registry {
  runs: Map<number, Map<Subscriber, Subscriber>>;
  instance: number;
}

function unregister(reg: Registry, runId: number, sub: Subscriber, notify: boolean): void {
  if (sub.closed) return;
  sub.closed = true;
  const set = reg.runs.get(runId);
  if (set) {
    set.delete(sub);
    if (set.size === 0) reg.runs.delete(runId);
  }
  reg.instance = Math.max(0, reg.instance - 1);
  if (!notify) return;
  try {
    sub.onClose();
  } catch {
    /* 路由层结束响应失败不影响登记表 */
  }
}

function publish(reg: Registry, runId: number, frame: EventFrame): void {
  const set = reg.runs.get(runId);
  if (!set) return;
  for (const sub of [...set.values()]) {
    if (sub.closed || frame.seq <= sub.afterSeq) continue;
    try {
      sub.sink(frame);
    } catch {
      unregister(reg, runId, sub, true);
    }
  }
}

type OpenResult = ReturnType<RuntimeEventBus['openStream']>;

/**
 * 心跳复核（第六路，T19-01/T19-02）：与五路注销共用同一幂等 unregister。
 * - 未绑定会话身份（无哈希/空哈希）或未注入复核：同失效失败关闭（关流 + 归还额度）；
 * - 复核实现抛错按存储故障处理：失败关闭 + 告警（不记内容）；
 * - 失效即注销（归还额度 + onClose：路由清心跳并结束响应），返回 false；
 * - 同步执行：复核与注销之间无 await，无二次写响应窗口。
 */
function recheckSession(
  reg: Registry,
  runId: number,
  sub: Subscriber,
  sessionCheck: EventBusSessionCheck | undefined,
): boolean {
  if (sub.closed) return false;
  // 批次 4 返工 B-1：未绑定会话身份一律失败关闭（关流并归还额度），不再「未绑定即恒
  // 通过」——生产装配经 buildApp 必然绑定（组合根解析有效 Cookie 名并注入）；未绑定
  // 只可能是装配缺陷或单测直连总线，两者都不应让流绕过吊销复核（T19-01 红线 5）。
  const tokenHash = sub.sessionTokenHash;
  const isActive = sessionCheck?.isSessionActive;
  if (
    typeof tokenHash !== 'string' ||
    tokenHash === '' ||
    typeof isActive !== 'function' ||
    sessionCheck === undefined
  ) {
    // 缺哈希或缺复核缝：与复核不通过同路失败关闭（B-1）。
    unregister(reg, runId, sub, true);
    return false;
  }
  let active: boolean;
  try {
    active = Boolean(isActive(tokenHash));
  } catch (err) {
    try {
      sessionCheck.onSessionCheckError?.(err);
    } catch {
      /* 告警异常不影响失败关闭 */
    }
    active = false;
  }
  if (!active) {
    unregister(reg, runId, sub, true);
    return false;
  }
  return true;
}

/** 建流：运行存在性 → 两条额度校验 → 登记（只计数不投递）→ 同步回放 → 转实时。 */
function openStream(
  db: PlatformDatabase,
  reg: Registry,
  sessionCheck: EventBusSessionCheck | undefined,
  runId: number,
  afterSeq: number,
  sink: (frame: EventFrame) => void,
  onClose: () => void,
  sessionTokenHash?: string,
): OpenResult {
  if (!db.prepare('SELECT 1 FROM ai_workbench_runs WHERE id = ?').get(runId)) return undefined;
  const existing = reg.runs.get(runId);
  if (existing && existing.size >= SSE_MAX_PER_RUN) return { ok: false, code: 'run_stream_limit' };
  if (reg.instance >= SSE_MAX_PER_INSTANCE) return { ok: false, code: 'instance_stream_limit' };
  const sub: Subscriber = { afterSeq, sink, onClose, closed: false, sessionTokenHash };
  // 先登记为「只计数不投递」，同步读完回放后再转实时：期间无 await，不存在丢事件窗口。
  sub.sink = () => {};
  let set = reg.runs.get(runId);
  if (!set) {
    set = new Map();
    reg.runs.set(runId, set);
  }
  set.set(sub, sub);
  reg.instance += 1;
  const handle = {
    close: () => unregister(reg, runId, sub, true),
    recheckSession: () => recheckSession(reg, runId, sub, sessionCheck),
  };
  const replay = listRunEvents(db, runId, afterSeq).map(formatEventFrame);
  for (const frame of replay) {
    try {
      sink(frame);
    } catch {
      unregister(reg, runId, sub, true);
      return { ok: true, handle, replay };
    }
  }
  sub.sink = sink;
  return { ok: true, handle, replay };
}

export function createEventBus(
  db: PlatformDatabase,
  sessionCheck?: EventBusSessionCheck,
): RuntimeEventBus {
  const reg: Registry = { runs: new Map(), instance: 0 };
  return {
    publish: (runId, frame) => publish(reg, runId, frame),
    counts: () => ({ instance: reg.instance, runs: reg.runs.size }),
    openStream: (runId, afterSeq, sink, onClose, sessionTokenHash) =>
      openStream(db, reg, sessionCheck, runId, afterSeq, sink, onClose, sessionTokenHash),
    finish(runId: number) {
      const set = reg.runs.get(runId);
      if (!set) return;
      for (const sub of [...set.values()]) unregister(reg, runId, sub, true);
      reg.runs.delete(runId);
    },
    closeAll() {
      let closed = 0;
      for (const runId of [...reg.runs.keys()]) {
        const set = reg.runs.get(runId);
        if (!set) continue;
        for (const sub of [...set.values()]) {
          if (sub.closed) continue;
          unregister(reg, runId, sub, true);
          closed += 1;
        }
      }
      return closed;
    },
  };
}
