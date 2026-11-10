import type { z } from 'zod';
import {
  TTS_PROVIDERS,
  allowedCapabilities,
  billingUnitsFor,
  endpointSemantic,
  modelTypeAllowsMultiple,
  modelTypeInfo,
  parseTypeConfigText,
} from './constants';
import type { AiModelFormValues } from './schema';

export type RefineCtx = z.RefinementCtx;

export function validateCapabilities(values: AiModelFormValues, ctx: RefineCtx): void {
  const info = modelTypeInfo(values.modelType);
  const allowed = new Set(allowedCapabilities(values.modelType));
  values.capabilities.forEach((capability, index) => {
    if (allowed.has(capability)) return;
    ctx.addIssue({
      code: 'custom',
      path: ['capabilities', index],
      message: `「${info?.label ?? values.modelType}」不支持能力「${capability}」`,
    });
  });
}

export function validateEndpoints(values: AiModelFormValues, ctx: RefineCtx): void {
  const info = modelTypeInfo(values.modelType);
  const multiple = modelTypeAllowsMultiple(values.modelType);
  if (!multiple && values.endpoints.length > 1) {
    ctx.addIssue({
      code: 'custom',
      path: ['endpoints'],
      message: `「${info?.label ?? values.modelType}」只允许 1 个端点，请删除多余端点`,
    });
  }
  const seen = new Set<string>();
  values.endpoints.forEach((endpoint, index) => {
    const key = endpoint.type.toLowerCase();
    if (seen.has(key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['endpoints', index, 'type'],
        message: `端点类型「${endpoint.type}」重复`,
      });
    }
    seen.add(key);
    const semantic = endpointSemantic(endpoint);
    if (!semantic) {
      ctx.addIssue({
        code: 'custom',
        path: ['endpoints', index, 'path'],
        message: '无法从类型或路径判断协议，请使用标准端点路径',
      });
      return;
    }
    const compatible = multiple
      ? ['openai', 'openai-response', 'openai-response-compact', 'anthropic'].includes(semantic)
      : semantic === info?.endpointType;
    if (!compatible) {
      ctx.addIssue({
        code: 'custom',
        path: ['endpoints', index, 'type'],
        message: `「${info?.label ?? values.modelType}」不允许端点语义「${semantic}」`,
      });
    }
  });
}

export function validateTtsConfig(values: AiModelFormValues, ctx: RefineCtx): void {
  if (values.modelType !== 'tts') return;
  const parsed = parseTypeConfigText(values.typeConfigText);
  if (!parsed.ok) return;
  const provider = String(parsed.value.provider ?? '').trim();
  const providerInfo = TTS_PROVIDERS.find((item) => item.value === provider);
  if (!providerInfo) {
    ctx.addIssue({
      code: 'custom',
      path: ['typeConfigText'],
      message: 'TTS 必须选择上游供应商（typeConfig.provider）',
    });
    return;
  }
  if (
    typeof parsed.value.format === 'string' &&
    parsed.value.format &&
    !providerInfo.formats.includes(parsed.value.format)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['typeConfigText'],
      message: `格式「${parsed.value.format}」不受 ${providerInfo.label} 支持`,
    });
  }
}

export function validatePricing(values: AiModelFormValues, ctx: RefineCtx): void {
  const billingUnits = billingUnitsFor(values.modelType) as readonly string[];
  if (values.modelType === 'chat' && values.pricingMode === 'per_unit') {
    ctx.addIssue({
      code: 'custom',
      path: ['pricingMode'],
      message: '对话模型不支持按单位计费，请使用按量、按次或表达式',
    });
  }
  if (values.pricingMode === 'per_unit') {
    if (!billingUnits.includes(values.pricingUnit)) {
      ctx.addIssue({
        code: 'custom',
        path: ['pricingUnit'],
        message: '计费单位与模型类型不兼容',
      });
    }
    if (values.pricingUnitSize.trim() && Number(values.pricingUnitSize) < 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['pricingUnitSize'],
        message: '单位数量必须是大于 0 的整数',
      });
    }
  }
  if (
    values.pricingMode === 'expression' &&
    values.pricingConfigured &&
    !values.pricingExpression.trim()
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['pricingExpression'],
      message: '表达式计费启用后必须填写表达式',
    });
  }
}

export function validateKeyState(values: AiModelFormValues, ctx: RefineCtx): void {
  if (values.clearKey && values.auth !== 'none') {
    ctx.addIssue({
      code: 'custom',
      path: ['clearKey'],
      message: '清除 API Key 前请先选择「上游不需要鉴权」',
    });
  }
  if (values.clearKey && values.apiKey.trim()) {
    ctx.addIssue({
      code: 'custom',
      path: ['apiKey'],
      message: '不能同时保存并清除 API Key',
    });
  }
}
