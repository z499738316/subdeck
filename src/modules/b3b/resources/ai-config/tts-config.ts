/*
 * TTS 资源级 typeConfig 保存归一化：仅 TTS 资源启用，按 provider 白名单整对象替换。
 * - 只保存本次提交的合法 provider 与对该 provider 适用的白名单字段；
 *   未提交或空值/空白字段一律清空回默认，不再沿用旧值；
 * - 未知键、废弃键与不适用字段不写入/不持久化；
 * - 读取侧过滤旧键；一次性启动整理把旧配置收敛为白名单并把 sse 改为 http-chunked；
 * - 所有错误定位到 ai.typeConfig.<field>，不回显密钥或未知字段值。
 */
import { isPlainObject } from './common.js';
import { AI_TYPE_CONFIG_SPECS, TTS_PROVIDER_FORMATS } from './type-config-specs.js';

export type TtsConfigIssue = { field: string; message: string };

export type TtsConfigResult = {
  value: Record<string, unknown>;
  provider: string;
  issues: TtsConfigIssue[];
};

const TTS_SPEC = AI_TYPE_CONFIG_SPECS.tts;
const TTS_PROVIDER_VALUES: readonly string[] = TTS_SPEC.provider.values;
const TTS_SAMPLE_RATE_VALUES: readonly number[] = TTS_SPEC.sampleRate.values;
const TTS_AUTH_MODE_VALUES: readonly string[] = TTS_SPEC.authMode.values;
const TTS_FORMATS_BY_PROVIDER = TTS_PROVIDER_FORMATS as Record<string, readonly string[]>;
const TTS_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
// eslint-disable-next-line no-control-regex -- 拒绝 C0 控制字符与 DEL
const TTS_CONTROL_RE = /[\u0000-\u001f\u007f]/;
const TTS_V3_RESOURCE_2 = new Set(['seed-tts-2.0', 'seed-icl-2.0']);
const TTS_V3_VOICE_1 = /_(mars|conversation_wvae)_bigtts$/i;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const TTS_WHITELIST_KEYS = [
  'provider',
  'defaultVoice',
  'format',
  'sampleRate',
  'authMode',
  'resourceId',
  'protocol',
  'cluster',
  'apiVersion',
] as const;
const SAMPLE_RATE_PROVIDERS = new Set(['volcengine-v1', 'volcengine-v3', 'minimax']);

function issue(field: string, message: string): TtsConfigIssue {
  return { field, message };
}

function fieldIssue(name: string, message: string): TtsConfigIssue {
  return issue(`ai.typeConfig.${name}`, message);
}

/** 安全复制普通对象自有可枚举键；跳过 __proto__/constructor/prototype。 */
export function copySafeTypeConfig(source: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!isPlainObject(source)) return out;
  for (const key of Object.keys(source)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    out[key] = source[key];
  }
  return out;
}

const TTS_PROVIDER_SET = new Set<string>(TTS_PROVIDER_VALUES);

function fieldValue(submitted: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(submitted, key) ? submitted[key] : undefined;
}

function isClear(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return typeof value === 'string' && value.trim() === '';
}

function readProvider(value: unknown): { provider: string; issue?: TtsConfigIssue } {
  if (value === undefined || value === null) {
    return { provider: '', issue: fieldIssue('provider', '请选择上游供应商') };
  }
  if (typeof value !== 'string') {
    return { provider: '', issue: fieldIssue('provider', '上游供应商不受支持') };
  }
  const provider = value.trim().toLowerCase();
  if (!provider) return { provider: '', issue: fieldIssue('provider', '请选择上游供应商') };
  if (!TTS_PROVIDER_VALUES.includes(provider)) {
    return { provider: '', issue: fieldIssue('provider', '上游供应商不受支持') };
  }
  return { provider };
}

function readDefaultVoice(value: unknown): { value?: string; issue?: TtsConfigIssue } {
  if (isClear(value)) return {};
  if (typeof value !== 'string') {
    return { issue: fieldIssue('defaultVoice', '默认音色必须是字符串') };
  }
  const text = value.trim();
  if (!text) return {};
  if (Array.from(text).length > 128) {
    return { issue: fieldIssue('defaultVoice', '默认音色不能超过 128 个字符') };
  }
  if (TTS_CONTROL_RE.test(text)) {
    return { issue: fieldIssue('defaultVoice', '默认音色不能包含控制字符') };
  }
  return { value: text };
}

function readFormat(value: unknown, provider: string): { value?: string; issue?: TtsConfigIssue } {
  if (isClear(value)) return {};
  const message = '默认格式不受当前供应商支持，请重新选择';
  if (typeof value !== 'string') return { issue: fieldIssue('format', message) };
  const format = value.trim().toLowerCase();
  if (!format) return {};
  const allowed = TTS_FORMATS_BY_PROVIDER[provider] || [];
  if (!allowed.includes(format)) return { issue: fieldIssue('format', message) };
  return { value: format };
}

function readSampleRate(value: unknown): { value?: number; issue?: TtsConfigIssue } {
  if (isClear(value)) return {};
  const message = '采样率不受支持，请重新选择';
  let number: number;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'string') number = Number(value.trim());
  else return { issue: fieldIssue('sampleRate', message) };
  if (!Number.isFinite(number) || !TTS_SAMPLE_RATE_VALUES.includes(number)) {
    return { issue: fieldIssue('sampleRate', message) };
  }
  return { value: number };
}

function readAuthMode(value: unknown): { value?: string; issue?: TtsConfigIssue } {
  if (isClear(value)) return {};
  const message = '鉴权模式不受支持，请重新选择';
  if (typeof value !== 'string') return { issue: fieldIssue('authMode', message) };
  const mode = value.trim().toLowerCase();
  if (!mode) return {};
  if (!TTS_AUTH_MODE_VALUES.includes(mode)) return { issue: fieldIssue('authMode', message) };
  return { value: mode };
}

function readPatternText(
  value: unknown,
  field: string,
  message: string,
): { value?: string; issue?: TtsConfigIssue } {
  if (isClear(value)) return {};
  if (typeof value !== 'string') return { issue: fieldIssue(field, message) };
  const text = value.trim();
  if (!text) return {};
  if (!TTS_ID_PATTERN.test(text)) return { issue: fieldIssue(field, message) };
  return { value: text };
}

function readProtocol(value: unknown): { value?: string; issue?: TtsConfigIssue } {
  if (isClear(value)) return {};
  const suffix = '本版本不支持，请选择 http-chunked 后保存。';
  if (typeof value !== 'string') {
    return { issue: fieldIssue('protocol', `当前协议不受支持，请选择 http-chunked 后保存。`) };
  }
  const protocol = value.trim().toLowerCase();
  if (!protocol) return {};
  if (protocol === 'http-chunked') return { value: protocol };
  if (protocol === 'sse') return { issue: fieldIssue('protocol', `当前协议 sse ${suffix}`) };
  const label = [...protocol].slice(0, 32).join('');
  return { issue: fieldIssue('protocol', `当前协议 ${label} ${suffix}`) };
}

function applyResult(
  result: { value?: unknown; issue?: TtsConfigIssue },
  key: string,
  config: Record<string, unknown>,
  issues: TtsConfigIssue[],
): void {
  if (result.issue) {
    issues.push(result.issue);
    return;
  }
  if (result.value !== undefined) config[key] = result.value;
}

type TtsFieldContext = {
  existing: Record<string, unknown>;
  submitted: Record<string, unknown>;
  provider: string;
  config: Record<string, unknown>;
  issues: TtsConfigIssue[];
};

function readField(ctx: TtsFieldContext, key: string): unknown {
  return fieldValue(ctx.submitted, key);
}

function applyProviderFields(ctx: TtsFieldContext): void {
  const { provider, config, issues } = ctx;
  if (SAMPLE_RATE_PROVIDERS.has(provider)) {
    applyResult(readSampleRate(readField(ctx, 'sampleRate')), 'sampleRate', config, issues);
  }
  if (provider === 'volcengine-v3') {
    applyResult(readAuthMode(readField(ctx, 'authMode')), 'authMode', config, issues);
    applyResult(
      readPatternText(
        readField(ctx, 'resourceId'),
        'resourceId',
        TTS_SPEC.resourceId.patternMessage,
      ),
      'resourceId',
      config,
      issues,
    );
    applyResult(readProtocol(readField(ctx, 'protocol')), 'protocol', config, issues);
  }
  if (provider === 'volcengine-v1') {
    applyResult(
      readPatternText(readField(ctx, 'cluster'), 'cluster', TTS_SPEC.cluster.patternMessage),
      'cluster',
      config,
      issues,
    );
  }
  if (provider === 'azure') {
    applyResult(
      readPatternText(
        readField(ctx, 'apiVersion'),
        'apiVersion',
        TTS_SPEC.apiVersion.patternMessage,
      ),
      'apiVersion',
      config,
      issues,
    );
  }
}

function applyCommonFields(ctx: TtsFieldContext): void {
  applyResult(
    readDefaultVoice(readField(ctx, 'defaultVoice')),
    'defaultVoice',
    ctx.config,
    ctx.issues,
  );
  applyResult(readFormat(readField(ctx, 'format'), ctx.provider), 'format', ctx.config, ctx.issues);
  applyProviderFields(ctx);
}

function isV2Resource(resourceId: string): boolean {
  return TTS_V3_RESOURCE_2.has(resourceId) || !/1\.0/i.test(resourceId);
}

function applyV3VoiceCompatibility(ctx: TtsFieldContext): void {
  if (ctx.provider !== 'volcengine-v3') return;
  const voice = ctx.config.defaultVoice;
  if (typeof voice !== 'string' || !TTS_V3_VOICE_1.test(voice)) return;
  if (
    ctx.issues.some(
      (item) =>
        item.field === 'ai.typeConfig.defaultVoice' || item.field === 'ai.typeConfig.resourceId',
    )
  ) {
    return;
  }
  const resourceId =
    typeof ctx.config.resourceId === 'string' ? ctx.config.resourceId : 'seed-tts-2.0';
  if (!isV2Resource(resourceId)) return;
  ctx.issues.push(
    fieldIssue(
      'defaultVoice',
      '默认音色是 1.0 音色，与 seed-tts-2.0 资源不匹配；请配置 2.0 音色（例如 zh_female_xiaohe_uranus_bigtts）',
    ),
  );
}

export function normalizeTtsTypeConfig(_existing: unknown, submitted: unknown): TtsConfigResult {
  const issues: TtsConfigIssue[] = [];
  if (submitted !== undefined && !isPlainObject(submitted)) {
    issues.push(issue('ai.typeConfig', '类型配置必须是 JSON 对象'));
    return { value: {}, provider: '', issues };
  }
  const submittedObj = isPlainObject(submitted) ? submitted : {};
  const providerResult = readProvider(fieldValue(submittedObj, 'provider'));
  if (providerResult.issue) return { value: {}, provider: '', issues: [providerResult.issue] };
  const config: Record<string, unknown> = { provider: providerResult.provider };
  const ctx: TtsFieldContext = {
    existing: {},
    submitted: submittedObj,
    provider: providerResult.provider,
    config,
    issues,
  };
  applyCommonFields(ctx);
  applyV3VoiceCompatibility(ctx);
  return { value: config, provider: providerResult.provider, issues };
}

/** 读取侧白名单：只保留当前白名单键与所选 provider 适用字段，不回读废弃/未知键。 */
export function sanitizeTtsTypeConfigForRead(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, unknown> = {};
  const providerRaw = raw.provider;
  const provider = typeof providerRaw === 'string' ? providerRaw.trim().toLowerCase() : '';
  const valid = TTS_PROVIDER_SET.has(provider);
  if (Object.hasOwn(raw, 'provider') && providerRaw !== undefined) {
    out.provider = providerRaw;
  }
  if (!valid) return out;
  for (const key of TTS_WHITELIST_KEYS) {
    if (key === 'provider' || !Object.hasOwn(raw, key)) continue;
    if (!fieldAppliesToProvider(key, provider)) continue;
    out[key] = raw[key];
  }
  return out;
}

/**
 * 一次性迁移用：收敛旧 TTS typeConfig 为当前白名单；合法 provider 的 sse 改为
 * http-chunked，不适用/废弃/未知键清除；缺/非法 provider 只保留可展示的原值。
 */
export function migrateLegacyTtsTypeConfig(raw: unknown): {
  validProvider: boolean;
  provider: string;
  legacyStructure: boolean;
  config: Record<string, unknown>;
} {
  if (!isPlainObject(raw)) {
    return { validProvider: false, provider: '', legacyStructure: false, config: {} };
  }
  const provider = typeof raw.provider === 'string' ? raw.provider.trim().toLowerCase() : '';
  const legacyStructure =
    Object.hasOwn(raw, 'speaker') &&
    raw.speaker !== undefined &&
    raw.speaker !== null &&
    raw.speaker !== '';
  if (!TTS_PROVIDER_SET.has(provider)) {
    const keep: Record<string, unknown> = {};
    if (typeof raw.provider === 'string' && raw.provider.trim())
      keep.provider = raw.provider.trim();
    return { validProvider: false, provider: '', legacyStructure, config: keep };
  }
  const cleanSource: Record<string, unknown> = {};
  for (const key of TTS_WHITELIST_KEYS) {
    if (Object.hasOwn(raw, key)) cleanSource[key] = raw[key];
  }
  if (
    provider === 'volcengine-v3' &&
    typeof cleanSource.protocol === 'string' &&
    cleanSource.protocol.trim().toLowerCase() === 'sse'
  ) {
    cleanSource.protocol = 'http-chunked';
  }
  const normalized = normalizeTtsTypeConfig({}, cleanSource);
  return {
    validProvider: true,
    provider,
    legacyStructure,
    config: normalized.value,
  };
}

function fieldAppliesToProvider(key: string, provider: string): boolean {
  if (key === 'defaultVoice' || key === 'format') return true;
  if (key === 'sampleRate') return SAMPLE_RATE_PROVIDERS.has(provider);
  if (key === 'authMode' || key === 'resourceId' || key === 'protocol') {
    return provider === 'volcengine-v3';
  }
  if (key === 'cluster') return provider === 'volcengine-v1';
  if (key === 'apiVersion') return provider === 'azure';
  return false;
}
