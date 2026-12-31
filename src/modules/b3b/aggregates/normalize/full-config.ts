/*
 * 订阅聚合（substore）「完整配置模板」归一化：
 * - 未提交 fullConfig 时沿用既有配置（旧聚合保持既有；不补造空对象）；
 * - 提交 fullConfig 时严格校验六客户端白名单与模板 URL（422 + fieldErrors，不静默修正）；
 * - templates 缺失或 null 清空模板；fullConfig 显式 null/非对象/数组 → 422。
 */
import {
  FULL_CONFIG_CLIENTS,
  isFullConfigClient,
  parseFullConfigTemplateUrl,
} from '../full-config.js';
import type {
  AggregateNormalizeInputLike,
  ExistingAggregateLike,
  NormalizeContext,
} from './common.js';

function pushFieldError(ctx: NormalizeContext, field: string, message: string): void {
  ctx.errors.push(message);
  ctx.fieldErrors.push({ field, message });
}

// eslint-disable-next-line no-control-regex -- 错误路径剥离控制字符防日志注入
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

function safeKey(value: unknown): string {
  return String(value ?? '')
    .replace(CONTROL_CHARS, ' ')
    .slice(0, 40);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function existingFullConfig(existing: ExistingAggregateLike | null): unknown {
  const config = existing?.config;
  if (!isPlainObject(config) || !Object.hasOwn(config, 'fullConfig')) return undefined;
  return config.fullConfig;
}

function hasSubmittedFullConfig(input: AggregateNormalizeInputLike): boolean {
  const config = input?.config;
  return isPlainObject(config) && Object.hasOwn(config, 'fullConfig');
}

function keepExistingFullConfig(
  ctx: NormalizeContext,
  existing: ExistingAggregateLike | null,
): void {
  const full = existingFullConfig(existing);
  if (isPlainObject(full)) ctx.config = { ...ctx.config, fullConfig: full };
}

function normalizeTemplates(
  rawTemplates: Record<string, unknown>,
  ctx: NormalizeContext,
): Record<string, string> | null {
  const templates: Record<string, string> = {};
  let valid = true;
  for (const key of Object.keys(rawTemplates)) {
    if (!isFullConfigClient(key)) {
      valid = false;
      pushFieldError(ctx, `config.fullConfig.templates.${safeKey(key)}`, '不支持的客户端类型');
      continue;
    }
    const value = rawTemplates[key];
    const parsed = parseFullConfigTemplateUrl(value);
    if (!parsed.ok) {
      valid = false;
      pushFieldError(ctx, `config.fullConfig.templates.${key}`, parsed.message);
      continue;
    }
    templates[key] = String(value).trim();
  }
  if (!valid) return null;
  // 按固定客户端顺序重建，避免未知/继承键进入持久化配置。
  const ordered: Record<string, string> = {};
  for (const client of FULL_CONFIG_CLIENTS) {
    if (Object.hasOwn(templates, client)) ordered[client] = templates[client];
  }
  return ordered;
}

function validateFullConfigObject(full: unknown, ctx: NormalizeContext): void {
  if (!isPlainObject(full)) {
    pushFieldError(ctx, 'config.fullConfig', '完整配置必须是对象');
    return;
  }
  let valid = true;
  for (const key of Object.keys(full)) {
    if (key === 'templates') continue;
    valid = false;
    pushFieldError(ctx, `config.fullConfig.${safeKey(key)}`, '不支持的配置字段');
  }
  const rawTemplates = full.templates;
  if (rawTemplates === undefined || rawTemplates === null) {
    if (valid) ctx.config = { ...ctx.config, fullConfig: { templates: {} } };
    return;
  }
  if (!isPlainObject(rawTemplates)) {
    pushFieldError(ctx, 'config.fullConfig.templates', '模板配置必须是对象');
    return;
  }
  const templates = normalizeTemplates(rawTemplates, ctx);
  if (templates && valid) ctx.config = { ...ctx.config, fullConfig: { templates } };
}

/** 订阅聚合配置里的 fullConfig 分支（由 normalizeSubstore 在 nodeDrop 之后调用）。 */
export function normalizeSubstoreFullConfig(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): void {
  if (!hasSubmittedFullConfig(input)) {
    keepExistingFullConfig(ctx, existing);
    return;
  }
  validateFullConfigObject((input.config as Record<string, unknown>).fullConfig, ctx);
}
