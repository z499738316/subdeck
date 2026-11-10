import type { JsonObject } from '@/lib/api-types';
import { TTS_PROVIDER_MAP, parseTypeConfigText, stringifyTypeConfig } from './constants';

export function readTtsConfig(text: string): JsonObject {
  const parsed = parseTypeConfigText(text);
  return parsed.ok ? parsed.value : {};
}

export function ttsProvider(text: string): string {
  return String(readTtsConfig(text).provider ?? '').trim();
}

export function patchTtsConfig(text: string, patch: JsonObject): string {
  return stringifyTypeConfig({ ...readTtsConfig(text), ...patch });
}

export function changeTtsProvider(text: string, provider: string): string {
  const info = TTS_PROVIDER_MAP[provider];
  const current = readTtsConfig(text);
  const next: JsonObject = { ...info?.defaults, ...current, provider };
  if (
    info &&
    typeof next.format === 'string' &&
    next.format &&
    !info.formats.includes(next.format)
  ) {
    next.format = info.formats[0];
  }
  return stringifyTypeConfig(next);
}
