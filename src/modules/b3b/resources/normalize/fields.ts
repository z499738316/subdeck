/*
 * 资源归一化的公共字段（S4-5 从 src/resources.js 搬移）：kind / ruleType 解析、
 * 规则 behavior / format 枚举回落与警告、其余通用字段的取值与回落。
 * 常量与区间函数由 src/resources.js 经 deps 注入（同一绑定），本目录不反向引用 resources.js。
 */
import { RULE_TYPE_PROXY, RULE_TYPES, normalizeRuleType } from '../../../legado/rules/index.js';
import type { ResourceWriteAi } from '../write.js';
import type { NormalizeDeps } from '../normalize.js';

/** AI 配置的读取回退（resources.ai 列/ai 视图）：只读取 hasKey 等少数字段。 */
export type AiSourceLike = {
  hasKey?: unknown;
  [key: string]: unknown;
};

/** 提交侧的宽松输入：字段来自 HTTP body，读取前保留 unknown。 */
export type NormalizeInputLike = {
  name?: unknown;
  kind?: unknown;
  ruleType?: unknown;
  rule_type?: unknown;
  behavior?: unknown;
  format?: unknown;
  interval?: unknown;
  description?: unknown;
  content?: unknown;
  sourceUrl?: unknown;
  sourceAutoUpdate?: unknown;
  sourceInterval?: unknown;
  enabled?: unknown;
  slug?: unknown;
  ai?: unknown;
  [key: string]: unknown;
};

/** 既有资源视图：enabled/ai 按 DB 视图的读取形状收窄（其余仍保留 unknown）。 */
export type NormalizeExistingLike = {
  name?: unknown;
  kind?: unknown;
  ruleType?: unknown;
  behavior?: unknown;
  format?: unknown;
  interval?: unknown;
  description?: unknown;
  content?: unknown;
  sourceUrl?: unknown;
  sourceAutoUpdate?: unknown;
  sourceInterval?: unknown;
  enabled?: boolean;
  slug?: string;
  ai?: AiSourceLike | null;
  [key: string]: unknown;
};

/** 归一化过程中的可变状态（分支按顺序读写同一份字段）。 */
export type NormalizeState = {
  name: string;
  kind: string;
  ruleType: string;
  behavior: string;
  format: string;
  interval: number;
  description: string;
  content: string;
  accessToken: string;
  sourceUrl: string;
  sourceAutoUpdate: boolean;
  sourceInterval: number;
  enabled: boolean | undefined;
  contentSubmitted?: boolean;
  ai?: ResourceWriteAi | null;
};

/** 归一化错误明细（field/path 定位 + message 与可选区间）。 */
export type NormalizeErrorDetail = {
  field?: unknown;
  path?: unknown;
  message?: unknown;
  index?: number;
  length?: number;
};

/** 分支共享的错误/明细/警告数组。 */
export type NormalizeContext = {
  errors: string[];
  errorDetails: NormalizeErrorDetail[];
  warnings: string[];
};

/** kind/ruleType 归一结果。 */
export type NormalizeKindResult = {
  kind: string;
  ruleType: string;
};

export function resolveKindAndRuleType(
  input: NormalizeInputLike,
  existing: NormalizeExistingLike | null | undefined,
  warnings: string[],
): NormalizeKindResult {
  // 资源类型创建后不可变更；更新时忽略客户端传来的 kind，避免用另一种
  // 类型的校验规则绕过当前类型的校验（例如把聚合内容按 tvbox_json 校验）。
  // mihomo_rules 是 1.19 之前的旧类型名，读入时统一迁移为 rules + proxy。
  const rawKind = String(existing ? existing.kind : (input.kind ?? 'raw'));
  const kind = rawKind === 'mihomo_rules' ? 'rules' : rawKind;
  let ruleType = '';
  if (kind === 'rules') {
    // 规则子类型创建后同样不可变更，否则公开链接会随子类型改变。
    const rawRuleType = existing
      ? existing.ruleType
      : (input.ruleType ?? input.rule_type ?? RULE_TYPE_PROXY);
    ruleType = normalizeRuleType(String(rawRuleType ?? ''));
    if (
      !existing &&
      rawRuleType !== undefined &&
      rawRuleType !== null &&
      !RULE_TYPES.includes(String(rawRuleType))
    ) {
      warnings.push('未知的规则子类型，已使用代理规则');
    }
  }
  return { kind, ruleType };
}

export function resolveBehaviorFormat(
  input: NormalizeInputLike,
  existing: NormalizeExistingLike | null | undefined,
  { kind, ruleType }: NormalizeKindResult,
  warnings: string[],
  deps: NormalizeDeps,
) {
  const { BEHAVIORS, FORMATS } = deps;
  const rawBehavior = String(input.behavior ?? existing?.behavior ?? 'classical');
  let behavior = rawBehavior;
  if (!BEHAVIORS.includes(behavior)) behavior = 'classical';
  const rawFormat = String(input.format ?? existing?.format ?? 'text');
  let format = rawFormat;
  if (!FORMATS.includes(format)) format = 'text';
  // 规则行为/输出格式是枚举值；以前静默回退会让客户端拿到与预期不同的格式。
  // 只对代理规则提示（Legado 规则固定为 classical / text，属有意归一化）。
  if (kind === 'rules' && ruleType === RULE_TYPE_PROXY) {
    if (!BEHAVIORS.includes(rawBehavior)) {
      warnings.push(`未知的规则 behavior「${rawBehavior}」，已使用 classical`);
    }
    if (!FORMATS.includes(rawFormat)) {
      warnings.push(`未知的规则输出格式「${rawFormat}」，已使用 text`);
    }
  }
  return { behavior, format };
}

function resolveSourceAutoUpdate(
  input: NormalizeInputLike,
  existing: NormalizeExistingLike | null | undefined,
) {
  return input.sourceAutoUpdate === undefined
    ? existing
      ? existing.sourceAutoUpdate !== false
      : true
    : Boolean(input.sourceAutoUpdate);
}

/**
 * 按原顺序取 interval / description / content / sourceUrl / 来源同步 / enabled。
 * 资源不再有访问密钥：任何入口提交的 accessToken 都忽略，写库固定为空。
 */
export function resolveCommonFields(
  input: NormalizeInputLike,
  existing: NormalizeExistingLike | null | undefined,
  deps: NormalizeDeps,
) {
  const { normalizeInterval, normalizeSourceInterval, SOURCE_SYNC_DEFAULT_INTERVAL } = deps;
  const interval = normalizeInterval(input.interval ?? existing?.interval ?? 86400);
  const description = String(input.description ?? existing?.description ?? '').slice(0, 500);
  const content = String(input.content ?? existing?.content ?? '');
  const accessToken = '';
  const sourceUrl = String(input.sourceUrl ?? existing?.sourceUrl ?? '').trim();
  const sourceAutoUpdate = resolveSourceAutoUpdate(input, existing);
  const sourceInterval = normalizeSourceInterval(
    input.sourceInterval ?? existing?.sourceInterval ?? SOURCE_SYNC_DEFAULT_INTERVAL,
  );
  const enabled =
    input.enabled === undefined ? (existing ? existing.enabled : true) : Boolean(input.enabled);
  return {
    interval,
    description,
    content,
    accessToken,
    sourceUrl,
    sourceAutoUpdate,
    sourceInterval,
    enabled,
  };
}
