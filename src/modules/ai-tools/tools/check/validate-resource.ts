import { HttpError } from '../../../../infra/errors.js';
import { normalizeRuleType, parseLegadoRuleDocument } from '../../../legado/rules/index.js';
import { normalizeOpmlContent } from '../../../../shared/opml.js';
import { parseRuleSource } from '../../../rule-formats/service.js';
import { getDomainPack } from '../../domain-packs.js';
import { toolError } from '../fetch.js';

/** 校验入参视图：模型参数按既有字段读取（同 base）。 */
type ValidateArgsView = {
  kind?: unknown;
  content?: unknown;
  rule_type?: unknown;
  behavior?: unknown;
};

/** 规则解析结果视图：parseRuleSource / parseLegadoRuleDocument 的运行期返回。 */
type ParsedSourceView = {
  rules: unknown[];
  skipped?: Array<{ line: unknown; reason: unknown }>;
  skippedTotal?: number;
};

type ParsedLegadoView = {
  items?: unknown[];
  warnings?: string[];
  errors?: string[];
};

function validateProxyRules(content: string, ruleType: string, args: ValidateArgsView) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const behaviors: readonly string[] = ['classical', 'domain', 'ipcidr'];
  // 非字符串不可能命中白名单（includes 只比较同值），typeof 守卫与 base 判定等价。
  const behavior =
    typeof args.behavior === 'string' && behaviors.includes(args.behavior)
      ? args.behavior
      : 'classical';
  const parsed = parseRuleSource(content, { behavior }) as ParsedSourceView;
  const skipped = parsed.skipped || [];
  warnings.push(...skipped.map((item) => `第 ${item.line} 行已跳过：${item.reason}`));
  const skippedTotal = parsed.skippedTotal ?? skipped.length;
  if (skippedTotal > skipped.length) {
    warnings.push(`另有 ${skippedTotal - skipped.length} 条跳过项未列出（共 ${skippedTotal} 条）`);
  }
  if (!parsed.rules.length) errors.push('没有解析到任何可用规则');
  return {
    ok: errors.length === 0,
    kind: 'rules',
    rule_type: ruleType,
    count: parsed.rules.length,
    errors,
    warnings,
    truncated: false,
  };
}

function validateLegadoRules(content: string, ruleType: string) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const parsed = parseLegadoRuleDocument(content, ruleType) as ParsedLegadoView;
  warnings.push(...(parsed.warnings || []));
  errors.push(...(parsed.errors || []));
  if (!parsed.items?.length) errors.push('没有解析到任何规则');
  return {
    ok: errors.length === 0,
    kind: 'rules',
    rule_type: ruleType,
    count: parsed.items?.length || 0,
    errors,
    warnings,
  };
}

function validateRules(content: string, args: ValidateArgsView) {
  const ruleType = normalizeRuleType(String(args.rule_type ?? ''));
  if (!args.rule_type) {
    return toolError('invalid_arguments', '校验规则时必须提供 rule_type');
  }
  if (ruleType === 'proxy') return validateProxyRules(content, ruleType, args);
  return validateLegadoRules(content, ruleType);
}

function validateAiModel(content: string) {
  const errors: string[] = [];
  const warnings: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    // 异常对象边界：只按既有 message 分支读取（运行期原值透传，同 base）。
    const failureView = err as { message?: string };
    return {
      ok: false,
      kind: 'ai_model',
      errors: [`JSON 解析失败：${failureView.message}`],
      warnings,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, kind: 'ai_model', errors: ['AI 模型配置必须是 JSON 对象'], warnings };
  }
  // 边界：上面已判定为非数组对象；按既有动态字段读取（同 base）。
  const parsedView = parsed as Record<string, unknown>;
  if (!String(parsedView.baseUrl || '').trim()) errors.push('缺少 baseUrl');
  if (!String(parsedView.model || '').trim()) errors.push('缺少 model');
  return { ok: errors.length === 0, kind: 'ai_model', errors, warnings };
}

export async function toolValidateResource(args: unknown) {
  const view = args as ValidateArgsView;
  const kind = String(view.kind ?? '').trim();
  const content = String(view.content ?? '');
  const pack = getDomainPack(kind);
  const genericKinds = ['rules', 'opml', 'raw', 'ai_model'];
  if (!pack && !genericKinds.includes(kind)) {
    return toolError('unsupported_kind', `不支持的资源类型：${kind || '空'}`);
  }
  if (!content.trim() && kind !== 'raw') {
    return toolError('invalid_arguments', 'content 不能为空');
  }
  const errors: string[] = [];
  const warnings: string[] = [];
  try {
    if (pack) {
      const result = await pack.validate({ content, args });
      return result && typeof result === 'object' ? result : { ok: true, kind, errors, warnings };
    }
    if (kind === 'rules') return validateRules(content, view);
    if (kind === 'opml') {
      const parsed = normalizeOpmlContent(content);
      errors.push(...parsed.errors);
      warnings.push(...parsed.warnings);
      return { ok: errors.length === 0, kind, errors, warnings };
    }
    if (kind === 'ai_model') return validateAiModel(content);
    return { ok: true, kind: 'raw', errors, warnings, bytes: Buffer.byteLength(content, 'utf8') };
  } catch (err) {
    if (err instanceof HttpError) {
      return { ok: false, kind, errors: [err.message], warnings };
    }
    // 异常对象边界：只按既有 message 分支读取（运行期原值透传，同 base）。
    const failureView = err as { message?: string } | null | undefined;
    return { ok: false, kind, errors: [failureView?.message || '校验失败'], warnings };
  }
}
