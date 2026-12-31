/*
 * 通知渠道只读窄投影工具（Phase 4 批 6，R-72…R-77）：
 * - HTTP 路由与工具分发器共用 `runNotificationChannelsRead`（同一校验 / 投影 / 敏感复扫）；
 * - 端口由组合根注入（通知模块内部解密并窄投影；工作台不引用解密函数、密文列与公开投影）；
 * - 输出模板键集合恰 6 键（id / name / channelType / typeLabel / enabled / sendable），
 *   不含 maskedTarget / meta / events / hasSecret / configAvailable / lastTestAt / 任何地址与凭据。
 */
import { projectWhitelist, scanSensitive } from '../tools/projection.js';
import { validateArgs } from '../tools/validate.js';
import { TOOL_INPUT_SCHEMAS, type ToolName } from '../tools/schemas.js';
import { ToolDispatchError } from '../tools/types.js';

export const NOTIFICATION_CHANNELS_TOOL_NAME = 'list_notification_channels' as const;

export interface NotificationChannelSummary {
  id: number;
  name: string;
  channelType: string;
  typeLabel: string;
  enabled: boolean;
  sendable: boolean;
}

/** 组合根注入端口：只返回已清洗的六键条目（按 id 升序）。 */
export type NotificationChannelsPort = () => NotificationChannelSummary[];

const TEMPLATE = {
  items: {
    kind: 'arr' as const,
    item: {
      kind: 'obj' as const,
      fields: {
        id: { kind: 'num' as const },
        name: { kind: 'str' as const, max: 60, redact: false },
        channelType: { kind: 'str' as const, max: 20, redact: false },
        typeLabel: { kind: 'str' as const, max: 20, redact: false },
        enabled: { kind: 'bool' as const },
        sendable: { kind: 'bool' as const },
      },
    },
  },
};

export function computeNotificationChannelsRaw(
  port: NotificationChannelsPort | undefined,
): Record<string, unknown> {
  if (!port) throw new ToolDispatchError('not_dispatchable', '通知渠道清单不可用');
  let items: unknown;
  try {
    items = port();
  } catch {
    throw new ToolDispatchError('execution_failed', '通知渠道清单读取失败');
  }
  return { items: Array.isArray(items) ? items : [] };
}

/** 投影 + 复扫（零副作用；HTTP 与工具同口径）。 */
export function finishNotificationChannelsResult(raw: unknown): Record<string, unknown> {
  const projected = projectWhitelist(TEMPLATE, raw);
  if (scanSensitive(projected).length > 0) {
    throw new ToolDispatchError('closed', '结果未通过安全复扫');
  }
  return projected;
}

export function runNotificationChannelsRead(
  rawArgs: Record<string, unknown>,
  port: NotificationChannelsPort | undefined,
): Record<string, unknown> {
  validateArgs(TOOL_INPUT_SCHEMAS[NOTIFICATION_CHANNELS_TOOL_NAME as ToolName], rawArgs);
  return finishNotificationChannelsResult(computeNotificationChannelsRaw(port));
}
