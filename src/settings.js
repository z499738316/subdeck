import { getSetting, setSetting } from './db.js';
import { encryptSecret, decryptSecret, maskSecret } from './crypto.js';

export const DEFAULT_AI_BASE_URL = 'https://api.openai.com/v1';

/*
 * AI 网关 thinking 的全局紧急覆盖，保存在 settings 表（key: ai_thinking_override），
 * 运行时可翻、立即生效，不需要改 docker-compose 或重建容器：
 * - none（默认）：不覆盖，按每个模型资源的 thinkingPolicy / env 阈值决定；
 * - always：所有 Anthropic 上游请求（未显式提供 thinking 时）都注入 {type:"disabled"}；
 * - never：一律不注入。
 * 优先级高于 per-resource 策略与 env，是生产环境的保底开关。
 */
export const AI_THINKING_OVERRIDES = ['none', 'always', 'never'];

export function getPublicBaseUrl() {
  return getSetting('public_base_url', '');
}

/** 读取全局 thinking 紧急覆盖；非法或缺失的值一律回落 none（不覆盖）。 */
export function readAiThinkingOverride() {
  const value = String(getSetting('ai_thinking_override', 'none') || '').trim();
  return AI_THINKING_OVERRIDES.includes(value) ? value : 'none';
}

export function readAiConfig() {
  const encrypted = getSetting('ai_api_key', '');
  return {
    baseUrl: getSetting('ai_base_url', '') || DEFAULT_AI_BASE_URL,
    model: getSetting('ai_model', '') || '',
    apiKey: encrypted ? decryptSecret(encrypted) || '' : '',
  };
}

export function getSettingsForClient() {
  const ai = readAiConfig();
  return {
    aiBaseUrl: ai.baseUrl,
    aiModel: ai.model,
    aiApiKeySet: Boolean(ai.apiKey),
    aiApiKeyMask: maskSecret(ai.apiKey),
    aiThinkingOverride: readAiThinkingOverride(),
    publicBaseUrl: getPublicBaseUrl(),
  };
}

/**
 * 更新设置。aiApiKey：
 * - undefined 或未提供：保持不变
 * - 空字符串：清除
 * - 其他：加密保存
 */
export function updateSettings(input = {}) {
  if (typeof input.aiBaseUrl === 'string') {
    const value = input.aiBaseUrl.trim() || DEFAULT_AI_BASE_URL;
    setSetting('ai_base_url', value.replace(/\/+$/, ''));
  }
  if (typeof input.aiModel === 'string') {
    setSetting('ai_model', input.aiModel.trim());
  }
  if (typeof input.publicBaseUrl === 'string') {
    const value = input.publicBaseUrl.trim().replace(/\/+$/, '');
    setSetting('public_base_url', value);
  }
  if (typeof input.aiThinkingOverride === 'string') {
    const value = input.aiThinkingOverride.trim();
    // 白名单外的值直接忽略，保持现有设置不变（与其他字段的宽松风格一致）。
    if (AI_THINKING_OVERRIDES.includes(value)) {
      setSetting('ai_thinking_override', value);
    }
  }
  if (typeof input.aiApiKey === 'string') {
    const key = input.aiApiKey.trim();
    setSetting('ai_api_key', key ? encryptSecret(key) : '');
  }
  return getSettingsForClient();
}
