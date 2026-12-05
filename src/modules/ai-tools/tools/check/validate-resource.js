import { HttpError } from '../../../../infra/errors.js';
import { normalizeRuleType, parseLegadoRuleDocument } from '../../../legado/rules/index.js';
import { normalizeOpmlContent } from '../../../../shared/opml.js';
import { parseRuleSource } from '../../../rule-formats/service.js';
import { getDomainPack } from '../../domain-packs.js';
import { toolError } from '../fetch.js';

function validateProxyRules(content, ruleType, args) {
  const errors = [];
  const warnings = [];
  const behavior = ['classical', 'domain', 'ipcidr'].includes(args.behavior)
    ? args.behavior
    : 'classical';
  const parsed = parseRuleSource(content, { behavior });
  warnings.push(
    ...(parsed.skipped || []).map((item) => `第 ${item.line} 行已跳过：${item.reason}`),
  );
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

function validateLegadoRules(content, ruleType) {
  const errors = [];
  const warnings = [];
  const parsed = parseLegadoRuleDocument(content, ruleType);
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

function validateRules(content, args) {
  const ruleType = normalizeRuleType(String(args.rule_type ?? ''));
  if (!args.rule_type) {
    return toolError('invalid_arguments', '校验规则时必须提供 rule_type');
  }
  if (ruleType === 'proxy') return validateProxyRules(content, ruleType, args);
  return validateLegadoRules(content, ruleType);
}

function validateAiModel(content) {
  const errors = [];
  const warnings = [];
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    return { ok: false, kind: 'ai_model', errors: [`JSON 解析失败：${err.message}`], warnings };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, kind: 'ai_model', errors: ['AI 模型配置必须是 JSON 对象'], warnings };
  }
  if (!String(parsed.baseUrl || '').trim()) errors.push('缺少 baseUrl');
  if (!String(parsed.model || '').trim()) errors.push('缺少 model');
  return { ok: errors.length === 0, kind: 'ai_model', errors, warnings };
}

export async function toolValidateResource(args) {
  const kind = String(args.kind ?? '').trim();
  const content = String(args.content ?? '');
  const pack = getDomainPack(kind);
  const genericKinds = ['rules', 'opml', 'raw', 'ai_model'];
  if (!pack && !genericKinds.includes(kind)) {
    return toolError('unsupported_kind', `不支持的资源类型：${kind || '空'}`);
  }
  if (!content.trim() && kind !== 'raw') {
    return toolError('invalid_arguments', 'content 不能为空');
  }
  const errors = [];
  const warnings = [];
  try {
    if (pack) {
      const result = await pack.validate({ content, args });
      return result && typeof result === 'object' ? result : { ok: true, kind, errors, warnings };
    }
    if (kind === 'rules') return validateRules(content, args);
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
    return { ok: false, kind, errors: [err?.message || '校验失败'], warnings };
  }
}
