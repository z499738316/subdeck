/* 插件宿主通知适配器：复用平台通知渠道与派发器，按插件事件发送并带超时收敛。 */
import type { PlatformDatabase } from '../types/db.js';
import { createNotificationDispatcher } from '../modules/b6a/notifications.js';
import { parseConfig, isSupportedType } from '../modules/b3b/notifications/channels.js';

interface NotifyChannelRow {
  id: number;
  name: string;
  type: string;
  enabled: number;
  events: string;
  config_encrypted: string;
}

export interface PluginHostNotify {
  emit(input: {
    pluginId: string;
    version: string;
    title: string;
    message: string;
    level: string;
  }): Promise<{ matched: number; queued: number }>;
}

function loadPluginChannels(
  db: PlatformDatabase,
  b3b: { crypto: unknown },
): Array<Record<string, unknown>> {
  try {
    const rows = db
      .prepare(
        'SELECT id, name, type, enabled, events, config_encrypted FROM notification_channels WHERE enabled = 1',
      )
      .all() as unknown as NotifyChannelRow[];
    return rows
      .filter((row) => isSupportedType(row.type))
      .map((row) => {
        const config = parseConfig(b3b.crypto as never, row as never);
        return {
          id: row.id,
          name: row.name,
          type: row.type,
          enabled: true,
          events: [],
          config,
        };
      })
      .filter((channel) => Boolean(channel.config));
  } catch {
    return [];
  }
}

async function deliverPluginChannels(
  dispatcher: ReturnType<typeof createNotificationDispatcher>,
  channels: Array<Record<string, unknown>>,
  input: { pluginId: string; title: string; message: string },
): Promise<void> {
  const payload = {
    eventType: 'plugin_host_emit',
    objectName: `plugin:${input.pluginId}`,
    title: input.title,
    message: input.message,
  };
  const deliveries = channels.map((channel) =>
    Promise.resolve()
      .then(() => dispatcher.deliverOnce(channel as never, payload as never))
      .catch(() => null),
  );
  let timer: NodeJS.Timeout | null = null;
  await Promise.race([
    Promise.allSettled(deliveries),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 5000);
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
}

export function buildPluginHostNotify(
  db: PlatformDatabase,
  b3b: { crypto: unknown },
  clock: () => number,
): PluginHostNotify {
  const dispatcher = createNotificationDispatcher({ db, crypto: b3b.crypto as never, clock });
  return {
    async emit(input) {
      const channels = loadPluginChannels(db, b3b);
      if (!channels.length) return { matched: 0, queued: 0 };
      await deliverPluginChannels(dispatcher, channels, input);
      return { matched: channels.length, queued: channels.length };
    },
  };
}
