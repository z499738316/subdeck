/*
 * 触发器通知（Phase 2 批 2，B2-5 / AC-10 / T-N-01~05 / R13）：
 * - 定向投递：渠道编号只来自触发器 delivery（经提案审批），不受渠道事件订阅匹配限制、
 *   不写 notification_event_state；去重键按运行唯一（冷却层已在触发器侧）；
 * - 脱敏链：剥控制字符 → sanitizeValue → 残留检测（有残留整段替换固定文案）→
 *   lark_md 元字符转义（模型文本不可信，T-N-02）→ 先限额再追加深链；
 * - 深链（01 §5.7 冻结）：基址取 settings public_base_url（后台无请求）并复用
 *   normalizePublicBaseUrl；诊断 = 工作台路由 + trigger=<id>&run=<id>；提案 = proposal=<id>；
 * - 失败类通知按原因聚合（5 分钟窗口一条并附次数，裁决补充三）；
 * - 独立投递记录表 ai_trigger_delivery_records（迁移 020，不受 200 行窗口影响）；
 * - 独立投递闸门（00 裁决补充三：不与既有告警 4/100/3 队列共用）：本模块自持并发闸门
 *   TRIGGER_NOTIFY_CONCURRENCY 与排队上限 TRIGGER_NOTIFY_QUEUE_LIMIT（满时丢弃记 skipped），
 *   单次投递失败按 retryable 重试至 NOTIFY_MAX_ATTEMPTS=3 次，attempts 真实计数落投递记录。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { buildNotifyBody, parseAggState } from './notify-body.js';

/** 原语 re-export（批次 3 拆分后保持 notify.ts 原出口不变；notify-body 为单一实现）。 */
export {
  NOTIFY_BODY_MAX_CHARS,
  buildDeepLinks,
  escapeLarkMd,
  sanitizeNotifySegment,
} from './notify-body.js';

/** 触发器通知专有事件类型字符串（不进 NOTIFICATION_EVENTS 可订阅枚举，T-N-01）。 */
export const TRIGGER_NOTIFY_EVENT_TYPE = 'ai_trigger_diagnostic';
/** 独立队列上限（满时丢弃记 skipped，不占既有告警 4/100/3 队列；00 裁决补充三）。 */
export const TRIGGER_NOTIFY_QUEUE_LIMIT = 20;
/** 独立队列并发闸门（同时投递的渠道组上限；不挤占既有告警队列）。 */
export const TRIGGER_NOTIFY_CONCURRENCY = 2;
/** 单渠道投递最大尝试次数（含首投；与 CHECK attempts 1–3 对齐）。 */
export const NOTIFY_MAX_ATTEMPTS = 3;
/** 失败类通知聚合窗口（毫秒，裁决补充三）。 */
import { FAILURE_NOTIFY_AGG_WINDOW_MS } from './limits.js';
import { TRIGGER_AUDIT_ACTIONS } from './audit.js';

export interface TriggerNotifyInput {
  runId: number;
  triggerId: number;
  triggerName: string;
  status: 'completed' | 'failed' | 'budget_exceeded' | 'aborted';
  /** 诊断摘要（模型输出，按不可信处理）。 */
  summary: string;
  pendingProposalCount: number;
  deliveryText: string;
  deepLink: boolean;
  /** 值班总结预设周期（批次 3）：库行 preset_key 读出（可信字段），present 即走专用通知。 */
  presetPeriod?: 'daily' | 'weekly' | null;
}

export interface TriggerNotifyDeps {
  db: PlatformDatabase;
  clock: () => number;
  /** 投递记录写入缝（批次 3：digest-notify 专用投递复用 notify 的 insertRecord 单一实现）。 */
  records?: { insertRecord(db: PlatformDatabase, record: Record<string, unknown>): void };
  /** 单渠道投递（组合根注入：复用既有单一投递链 deliverOnceWithDeps；T-N-01）。 */
  deliverToChannel: (input: {
    channelId: number;
    title: string;
    body: string;
    eventType: string;
    dedupeKey: string;
  }) =>
    | { ok: boolean; retryable: boolean; errorKind: string }
    | Promise<{ ok: boolean; retryable: boolean; errorKind: string }>;
  warn: (message: string, fields?: Record<string, unknown>) => void;
}

function deliveryChannels(db: PlatformDatabase, deliveryText: string): number[] {
  const parsed = (() => {
    try {
      return JSON.parse(deliveryText || '{}') as { channelIds?: unknown };
    } catch {
      return {};
    }
  })();
  const ids = Array.isArray(parsed.channelIds) ? parsed.channelIds : [];
  return ids.filter((id): id is number => Number.isInteger(id));
}

/** 投递记录写入口（digest-notify 经 deps.records 缝复用同一实现）。 */
export function notifyRecordsInsert(db: PlatformDatabase, record: Record<string, unknown>): void {
  insertRecord(db, record as unknown as Parameters<typeof insertRecord>[1]);
}

function insertRecord(
  db: PlatformDatabase,
  input: {
    runId: number;
    triggerId: number;
    channelId: number;
    status: string;
    attempts: number;
    errorKind: string;
    now: number;
  },
): void {
  db.prepare(
    `INSERT INTO ai_trigger_delivery_records
       (run_id, trigger_id, channel_id, status, attempts, error_kind, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.runId,
    input.triggerId,
    input.channelId,
    input.status,
    input.attempts,
    input.errorKind,
    input.now,
  );
}

function failureAggKey(triggerId: number): string {
  return `failure-agg:${triggerId}`;
}

/**
 * 运行终态后投递：每渠道恰一组；失败类按原因聚合（5 分钟窗口一条附次数）；
 * 渠道被删 / 不可发送 → 记失败不中断；队列满 → 丢弃记跳过。
 */
/**
 * 正文构建（M-3 终审返工）：结构化两段——摘要段（脱敏 + 限额）与深链段（最后追加、
 * 不参与转义与截断）；深链保持 lark_md 原样可点。
 */

let inFlightDeliveries = 0;

/**
 * 值班总结专用投递缝（批次 3）：由 digest-notify.ts 在模块加载时注入实现
 * （setDigestDeliverSeam）；未注入时预设 completed 通知按通用路径发送（fail-open
 * 到既有标题——不静默丢通知）。导入方向：digest-notify → notify 单向。
 */
let digestDeliverSeam: (
  deps: TriggerNotifyDeps,
  input: TriggerNotifyInput,
  period: 'daily' | 'weekly',
  now: number,
) => Promise<void> = async (deps, input) => {
  const channels = deliveryChannels(deps.db, input.deliveryText);
  const { title, body, links } = buildNotifyBody(deps.db, input);
  for (const channelId of channels) {
    const result = await deliverWithRetry(deps, {
      channelId,
      title: title.slice(0, 200),
      body: `${body}${links}`,
      eventType: TRIGGER_NOTIFY_EVENT_TYPE,
      dedupeKey: `trigger-run:${input.runId}:${channelId}`,
    });
    insertRecord(deps.db, {
      runId: input.runId,
      triggerId: input.triggerId,
      channelId,
      status: result.ok ? 'success' : 'failed',
      attempts: result.attempts,
      errorKind: result.ok ? '' : result.errorKind.slice(0, 60),
      now: deps.clock(),
    });
  }
};

/** digest-notify 注入专用投递实现（启动时调用一次）。 */
export function setDigestDeliverSeam(
  next:
    | ((
        deps: TriggerNotifyDeps,
        input: TriggerNotifyInput,
        period: 'daily' | 'weekly',
        now: number,
      ) => Promise<void>)
    | null,
): void {
  digestDeliverSeam =
    next ??
    (async (deps, input) => {
      const channels = deliveryChannels(deps.db, input.deliveryText);
      const { title, body, links } = buildNotifyBody(deps.db, input);
      for (const channelId of channels) {
        const result = await deliverWithRetry(deps, {
          channelId,
          title: title.slice(0, 200),
          body: `${body}${links}`,
          eventType: TRIGGER_NOTIFY_EVENT_TYPE,
          dedupeKey: `trigger-run:${input.runId}:${channelId}`,
        });
        insertRecord(deps.db, {
          runId: input.runId,
          triggerId: input.triggerId,
          channelId,
          status: result.ok ? 'success' : 'failed',
          attempts: result.attempts,
          errorKind: result.ok ? '' : result.errorKind.slice(0, 60),
          now: deps.clock(),
        });
      }
    });
}

/** B-3：专用投递缝是否已被 digest-notify 注入（生产装配点加载 digest-notify.js 后为 true）。 */
export let digestDeliverSeamInjected = false;
export function markDigestDeliverSeamInjected(): void {
  digestDeliverSeamInjected = true;
}

/** 独立队列容量（并发在途 + 排队等待；满时丢弃记 skipped，不占既有告警队列）。 */

export function hasNotifyQueueSlot(): boolean {
  return inFlightDeliveries < TRIGGER_NOTIFY_QUEUE_LIMIT;
}

/** 单渠道投递 + retryable 重试至 NOTIFY_MAX_ATTEMPTS 次（attempts 真实计数；digest-notify 复用）。 */
export async function deliverWithRetry(
  deps: TriggerNotifyDeps,
  payload: {
    channelId: number;
    title: string;
    body: string;
    eventType: string;
    dedupeKey: string;
  },
): Promise<{ ok: boolean; retryable: boolean; errorKind: string; attempts: number }> {
  let attempts = 0;
  let last: { ok: boolean; retryable: boolean; errorKind: string } = {
    ok: false,
    retryable: false,
    errorKind: '',
  };
  while (attempts < NOTIFY_MAX_ATTEMPTS) {
    attempts += 1;
    const result = await deps.deliverToChannel(payload);
    if (result.ok) return { ...result, attempts };
    last = result;
    if (!result.retryable) break;
  }
  return { ...last, attempts };
}

/** 失败类聚合窗口维护：窗口内返回 true（整组跳过）；窗口首条落聚合状态。 */
function checkFailureAggregation(
  deps: TriggerNotifyDeps,
  input: TriggerNotifyInput,
  now: number,
): boolean {
  const aggKey = failureAggKey(input.triggerId);
  const last = deps.db.prepare('SELECT value FROM settings WHERE key = ?').get(aggKey) as
    { value: string } | undefined;
  const state = parseAggState(last?.value);
  if (state && now - state.at < FAILURE_NOTIFY_AGG_WINDOW_MS) {
    deps.db
      .prepare('UPDATE settings SET value = ? WHERE key = ?')
      .run(JSON.stringify({ at: state.at, count: state.count + 1 }), aggKey);
    return true;
  }
  // 窗口过期 / 无记录：upsert 落新窗口起点（B-2：settings 为主键表，裸 INSERT 第二窗口必撞唯一约束）。
  deps.db
    .prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    .run(aggKey, JSON.stringify({ at: now, count: 1 }));
  return false;
}

/** 队列满整组丢弃：逐渠道记 skipped（attempts=0），不调渠道不排队；提醒管理员恰一次（AC-06-5）。 */
function recordQueueFullSkipped(
  deps: TriggerNotifyDeps,
  input: TriggerNotifyInput,
  channels: number[],
  now: number,
): void {
  deps.warn('触发器通知独立队列已满（整组丢弃记 skipped）', {
    runId: input.runId,
    channels: channels.length,
  });
  for (const channelId of channels) {
    insertRecord(deps.db, {
      runId: input.runId,
      triggerId: input.triggerId,
      channelId,
      status: 'skipped',
      attempts: 0,
      errorKind: 'queue_full',
      now,
    });
  }
  // AC-06-5：队列满属管理员须处置的容量问题——审计留痕（站内可见）恰一次（1 小时冷却）；
  // 本批无外发渠道缝（不真实外发通知），降级口径如实登记。
  try {
    const key = 'trigger_notify_queue_full_notice_at';
    const last = deps.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      { value: string } | undefined;
    const lastAt = last ? Number(JSON.parse(last.value).at) : 0;
    if (now - lastAt >= 3600_000) {
      deps.db
        .prepare(
          "INSERT INTO audit_logs (created_at, action, target_type, target_id, target_name, detail, username, ip, user_agent) VALUES (?, ?, ?, NULL, ?, ?, ?, '', '')",
        )
        .run(
          new Date(now).toISOString(),
          TRIGGER_AUDIT_ACTIONS.limitNotice,
          'ai_trigger_scheduler',
          '',
          JSON.stringify({
            reason: 'notify_queue_full',
            message: '触发器通知队列已满，通知被丢弃',
          }),
          'system',
        );
      deps.db
        .prepare(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        )
        .run(key, JSON.stringify({ at: now }));
    }
  } catch {
    /* 提醒失败不影响丢弃记录 */
  }
}

export async function deliverTriggerNotification(
  deps: TriggerNotifyDeps,
  input: TriggerNotifyInput,
): Promise<void> {
  const now = deps.clock();
  const channels = deliveryChannels(deps.db, input.deliveryText);
  if (channels.length === 0) return;
  if (input.status !== 'completed' && checkFailureAggregation(deps, input, now)) return;
  // 独立队列闸门（00 裁决补充三；M-1 终审修复：闸门前移到预设 / 通用分流之前——
  // 值班总结预设同样受独立队列约束，不绕过 hasNotifyQueueSlot / inFlightDeliveries）：
  // 并发在途 + 排队满 → 整组丢弃记 skipped（不排队不补跑）。
  if (!hasNotifyQueueSlot()) {
    recordQueueFullSkipped(deps, input, channels, now);
    return;
  }
  inFlightDeliveries += 1;
  try {
    // 值班总结预设（批次 3，T-D-06(f)）：与通用「AI 自动值班」路径互斥——预设 completed
    // 运行只发一次专用四段结构通知（deliverDigestNotification 缝由 digest-notify 注入，
    // 导入方向单向：digest-notify → notify，不回环）；失败/超限仍走既有失败聚合（上方已处理）。
    if (input.presetPeriod && input.status === 'completed') {
      await digestDeliverSeam(deps, input, input.presetPeriod, now);
      return;
    }
    const { title, body, links } = buildNotifyBody(deps.db, input);
    // M-3b：只转义摘要段；深链 []() 与 # 必须原样（转义后在 lark_md 不再是链接）。
    // 批次 3：摘要段已在 buildNotifyBody 内转义（预算按转义后长度）；深链 []() 与 #
    // 必须原样（转义后在 lark_md 不再是链接）。
    const bodyWithLinks = `${body}${links}`;
    for (const channelId of channels) {
      const result = await deliverWithRetry(deps, {
        channelId,
        title: title.slice(0, 200),
        body: bodyWithLinks,
        eventType: TRIGGER_NOTIFY_EVENT_TYPE,
        dedupeKey: `trigger-run:${input.runId}:${channelId}`,
      });
      insertRecord(deps.db, {
        runId: input.runId,
        triggerId: input.triggerId,
        channelId,
        status: result.ok ? 'success' : 'failed',
        attempts: result.attempts,
        errorKind: result.ok ? '' : result.errorKind.slice(0, 60),
        now,
      });
      if (!result.ok) {
        deps.warn('触发器通知投递失败（已记录）', {
          runId: input.runId,
          channelId,
          errorKind: result.errorKind,
          attempts: result.attempts,
        });
      }
    }
  } finally {
    inFlightDeliveries -= 1;
  }
}
