/*
 * 版本快照脱敏当前值提取（恢复回填用）：从当前配置文本按共享扫描规则取当前字段值。
 * 扫描/masking 见 version-redaction-free.ts；URL/结构化合并见 version-redaction.ts。
 */
import { escapeRegExp, REDACTION_MARKER, safeDecode } from './version-redaction-text.js';
import { scanSensitivePairs } from './version-redaction-free.js';
import type { SensitivePair } from './version-redaction-free.js';

function pairValueText(text: string, pair: SensitivePair): string {
  return text.slice(pair.contentStart, pair.contentEnd).trim();
}

function keyNamesMatch(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase() || safeDecode(left).toLowerCase() === right;
}

export function currentHeaderMap(currentText: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of scanSensitivePairs(currentText)) {
    if (!pair.header) continue;
    const value = pairValueText(currentText, pair);
    if (value && !value.includes(REDACTION_MARKER)) map.set(pair.keyName, value);
  }
  return map;
}

export function currentKeyValue(currentText: string, key: string): string {
  if (!currentText) return '';
  for (const pair of scanSensitivePairs(currentText)) {
    if (!keyNamesMatch(pair.keyName, key.toLowerCase())) continue;
    const value = pairValueText(currentText, pair);
    if (!value || value.includes(REDACTION_MARKER)) return '';
    return value;
  }
  return '';
}

export function currentPairValue(currentText: string, key: string): string | null {
  if (!currentText) return null;
  for (const pair of scanSensitivePairs(currentText)) {
    if (!keyNamesMatch(pair.keyName, key.toLowerCase())) continue;
    const value = pairValueText(currentText, pair);
    if (value.includes(REDACTION_MARKER)) return null;
    return value;
  }
  return null;
}

export function currentAuthSchemeValue(currentText: string, scheme: string): string {
  if (!currentText) return '';
  const pattern = new RegExp(`\\b${escapeRegExp(scheme)}\\s+([^\\s"',;]+)`, 'i');
  const match = pattern.exec(currentText);
  if (!match) return '';
  const value = match[1];
  return value.includes(REDACTION_MARKER) ? '' : value;
}

export function findKeyValuePair(text: string, key: string): SensitivePair | null {
  for (const pair of scanSensitivePairs(text)) {
    if (keyNamesMatch(pair.keyName, key.toLowerCase())) return pair;
  }
  return null;
}
