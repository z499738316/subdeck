/*
 * 白名单投影模板 DSL（Phase 1 批次 2）：
 * - 每个工具声明一棵「保留字段树」（嵌套到叶子），节点同时是白名单与缺省值来源；
 * - 投影输出形状与模板逐键相等：源接口新增字段默认不进模型（T7-01）；
 * - 叶子只放标量与数组，禁止在模板里内联任何真实数据。
 */

export type Template =
  | { readonly kind: 'str'; readonly max: number; readonly redact: boolean }
  | { readonly kind: 'num' }
  | { readonly kind: 'bool' }
  | { readonly kind: 'scalar' }
  | { readonly kind: 'strArr' }
  | { readonly kind: 'numArr' }
  | { readonly kind: 'arr'; readonly item: Template }
  | { readonly kind: 'rec'; readonly item: Template }
  | { readonly kind: 'opt'; readonly fields: TemplateFields }
  | { readonly kind: 'obj'; readonly fields: TemplateFields };

export type TemplateFields = Readonly<Record<string, Template>>;

/** 字符串叶子：max 截断（0 不截），redact 为真做 URL/IPv4 归零。 */
export function str(options: { max?: number; redact?: boolean } = {}): Template {
  return { kind: 'str', max: options.max ?? 0, redact: options.redact ?? false };
}

/** 自由文本叶子（500 字 + 归零）与审计目标名（200 字 + 归零）等常用口径。 */
export const text = (): Template => str({ max: 500, redact: true });
export const shortText = (): Template => str({ max: 200, redact: true });

/** 数值 / 布尔叶子；源类型不符回退默认值（0 / false）。 */
export const num = (): Template => ({ kind: 'num' });
export const bool = (): Template => ({ kind: 'bool' });

/** 数字 / 布尔 / 短字符串皆可的动态记录叶子（体检 summary 等）。 */
export const scalar = (): Template => ({ kind: 'scalar' });

/** 字符串数组叶子（模型名、标签、成员名称）；元素逐个归零。 */
export const strArr = (): Template => ({ kind: 'strArr' });

/** 数值数组叶子（行号等位置信息；批次 6 analyze_mihomo_rules）。 */
export const numArr = (): Template => ({ kind: 'numArr' });

/** 对象数组叶子：item 为每个元素的固定形状模板。 */
export function arr(item: TemplateFields): Template {
  return { kind: 'arr', item: obj(item) };
}

/** 动态键记录叶子：键随源对象，值按同一模板投影（键不脱敏，见复扫键名检查）。 */
export function rec(item: Template): Template {
  return { kind: 'rec', item };
}

/** 可空对象叶子：源为对象时按固定形状投影，否则 null。 */
export function opt(fields: TemplateFields): Template {
  return { kind: 'opt', fields };
}

/** 固定形状对象叶子：逐键投影，缺失键给默认值。 */
export function obj(fields: TemplateFields): Template {
  return { kind: 'obj', fields };
}
