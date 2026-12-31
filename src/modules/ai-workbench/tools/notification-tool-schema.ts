/*
 * 通知渠道只读工具声明常量（Phase 4 批 6；从 tools/schemas.ts 拆出守文件行数上限）：
 * 窄投影只读工具，路径与 config.ai 声明精确对应例外第 23 条三元组。
 */
export const NOTIFICATION_CHANNEL_TOOL_OPERATION = {
  method: 'GET',
  path: '/api/v1/ai-workbench/forensics/notification-channels',
  operationId: 'aiWorkbenchForensicsNotificationChannels',
} as const;

export const NOTIFICATION_CHANNEL_TOOL_DESCRIPTION =
  '列出通知渠道的编号、名称、类型、启用状态与是否可发送，用于为触发器与产出选择投递渠道；纯本地只读，不含渠道地址、主机、邮箱与凭据';

export const NOTIFICATION_CHANNEL_TOOL_INPUT_SCHEMA = {
  type: 'object',
  properties: {},
  required: [],
  additionalProperties: false,
};
