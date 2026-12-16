import { AI_MODEL_TYPES, AI_TYPE_DEFAULT_UNIT, type AiBillingUnit } from '@/lib/ai-models';

export const BILLING_MODES = [
  { value: 'usage', label: '按量', hint: '按 token 与请求附加费计费' },
  { value: 'per_request', label: '按次', hint: '每次请求固定价格' },
  { value: 'per_unit', label: '按单位', hint: '按字符/秒/张等单位计费，仅非对话' },
  { value: 'expression', label: '表达式', hint: '用变量与函数自定义计费公式' },
] as const;
export type BillingMode = (typeof BILLING_MODES)[number]['value'];

export type BillingUnit =
  'tokens' | 'characters' | 'audio_seconds' | 'images' | 'video_seconds' | 'requests';

export const BILLING_UNIT_VALUES = [
  'tokens',
  'characters',
  'audio_seconds',
  'images',
  'video_seconds',
  'requests',
] as const;

export const BILLING_UNITS = [
  { value: 'tokens', label: 'Token', defaultSize: 1_000_000, step: 1, hint: '每 N tokens' },
  { value: 'characters', label: '字符', defaultSize: 10_000, step: 1, hint: '每 N 字符' },
  { value: 'audio_seconds', label: '音频秒', defaultSize: 60, step: 0.01, hint: '每 N 秒音频' },
  { value: 'images', label: '张', defaultSize: 1, step: 1, hint: '每 N 张图片' },
  { value: 'video_seconds', label: '视频秒', defaultSize: 1, step: 0.01, hint: '每 N 秒视频' },
  { value: 'requests', label: '次', defaultSize: 1, step: 1, hint: '每 N 次请求' },
] as const;

export const BILLING_UNIT_MAP = Object.fromEntries(BILLING_UNITS.map((item) => [item.value, item]));

export const PRICING_EXAMPLES = [
  { label: '基础按量', expression: 'p * 2 + c * 8' },
  { label: '缓存折扣', expression: 'p * 2 + c * 8 + cr * 0.2 + cc * 2.5' },
  { label: '节假日折扣', expression: 'holiday ? p * 1.6 + c * 6.4 : p * 2 + c * 8' },
  { label: '按次加用量', expression: 'requests * 0.01 + units * 0.02' },
] as const;

export const PRICING_VARIABLES = [
  { name: 'p', description: '计费输入 token（百万）' },
  { name: 'c', description: '输出 token（百万）' },
  { name: 'cr', description: '缓存读取 token（百万）' },
  { name: 'cc', description: '缓存写入 token（百万）' },
  { name: 'len', description: '完整输入 token 数' },
  { name: 'chars', description: '输入字符数（非对话）' },
  { name: 'audioSeconds', description: '音频时长秒数（非对话）' },
  { name: 'images', description: '图片张数（非对话）' },
  { name: 'videoSeconds', description: '视频时长秒数（非对话）' },
  { name: 'units', description: '命中行计费单位换算前用量（非对话）' },
  { name: 'requests', description: '成功请求次数（非对话）' },
  { name: 'hour / minute', description: '北京时间时刻' },
  { name: 'weekday', description: '星期（1–7）' },
  { name: 'month / day / date', description: '月、日、当天序号' },
  { name: 'holiday / workday', description: '是否法定节假日/工作日' },
] as const;

export const PRICING_FUNCTIONS = [
  { name: 'tier(name, value)', description: '按档位取值，例如 tier("peak", p * 2)' },
  { name: 'fixed(value, digits)', description: '保留小数位' },
  { name: 'max(a, b) / min(a, b)', description: '取较大/较小值' },
  { name: 'abs(x) / ceil(x) / floor(x)', description: '绝对值、向上/向下取整' },
] as const;

export const BUDGET_HARD_ACTIONS = [
  { value: 'reject', label: '拒绝请求（429）', hint: '达到硬限额后直接拒绝' },
  { value: 'warn', label: '仅告警', hint: '达到硬限额后继续放行并记录告警' },
] as const;

export const BUDGET_DEFAULT_SOFT_PERCENT = 80;

export function defaultBillingUnit(modelType: string): BillingUnit {
  const type = (AI_MODEL_TYPES as readonly string[]).includes(modelType) ? modelType : 'chat';
  return (AI_TYPE_DEFAULT_UNIT[type] ?? 'tokens') as BillingUnit;
}

export function billingUnitsFor(modelType: string): readonly BillingUnit[] {
  const unit: AiBillingUnit = defaultBillingUnit(modelType);
  if (modelType === 'chat') return ['tokens'];
  return unit === 'requests' ? ['requests'] : [unit, 'requests'];
}

export function defaultUnitSize(unit: string): number {
  return BILLING_UNIT_MAP[unit]?.defaultSize ?? 1;
}
