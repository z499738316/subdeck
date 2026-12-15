/*
 * TTS 资源级 typeConfig 纯函数：provider 规格、默认值、读写、校验、provider 切换归一。
 * 字段白名单与后端 type-config-specs 同口径；废弃键 voices/formats/sampleRates/strictVoices/speaker
 * 不读取/渲染/写回；未知旧键由后端保留，前端不发送。
 */
import {
  TTS_AUTH_MODES,
  TTS_AUTH_MODE_MESSAGE,
  TTS_API_VERSION_MESSAGE,
  TTS_CLUSTER_MESSAGE,
  TTS_FIELD_KEYS,
  TTS_FORMAT_UNSUPPORTED_MESSAGE,
  TTS_PROTOCOL_HTTP_CHUNKED,
  TTS_PROTOCOL_MESSAGE_PREFIX,
  TTS_PROTOCOL_MESSAGE_SUFFIX,
  TTS_PROTOCOL_SSE_MESSAGE,
  TTS_PROVIDER_DEFAULT_URLS,
  TTS_PROVIDER_FORMATS,
  TTS_PROVIDER_LABELS,
  TTS_PROVIDER_REQUIRED_MESSAGE,
  TTS_PROVIDERS,
  TTS_RESOURCE_ID_MESSAGE,
  TTS_RESOURCE_ID_PATTERN,
  TTS_SAMPLE_RATE_MESSAGE,
  TTS_SAMPLE_RATES,
  TTS_VOICE_CONTROL_MESSAGE,
  TTS_VOICE_MAX_LENGTH,
  TTS_VOICE_TOO_LONG_MESSAGE,
} from './constants';
import type { TtsFieldKey, TtsProvider } from './constants';
import { formModelRows } from './form-models';
import type { AiModelFormValues } from './schema';
import type {
  TtsBaseUrlRule,
  TtsConfigInput,
  TtsConfigValues,
  TtsFieldIssue,
  TtsHostLike,
  TtsProviderState,
  TtsSwitchPlan,
} from './types';
export * from './constants';
export type {
  TtsBaseUrlRule,
  TtsConfigInput,
  TtsConfigValues,
  TtsFieldIssue,
  TtsHostLike,
  TtsProviderState,
  TtsSwitchPlan,
} from './types';

const DEFAULT_BASE_URL_HINT = '服务根地址，不含端点路径。支持本机与局域网地址。';
const DEFAULT_BASE_URL_PLACEHOLDER = 'https://api.example.com';
const AZURE_BASE_URL_PLACEHOLDER = 'https://<resource>.cognitiveservices.azure.com';
const SAMPLE_RATE_TEXTS = new Set(TTS_SAMPLE_RATES.map((rate) => String(rate)));
const SAMPLE_RATE_PROVIDERS: readonly string[] = ['volcengine-v1', 'volcengine-v3', 'minimax'];

function textField(value: unknown, lower = false): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return lower ? text.toLowerCase() : text;
}

function sampleRateField(value: unknown): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  return textField(value);
}

export function ttsConfigValuesFromInput(
  input: TtsConfigInput | null | undefined,
): TtsConfigValues {
  const raw = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  return {
    provider: textField(raw.provider),
    defaultVoice: typeof raw.defaultVoice === 'string' ? raw.defaultVoice : '',
    format: textField(raw.format, true),
    sampleRate: sampleRateField(raw.sampleRate),
    authMode: textField(raw.authMode, true),
    resourceId: textField(raw.resourceId),
    protocol: textField(raw.protocol, true),
    cluster: textField(raw.cluster),
    apiVersion: textField(raw.apiVersion),
  };
}

export function emptyTtsConfig(): TtsConfigValues {
  return ttsConfigValuesFromInput(null);
}

/** 从资源 ai.typeConfig 读取白名单字段；未知/废弃键与非法容器一律忽略。 */
export function readTtsConfigFromTypeConfig(typeConfig: unknown): TtsConfigValues {
  if (!typeConfig || typeof typeConfig !== 'object' || Array.isArray(typeConfig)) {
    return emptyTtsConfig();
  }
  const source = typeConfig as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const key of TTS_FIELD_KEYS) {
    if (Object.hasOwn(source, key)) picked[key] = source[key];
  }
  return ttsConfigValuesFromInput(picked as TtsConfigInput);
}

export function normalizeTtsProvider(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function ttsProviderOf(value: unknown): TtsProvider | null {
  const provider = normalizeTtsProvider(value);
  return (TTS_PROVIDERS as readonly string[]).includes(provider) ? (provider as TtsProvider) : null;
}

export function ttsProviderLabel(value: unknown): string {
  const provider = ttsProviderOf(value);
  if (provider) return TTS_PROVIDER_LABELS[provider];
  return typeof value === 'string' ? value.trim() : '';
}

export function ttsDefaultBaseUrl(value: unknown): string {
  const provider = ttsProviderOf(value);
  return provider ? TTS_PROVIDER_DEFAULT_URLS[provider] : '';
}

export function ttsDefaultBaseHost(value: unknown): string {
  const url = ttsDefaultBaseUrl(value);
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** 行有效类型形状：has = 含 TTS 行；only = 纯 TTS（0 行且资源类型 tts 也算）。 */
export function ttsRowShape(values: TtsHostLike): { has: boolean; only: boolean } {
  const rows = formModelRows(values as unknown as AiModelFormValues);
  const has = values.modelType === 'tts' || rows.some((row) => row.effectiveType === 'tts');
  if (!has) return { has: false, only: false };
  const only = rows.length ? rows.every((row) => row.effectiveType === 'tts') : true;
  return { has, only };
}

export function hasTtsRows(values: TtsHostLike): boolean {
  return ttsRowShape(values).has;
}

export function isTtsOnlyResource(values: TtsHostLike): boolean {
  return ttsRowShape(values).only;
}

function baseRule(ttsOnly: boolean, provider: TtsProvider | null): TtsBaseUrlRule {
  return {
    ttsOnly,
    provider,
    required: true,
    placeholder: DEFAULT_BASE_URL_PLACEHOLDER,
    hint: DEFAULT_BASE_URL_HINT,
    emptyError: '接口地址不能为空',
    defaultHost: '',
  };
}

export function ttsBaseUrlRule(values: TtsHostLike): TtsBaseUrlRule {
  const { only: ttsOnly } = ttsRowShape(values);
  const provider = ttsProviderOf(ttsConfigValuesFromInput(values.tts).provider);
  const base = baseRule(ttsOnly, provider);
  if (!ttsOnly) return base;
  if (provider === 'azure') {
    return {
      ...base,
      placeholder: AZURE_BASE_URL_PLACEHOLDER,
      hint: 'Azure 无默认地址，填写资源域名',
      emptyError: 'Azure 需要填写资源域名',
    };
  }
  if (provider) {
    return {
      ...base,
      required: false,
      placeholder: TTS_PROVIDER_DEFAULT_URLS[provider],
      hint: '留空使用默认地址',
      emptyError: '',
      defaultHost: ttsDefaultBaseHost(provider),
    };
  }
  return { ...base, required: false, emptyError: '' };
}

export function truncateTtsText(value: string, max = 32): string {
  return [...String(value ?? '')].slice(0, max).join('');
}

function ttsProtocolError(protocol: string): string | null {
  if (!protocol || protocol === TTS_PROTOCOL_HTTP_CHUNKED) return null;
  if (protocol === 'sse') return TTS_PROTOCOL_SSE_MESSAGE;
  return `${TTS_PROTOCOL_MESSAGE_PREFIX}${truncateTtsText(protocol)}${TTS_PROTOCOL_MESSAGE_SUFFIX}`;
}

export function ttsDefaultVoiceError(value: string): string | null {
  if (/\p{Cc}/u.test(value)) return TTS_VOICE_CONTROL_MESSAGE;
  if ([...value.trim()].length > TTS_VOICE_MAX_LENGTH) return TTS_VOICE_TOO_LONG_MESSAGE;
  return null;
}

function addV3Issues(tts: TtsConfigValues, issues: TtsFieldIssue[]): void {
  if (tts.authMode && !(TTS_AUTH_MODES as readonly string[]).includes(tts.authMode)) {
    issues.push({ field: 'authMode', message: TTS_AUTH_MODE_MESSAGE });
  }
  if (tts.resourceId && !TTS_RESOURCE_ID_PATTERN.test(tts.resourceId)) {
    issues.push({ field: 'resourceId', message: TTS_RESOURCE_ID_MESSAGE });
  }
  const protocolError = ttsProtocolError(tts.protocol);
  if (protocolError) issues.push({ field: 'protocol', message: protocolError });
}

function addTtsProviderIssues(
  provider: TtsProvider,
  tts: TtsConfigValues,
  issues: TtsFieldIssue[],
): void {
  if (tts.format && !TTS_PROVIDER_FORMATS[provider].includes(tts.format)) {
    issues.push({ field: 'format', message: TTS_FORMAT_UNSUPPORTED_MESSAGE });
  }
  if (SAMPLE_RATE_PROVIDERS.includes(provider)) {
    if (tts.sampleRate && !SAMPLE_RATE_TEXTS.has(tts.sampleRate)) {
      issues.push({ field: 'sampleRate', message: TTS_SAMPLE_RATE_MESSAGE });
    }
  }
  if (provider === 'volcengine-v3') addV3Issues(tts, issues);
  if (provider === 'volcengine-v1' && tts.cluster && !TTS_RESOURCE_ID_PATTERN.test(tts.cluster)) {
    issues.push({ field: 'cluster', message: TTS_CLUSTER_MESSAGE });
  }
  if (provider === 'azure' && tts.apiVersion && !TTS_RESOURCE_ID_PATTERN.test(tts.apiVersion)) {
    issues.push({ field: 'apiVersion', message: TTS_API_VERSION_MESSAGE });
  }
}

/** 仅含 TTS 行时校验白名单字段；provider 缺失/非法只报必选并跳过条件字段。 */
export function ttsValidationIssues(values: TtsHostLike): TtsFieldIssue[] {
  if (!hasTtsRows(values)) return [];
  const tts = ttsConfigValuesFromInput(values.tts);
  const provider = ttsProviderOf(tts.provider);
  const issues: TtsFieldIssue[] = [];
  if (!provider) issues.push({ field: 'provider', message: TTS_PROVIDER_REQUIRED_MESSAGE });
  const voiceError = ttsDefaultVoiceError(tts.defaultVoice);
  if (voiceError) issues.push({ field: 'defaultVoice', message: voiceError });
  if (provider) addTtsProviderIssues(provider, tts, issues);
  return issues;
}

export function ttsFieldVisible(field: TtsFieldKey, provider: TtsProvider | null): boolean {
  if (field === 'provider' || field === 'defaultVoice') return true;
  if (!provider) return false;
  if (field === 'format') return true;
  if (field === 'sampleRate') return SAMPLE_RATE_PROVIDERS.includes(provider);
  if (field === 'authMode' || field === 'resourceId' || field === 'protocol') {
    return provider === 'volcengine-v3';
  }
  if (field === 'cluster') return provider === 'volcengine-v1';
  if (field === 'apiVersion') return provider === 'azure';
  return false;
}

export function ttsProviderState(value: string): TtsProviderState {
  const raw = String(value ?? '').trim();
  if (!raw) return 'missing';
  return ttsProviderOf(raw) ? 'ok' : 'invalid';
}

export function ttsProtocolWarning(input: TtsConfigInput | null | undefined): string | null {
  const tts = ttsConfigValuesFromInput(input);
  if (ttsProviderOf(tts.provider) !== 'volcengine-v3') return null;
  return ttsProtocolError(tts.protocol);
}

/** 连接完整性：TTS 行存在且 provider 缺失/非法或 v3 协议不受支持。 */
export function ttsConnectionIssue(values: TtsHostLike): boolean {
  if (!hasTtsRows(values)) return false;
  const tts = ttsConfigValuesFromInput(values.tts);
  if (ttsProviderState(tts.provider) !== 'ok') return true;
  return Boolean(ttsProtocolWarning(tts));
}

function clearUnsupportedField(
  next: TtsConfigValues,
  field: 'authMode' | 'resourceId' | 'cluster' | 'apiVersion',
  supported: boolean,
  valid: boolean,
  label: string,
  changes: string[],
): void {
  if (!next[field] || (supported && valid)) return;
  next[field] = '';
  changes.push(`已清除 ${label}`);
}

function normalizeSwitchFields(
  next: TtsConfigValues,
  provider: TtsProvider,
  changes: string[],
): void {
  if (next.format && !TTS_PROVIDER_FORMATS[provider].includes(next.format)) {
    next.format = 'mp3';
    changes.push('默认格式重置为 mp3');
  }
  const rateSupported = SAMPLE_RATE_PROVIDERS.includes(provider);
  if (!rateSupported) {
    if (next.sampleRate) {
      next.sampleRate = '';
      changes.push('已清除采样率');
    }
  } else if (next.sampleRate && !SAMPLE_RATE_TEXTS.has(next.sampleRate)) {
    next.sampleRate = '24000';
    changes.push('采样率重置为 24000');
  }
  const v3 = provider === 'volcengine-v3';
  const fields: Array<['authMode' | 'resourceId' | 'cluster' | 'apiVersion', boolean, string]> = [
    ['authMode', v3, '鉴权模式'],
    ['resourceId', v3, 'Resource ID'],
    ['cluster', provider === 'volcengine-v1', 'Cluster'],
    ['apiVersion', provider === 'azure', 'API 版本'],
  ];
  for (const [field, supported, label] of fields) {
    const valid =
      field === 'authMode'
        ? (TTS_AUTH_MODES as readonly string[]).includes(next.authMode)
        : TTS_RESOURCE_ID_PATTERN.test(next[field]);
    clearUnsupportedField(next, field, supported, valid, label, changes);
  }
  if (v3) {
    if (next.protocol && next.protocol !== TTS_PROTOCOL_HTTP_CHUNKED) {
      changes.push('协议改为 http-chunked');
    }
    next.protocol = TTS_PROTOCOL_HTTP_CHUNKED;
  } else if (next.protocol) {
    next.protocol = '';
    changes.push('已清除协议');
  }
}

/** provider 切换确定性归一：defaultVoice 始终保留，baseUrl 不改写，其余按新 provider 清理/默认。 */
export function planTtsProviderSwitch(
  current: TtsConfigInput | null | undefined,
  nextProviderRaw: string,
): TtsSwitchPlan {
  const provider = ttsProviderOf(nextProviderRaw);
  const base = ttsConfigValuesFromInput(current);
  if (!provider) {
    return {
      next: base,
      changes: [],
      requiresConfirm: false,
      summary: '保留兼容配置',
      providerLabel: '',
    };
  }
  const next: TtsConfigValues = { ...base, provider };
  const changes: string[] = [];
  normalizeSwitchFields(next, provider, changes);
  return {
    next,
    changes,
    requiresConfirm: changes.length > 0,
    summary: changes.length ? changes.join('；') : '保留兼容配置',
    providerLabel: TTS_PROVIDER_LABELS[provider],
  };
}
export function ttsSwitchDescription(plan: TtsSwitchPlan): string {
  return `切换到 ${plan.providerLabel} 后，${plan.summary}；默认音色与接口地址保留。`;
}

export function ttsSwitchStatusText(plan: TtsSwitchPlan): string {
  return `已切换为 ${plan.providerLabel}：${plan.summary}。`;
}

/** 保存 payload：provider 必选；仅输出当前 provider 适用的白名单字段，空值省略，不写废弃/未知键。 */
export function ttsConfigToPayload(
  input: TtsConfigInput | null | undefined,
): Record<string, unknown> {
  const tts = ttsConfigValuesFromInput(input);
  const provider = ttsProviderOf(tts.provider);
  const payload: Record<string, unknown> = { provider: provider ?? tts.provider };
  if (!provider) return payload;
  const voice = tts.defaultVoice.trim();
  if (voice) payload.defaultVoice = voice;
  if (tts.format) payload.format = tts.format;
  if (SAMPLE_RATE_PROVIDERS.includes(provider) && tts.sampleRate) {
    const rate = Number(tts.sampleRate);
    payload.sampleRate = Number.isFinite(rate) ? rate : tts.sampleRate;
  }
  if (provider === 'volcengine-v3') {
    if (tts.authMode) payload.authMode = tts.authMode;
    if (tts.resourceId) payload.resourceId = tts.resourceId;
    if (tts.protocol) payload.protocol = tts.protocol;
  }
  if (provider === 'volcengine-v1' && tts.cluster) payload.cluster = tts.cluster;
  if (provider === 'azure' && tts.apiVersion) payload.apiVersion = tts.apiVersion;
  return payload;
}
