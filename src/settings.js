import { getSetting, setSetting } from './db.js';
import { encryptSecret, decryptSecret, maskSecret } from './crypto.js';

export const DEFAULT_AI_BASE_URL = 'https://api.openai.com/v1';

export function getPublicBaseUrl() {
  return getSetting('public_base_url', '');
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
  if (typeof input.aiApiKey === 'string') {
    const key = input.aiApiKey.trim();
    setSetting('ai_api_key', key ? encryptSecret(key) : '');
  }
  return getSettingsForClient();
}
