import { z } from 'zod';

/*
 * 通知策略表单（4.10.0）：去重窗口 + 聚合到期提前提醒天数 + 资源变更冷却。
 * 以字符串原值校验（Number('') === 0 会把空值当合法 0）；服务端同口径。
 */
export const notifyPolicySchema = z.object({
  dedupe: z
    .string()
    .trim()
    .min(1, '请输入去重窗口')
    .refine(
      (value) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 60,
      '去重窗口必须是 1–60 的整数分钟',
    ),
  aggregateDays: z
    .string()
    .trim()
    .min(1, '请输入聚合到期提醒天数')
    .refine(
      (value) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 60,
      '聚合到期提醒需为 1–60 的整数天',
    ),
  resourceCooldown: z
    .string()
    .trim()
    .min(1, '请输入资源变更冷却')
    .refine(
      (value) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 168,
      '资源变更冷却需为 1–168 小时的整数',
    ),
});

export type NotifyPolicyValues = z.infer<typeof notifyPolicySchema>;

export const FIXED_NOTIFICATION_RULES = [
  '测试通知只尝试 1 次（最长 10 秒）；正式通知遇超时或 5xx 重试 2 次（1s/4s），4xx 与配置错误不重试；单次最多 5 次重定向。',
  '去重窗口作用于通用事件，保存后立即生效；按事件与渠道分别计算，窗口内不重复发送，投递失败后仍可再次发送。',
  '专用限制不随此值变化：来源同步失败每资源 24 小时、订阅阈值每订阅 24 小时、AI 聚合批量报错每聚合/模型 30 分钟、节点骤降按冷却小时；服务、主机、证书、到期与资源变更按各自规则。',
  '未配置通知渠道时，阈值只在看板显示标记，不报错。',
  'AI 聚合批量报错：同一聚合与模型 10 分钟内失败 ≥5 次才提醒，30 分钟内最多一条。',
  '聚合到期提醒只对启用且带到期时间的聚合与 MCP 聚合生效；需渠道订阅「聚合即将到期」。',
  '聚合名与模型名会出现在该通知的标题和正文中，请勿在名称里填写密钥或敏感信息。',
  '资源内容变更只在自动同步成功且内容变化时发送；首次同步、手动同步、内容相同不发送；不含正文、链接或条目名。',
] as const;
