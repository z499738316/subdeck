/*
 * 版本快照脱敏标记恢复（文本层）：JSON/URL/头/方案/键值对回填当前凭据。
 * 结构化递归合并在 version-redaction-merge.ts，通过回调注入 merge 函数避免循环依赖。
 */
import {
  currentAuthSchemeValue,
  currentHeaderMap,
  currentPairValue,
  hostOfParsed,
  isJsonContainerText,
  REDACTION_MARKER,
  safeDecode,
  scanSensitivePairs,
  scanUrlTokens,
  splitAuthority,
  splitUrlToken,
  stripRedactionMarkers,
} from './version-redaction.js';
import type { ParsedUrlToken } from './version-redaction.js';

export interface MergeOutcome {
  keep: boolean;
  value?: unknown;
}

type MergeFn = (snapshot: unknown, current: unknown, depth?: number) => MergeOutcome;

const MAX_MERGE_DEPTH = 32;
const MAX_JSON_FRAGMENT_ATTEMPTS = 500;

interface EmbeddedMerge {
  text: string;
  aborted: boolean;
}

function normalizeSnapshotText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function mergeJsonString(
  snapshot: string,
  current: unknown,
  merge: MergeFn,
  depth: number,
): string | null {
  if (!isJsonContainerText(snapshot)) return null;
  let snapshotParsed: unknown;
  try {
    snapshotParsed = JSON.parse(snapshot);
  } catch {
    return null;
  }
  if (!snapshotParsed || typeof snapshotParsed !== 'object') return null;
  let currentParsed: unknown;
  const currentText = normalizeSnapshotText(current);
  if (currentText && isJsonContainerText(currentText)) {
    try {
      const parsed: unknown = JSON.parse(currentText);
      if (parsed && typeof parsed === 'object') currentParsed = parsed;
    } catch {
      currentParsed = undefined;
    }
  }
  const merged = merge(snapshotParsed, currentParsed, depth + 1);
  if (!merged.keep) return '';
  try {
    return JSON.stringify(merged.value);
  } catch {
    return '';
  }
}

function findUrlTokens(text: string): ParsedUrlToken[] {
  return scanUrlTokens(text);
}

function queryPairsOf(query: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!query) return map;
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    const rawKey = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (!map.has(rawKey)) map.set(rawKey, value);
    const decoded = safeDecode(rawKey);
    if (!map.has(decoded)) map.set(decoded, value);
  }
  return map;
}

function mergeQueryString(snapshotQuery: string, currentQuery: string | null): string {
  const currentPairs = queryPairsOf(currentQuery);
  const pairs: string[] = [];
  for (const pair of snapshotQuery.split('&')) {
    const eq = pair.indexOf('=');
    if (eq < 0) {
      if (!pair.includes(REDACTION_MARKER)) pairs.push(pair);
      continue;
    }
    const rawKey = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (rawKey.includes(REDACTION_MARKER)) continue;
    if (value !== REDACTION_MARKER) {
      pairs.push(pair);
      continue;
    }
    const currentValue = currentPairs.get(rawKey) ?? currentPairs.get(safeDecode(rawKey));
    if (currentValue !== undefined && currentValue !== REDACTION_MARKER) {
      pairs.push(`${rawKey}=${currentValue}`);
    }
  }
  return pairs.join('&');
}

function fragmentPairsOf(fragment: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (fragment === null) return map;
  const prefixed = `#${fragment}`;
  const pattern = /([?&#])([^=&?#\s]+)=([^&?#]*)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(prefixed)) !== null) {
    const rawKey = match[2];
    const value = match[3];
    if (!map.has(rawKey)) map.set(rawKey, value);
    const decoded = safeDecode(rawKey);
    if (!map.has(decoded)) map.set(decoded, value);
  }
  return map;
}

function mergeFragmentString(snapshotFragment: string, currentFragment: string | null): string {
  const currentPairs = fragmentPairsOf(currentFragment);
  const prefixed = `#${snapshotFragment}`;
  const merged = prefixed.replace(
    /([?&#])([^=&?#\s]+)=([^&?#]*)/g,
    (match, sep: string, rawKey: string, value: string) => {
      if (rawKey.includes(REDACTION_MARKER)) return '';
      if (value !== REDACTION_MARKER) return match;
      const currentValue = currentPairs.get(rawKey) ?? currentPairs.get(safeDecode(rawKey));
      if (currentValue !== undefined && currentValue !== REDACTION_MARKER) {
        return `${sep}${rawKey}=${currentValue}`;
      }
      return '';
    },
  );
  return merged.startsWith('#') ? merged.slice(1) : merged;
}

function mergeUrlToken(snapshotRaw: string, currentRaw: string | null): string {
  const snapshot = splitUrlToken(snapshotRaw);
  if (!snapshot) return stripRedactionMarkers(snapshotRaw);
  const current = currentRaw ? splitUrlToken(currentRaw) : null;
  const snapshotAuth = splitAuthority(snapshot.authority);
  const currentAuth = current ? splitAuthority(current.authority) : null;
  const hostsMatch = Boolean(
    current && currentAuth && snapshotAuth.host.toLowerCase() === currentAuth.host.toLowerCase(),
  );
  let authority = snapshot.authority;
  if (snapshotAuth.userinfo !== null && snapshotAuth.userinfo.includes(REDACTION_MARKER)) {
    const currentUser =
      hostsMatch && currentAuth?.userinfo && !currentAuth.userinfo.includes(REDACTION_MARKER)
        ? currentAuth.userinfo
        : '';
    authority = currentUser ? `${currentUser}@${snapshotAuth.host}` : snapshotAuth.host;
  }
  let path = snapshot.path;
  if (path.includes(REDACTION_MARKER)) {
    path = hostsMatch && current ? current.path : stripRedactionMarkers(path);
  }
  let query = snapshot.query;
  if (query !== null && query.includes(REDACTION_MARKER)) {
    query = mergeQueryString(query, hostsMatch && current ? current.query : null);
  }
  let fragment = snapshot.fragment;
  if (fragment !== null && fragment.includes(REDACTION_MARKER)) {
    fragment = mergeFragmentString(fragment, hostsMatch && current ? current.fragment : null);
  }
  const result = `${snapshot.prefix}//${authority}${path}${
    query !== null && query !== '' ? `?${query}` : ''
  }${fragment !== null && fragment !== '' ? `#${fragment}` : ''}`;
  return stripRedactionMarkers(result);
}

function mergeUrlTokensInText(snapshotText: string, currentText: string): string {
  const snapshotTokens = findUrlTokens(snapshotText);
  if (!snapshotTokens.length) return snapshotText;
  const currentTokens = findUrlTokens(currentText);
  const usedCurrent = new Set<number>();
  let out = '';
  let position = 0;
  for (const token of snapshotTokens) {
    out += snapshotText.slice(position, token.start);
    if (!token.raw.includes(REDACTION_MARKER)) {
      out += token.raw;
    } else {
      const host = token.parsed ? hostOfParsed(token.parsed) : '';
      let chosen = -1;
      if (host) {
        for (let index = 0; index < currentTokens.length; index += 1) {
          const candidate = currentTokens[index];
          if (usedCurrent.has(index) || !candidate.parsed) continue;
          if (hostOfParsed(candidate.parsed) === host) {
            chosen = index;
            break;
          }
        }
      }
      let currentRaw: string | null = null;
      if (chosen >= 0) {
        usedCurrent.add(chosen);
        currentRaw = currentTokens[chosen].raw;
      }
      out += mergeUrlToken(token.raw, currentRaw);
    }
    position = token.end;
  }
  out += snapshotText.slice(position);
  return out;
}

function resolveHeaderMarkers(snapshotText: string, currentText: string): string {
  if (!snapshotText.includes(REDACTION_MARKER)) return snapshotText;
  const current = currentHeaderMap(currentText);
  return snapshotText.replace(
    /\b(Cookie|Set-Cookie|Authorization)\b\s*:\s*[^\r\n]*/gi,
    (match, name: string) => {
      if (!match.includes(REDACTION_MARKER)) return match;
      const value = current.get(name.toLowerCase());
      return value && !value.includes(REDACTION_MARKER) ? `${name}: ${value}` : '';
    },
  );
}

function resolveSchemeMarkers(snapshotText: string, currentText: string): string {
  if (!snapshotText.includes(REDACTION_MARKER)) return snapshotText;
  return snapshotText.replace(/\b(Bearer|Basic)\s+([^\s"',;]+)/gi, (match, scheme: string) => {
    if (!match.includes(REDACTION_MARKER)) return match;
    const value = currentAuthSchemeValue(currentText, scheme);
    return value ? `${scheme} ${value}` : '';
  });
}

function resolveKeyValueMarkers(snapshotText: string, currentText: string): string {
  if (!snapshotText.includes(REDACTION_MARKER)) return snapshotText;
  const pairs = scanSensitivePairs(snapshotText);
  if (!pairs.length) return snapshotText;
  let out = '';
  let position = 0;
  for (const pair of pairs) {
    if (pair.contentStart < position) continue;
    const content = snapshotText.slice(pair.contentStart, pair.contentEnd);
    if (!content.includes(REDACTION_MARKER)) continue;
    const current = currentPairValue(currentText, pair.keyName);
    out += snapshotText.slice(position, pair.contentStart);
    if (current !== null && !current.includes(REDACTION_MARKER)) out += current;
    position = pair.contentEnd;
  }
  out += snapshotText.slice(position);
  return out;
}

function findJsonClose(text: string, openIndex: number): number {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{' || char === '[') stack.push(char === '{' ? '}' : ']');
    else if (char === '}' || char === ']') {
      if (stack[stack.length - 1] !== char) return -1;
      stack.pop();
      if (!stack.length) return index;
    }
  }
  return -1;
}

function parseJsonObject(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function currentJsonForMerge(currentText: string): unknown {
  if (!currentText) return undefined;
  if (isJsonContainerText(currentText)) return parseJsonObject(currentText.trim());
  const brace = currentText.indexOf('{');
  const bracket = currentText.indexOf('[');
  const open = brace < 0 ? bracket : bracket < 0 ? brace : Math.min(brace, bracket);
  if (open < 0) return undefined;
  const close = findJsonClose(currentText, open);
  if (close < 0) return undefined;
  return parseJsonObject(currentText.slice(open, close + 1));
}

function mergeJsonFragment(
  span: string,
  currentText: string,
  merge: MergeFn,
  depth: number,
): string | null {
  const parsed = parseJsonObject(span);
  if (!parsed) return null;
  const merged = merge(parsed, currentJsonForMerge(currentText), depth + 1);
  if (!merged.keep) return '';
  try {
    return JSON.stringify(merged.value);
  } catch {
    return '';
  }
}

function mergeEmbeddedJson(
  snapshotText: string,
  currentText: string,
  merge: MergeFn,
  depth: number,
): EmbeddedMerge | null {
  if (!snapshotText.includes('{') && !snapshotText.includes('[')) return null;
  let out = '';
  let index = 0;
  let changed = false;
  let attempts = 0;
  while (index < snapshotText.length) {
    const char = snapshotText[index];
    if (char !== '{' && char !== '[') {
      out += char;
      index += 1;
      continue;
    }
    attempts += 1;
    if (attempts > MAX_JSON_FRAGMENT_ATTEMPTS) return { text: '', aborted: true };
    const close = findJsonClose(snapshotText, index);
    if (close < 0) {
      out += char;
      index += 1;
      continue;
    }
    const span = snapshotText.slice(index, close + 1);
    if (!span.includes(REDACTION_MARKER)) {
      out += span;
      index = close + 1;
      continue;
    }
    const merged = mergeJsonFragment(span, currentText, merge, depth);
    if (merged === null) {
      out += char;
      index += 1;
      continue;
    }
    out += merged;
    index = close + 1;
    changed = true;
  }
  return changed ? { text: out, aborted: false } : null;
}

/** 合并含脱敏标记的字符串：按 JSON/URL/自由文本顺序回填当前值，剩余标记省略；字面 •••• 保留。 */
export function mergeRedactedTextWith(
  snapshot: string,
  current: unknown,
  merge: MergeFn,
  depth = 0,
): string {
  if (!snapshot.includes(REDACTION_MARKER)) return snapshot;
  if (depth > MAX_MERGE_DEPTH) return '';
  const currentText = normalizeSnapshotText(current);
  if (snapshot.trim() === REDACTION_MARKER) return currentText;
  const jsonMerged = mergeJsonString(snapshot, current, merge, depth);
  if (jsonMerged !== null) return stripRedactionMarkers(jsonMerged);
  const embedded = mergeEmbeddedJson(snapshot, currentText, merge, depth);
  if (embedded?.aborted) return currentText.includes(REDACTION_MARKER) ? '' : currentText;
  let out = embedded?.text ?? snapshot;
  if (!out.includes(REDACTION_MARKER)) return stripRedactionMarkers(out);
  out = mergeUrlTokensInText(out, currentText);
  out = resolveHeaderMarkers(out, currentText);
  out = resolveSchemeMarkers(out, currentText);
  out = resolveKeyValueMarkers(out, currentText);
  return stripRedactionMarkers(out);
}
