/*
 * 事件产生点缝（T-E-02）：领域模块经 publishTriggerEvent 投递事件，不 import
 * 调度任务层（避免 b6a ↔ ai-workbench 循环）；馈线未启动时 no-op。
 * 产生点同步、零抛出（T-S-03）；对象键由产生点给稳定标识（无对象用批次键）。
 */
import type { TriggerEventItem } from './event-feed.js';

type EventSink = (item: Omit<TriggerEventItem, 'occurredAt'>) => void;
type BeatClearer = (eventKey: string, objectKey: string) => void;

let sink: EventSink | null = null;
let beatClearer: BeatClearer | null = null;

/** 调度任务启动时注入馈线入口；停止时置 null。 */
export function setTriggerEventSink(next: EventSink | null): void {
  sink = next;
}

/**
 * 节拍清除缝注入（批次 3，AC-09-1 / T-E-02）：调度任务启动时注入 feed.clearBeat；
 * 恢复路径（翻转型事件的既有恢复信号）调用 clearTriggerBeat——恢复后短期内再次故障
 * 不被窗口节拍误吞（漏报防护）。未启动时 no-op。
 */
export function setTriggerBeatClearer(next: BeatClearer | null): void {
  beatClearer = next;
}

/** 恢复路径入口：清该键 + 对象的节拍窗口（同步、零抛出；馈线未启动时 no-op）。 */
export function clearTriggerBeat(eventKey: string, objectKey: string): void {
  try {
    beatClearer?.(eventKey, objectKey);
  } catch {
    // 产生点零依赖、零抛出（T-S-03）。
  }
}

/** 产生点入口：永不抛出、永不 await；馈线侧再做限速 / 节拍 / 队列上限。 */
export function publishTriggerEvent(item: Omit<TriggerEventItem, 'occurredAt'>): void {
  try {
    sink?.(item);
  } catch {
    // 产生点零依赖、零抛出（T-S-03）。
  }
}
