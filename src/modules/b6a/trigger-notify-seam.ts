/*
 * 触发器通知定向投递缝（AC-10，自 notifications.ts 迁出守 600 行上限）：
 * 按渠道 id 单次投递，错误归类为固定短语；渠道不存在记失败不中断。
 */
import { deliverOnceWithDeps } from '../notifications/delivery/deliver.js';
import { isRetryableFailure } from '../notifications/delivery/errors.js';
import type { DeliveryChannel } from './notifications.js';
import type { PlatformDatabase } from '../../types/db.js';

export interface TriggerSeamChannelInput {
  channelId: number;
  title: string;
  body: string;
  eventType: string;
  dedupeKey: string;
}

export type TriggerSeamResult = { ok: boolean; retryable: boolean; errorKind: string };

/** 通知器上下文最小视图（与 notifications.ts 的 ctx 同一对象）。 */
export interface TriggerSeamCtx {
  db: PlatformDatabase;
  crypto?: { decryptSecret?: (payload: string) => string | null } | null;
  log: { warn: (message: string, fields?: Record<string, unknown>) => void };
  now: () => number;
}

type DeliveryDeps = Parameters<typeof deliverOnceWithDeps>[0];

/** 渠道清单（与 notifications.listChannels 同口径：enabled + webhook/email + 解密配置）。 */
function listTriggerSeamChannels(ctx: TriggerSeamCtx): DeliveryChannel[] {
  try {
    // m8（终审返工）：显式列清单（不 SELECT *）、只取定向投递所需字段。
    const rows = ctx.db
      .prepare(
        "SELECT id, name, type, enabled, events, config_encrypted FROM notification_channels WHERE enabled = 1 AND type IN ('webhook', 'email') ORDER BY id ASC",
      )
      .all() as Array<{
      id: number;
      name: string;
      type: string;
      enabled: number;
      events: string;
      config_encrypted: string;
    }>;
    return rows.map((row) => ({
      id: Number(row.id),
      name: row.name,
      type: row.type,
      enabled: Boolean(row.enabled),
      events: (() => {
        try {
          const parsed = JSON.parse(String(row.events || '[]'));
          return Array.isArray(parsed) ? parsed.map(String) : [];
        } catch {
          return [];
        }
      })(),
      config: (() => {
        if (!row.config_encrypted) return null;
        const plain = ctx.crypto?.decryptSecret?.(row.config_encrypted);
        if (!plain) return null;
        try {
          const parsed = JSON.parse(plain);
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
        } catch {
          return null;
        }
      })(),
    }));
  } catch {
    return [];
  }
}

/**
 * 按渠道 id 单次投递（M-2 终审返工：按 deliverOnceWithDeps 真实结果形状
 * `{ok, kind, status, message}` 解读 + isRetryableFailure 映射可重试；异常不外抛）。
 */
export async function deliverTriggerOnceWithDeps(
  deliveryDeps: DeliveryDeps,
  ctx: TriggerSeamCtx,
  input: TriggerSeamChannelInput,
): Promise<TriggerSeamResult> {
  const channel = listTriggerSeamChannels(ctx).find((item) => item.id === input.channelId);
  if (!channel) return { ok: false, retryable: false, errorKind: 'channel_missing' };
  try {
    const result = await deliverOnceWithDeps(deliveryDeps, {
      channel,
      payload: { eventType: input.eventType, title: input.title, message: input.body },
    });
    if (result.ok) return { ok: true, retryable: false, errorKind: '' };
    return {
      ok: false,
      retryable: isRetryableFailure(result, channel.type),
      errorKind: String(result.kind || 'delivery_failed').slice(0, 60),
    };
  } catch (err: unknown) {
    return {
      ok: false,
      retryable: false,
      errorKind: err instanceof Error ? err.name.slice(0, 60) : 'delivery_failed',
    };
  }
}
