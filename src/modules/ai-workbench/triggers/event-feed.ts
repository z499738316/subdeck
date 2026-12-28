/*
 * 事件接入缝（Phase 2 批 2，T-E-02 / R8 / R10）：各模块产生点调用 publish——
 * 只做限速与入有界队列，永不 await、永不抛出；评估在触发器调度上下文进行（T-S-03）。
 * - 有界队列（丢弃并计数）；去重与限速映射带上限淘汰；
 * - 节拍不变量由触发器层自己的节拍表保证，不依赖渠道订阅（零渠道订阅同样成立）；
 * - 节拍表按「事件键 + 对象键」记录窗口起点，上限淘汰最旧。
 */
import { eventDefOf } from './events.js';

export interface TriggerEventItem {
  eventKey: string;
  /** 事件对象键（目录外键 / 无对象的批次级事件用固定批次键）。 */
  objectKey: string;
  /** 对象显示名（渲染 objectName 占位符）。 */
  objectName: string;
  /** 白名单字段值（由产生点按目录类型构造）。 */
  fields: Record<string, unknown>;
  occurredAt: number;
}

export interface EventFeedOptions {
  clock: () => number;
  /** 评估回调（调度器注入；同步调用、逐条 try/catch 隔离）。 */
  onEvent: (item: TriggerEventItem) => void;
  warn?: (message: string, fields?: Record<string, unknown>) => void;
  queueLimit?: number;
  ratePerMinute?: number;
  mapLimit?: number;
}

const DEFAULT_QUEUE_LIMIT = 200;
const DEFAULT_RATE = 120;
const DEFAULT_MAP_LIMIT = 500;

export class TriggerEventFeed {
  private readonly queue: TriggerEventItem[] = [];
  private readonly rateStamps: number[] = [];
  private readonly beat = new Map<string, number>();
  private readonly dropCounts = new Map<string, number>();
  private readonly queueLimit: number;
  private readonly ratePerMinute: number;
  private readonly mapLimit: number;

  constructor(private readonly options: EventFeedOptions) {
    this.queueLimit = options.queueLimit ?? DEFAULT_QUEUE_LIMIT;
    this.ratePerMinute = options.ratePerMinute ?? DEFAULT_RATE;
    this.mapLimit = options.mapLimit ?? DEFAULT_MAP_LIMIT;
  }

  /** 产生点入口：同步、不抛出、即发即评（入队即评估）。 */
  publish(item: Omit<TriggerEventItem, 'occurredAt'>): void {
    try {
      if (!eventDefOf(item.eventKey)) return; // 目录外键直接忽略（目录校验另有告警路径）
      const now = this.options.clock();
      // 速率上限（每分钟）：超出丢弃并计数。
      this.rateStamps.push(now);
      while (this.rateStamps.length > 0 && now - this.rateStamps[0] > 60_000)
        this.rateStamps.shift();
      if (this.rateStamps.length > this.ratePerMinute) {
        this.countDrop('rate', item.eventKey);
        return;
      }
      // 节拍不变量：同键 + 同对象在一个节拍窗口内至多一次（不依赖渠道订阅）。
      const def = eventDefOf(item.eventKey);
      const beatKey = `${item.eventKey}\u0000${item.objectKey}`;
      const beatStart = this.beat.get(beatKey);
      if (
        def &&
        def.kind === 'window' &&
        beatStart !== undefined &&
        now - beatStart < def.windowMs
      ) {
        this.countDrop('beat', item.eventKey);
        return;
      }
      if (def && def.kind === 'window') this.beat.set(beatKey, now);
      this.trimMaps();
      // 队列上限：满则丢弃最旧并计数。
      if (this.queue.length >= this.queueLimit) {
        this.queue.shift();
        this.countDrop('queue', item.eventKey);
      }
      this.queue.push({ ...item, occurredAt: now });
      this.drainOne();
    } catch (error) {
      // 产生点零依赖、零抛出（T-S-03）。
      this.options.warn?.('触发器事件入队失败（已忽略，不影响产生点）', {
        message: error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120),
      });
    }
  }

  /** 恢复信号：清该键 + 对象的节拍（去重恢复语义，T-E-02）。 */
  clearBeat(eventKey: string, objectKey: string): void {
    this.beat.delete(`${eventKey}\u0000${objectKey}`);
  }

  /** 停止：清空队列与节拍映射（停机链，T-S-03）。 */
  clearAll(): void {
    this.queue.length = 0;
    this.beat.clear();
  }

  /** 队列深度（测试与自检用）。 */
  size(): number {
    return this.queue.length;
  }

  dropTotal(): number {
    let total = 0;
    for (const value of this.dropCounts.values()) total += value;
    return total;
  }

  private drainOne(): void {
    const item = this.queue.shift();
    if (!item) return;
    try {
      this.options.onEvent(item);
    } catch (error) {
      // 逐条隔离（T-S-03）：评估异常不中断后续、不上抛。
      this.options.warn?.('触发器事件评估异常（已隔离）', {
        eventKey: item.eventKey,
        message: error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120),
      });
    }
  }

  private countDrop(reason: string, eventKey: string): void {
    const key = `${reason}:${eventKey}`;
    this.dropCounts.set(key, (this.dropCounts.get(key) ?? 0) + 1);
  }

  private trimMaps(): void {
    while (this.beat.size > this.mapLimit) {
      const oldest = this.beat.keys().next().value;
      if (oldest === undefined) break;
      this.beat.delete(oldest);
    }
  }
}
