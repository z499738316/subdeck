/* S4-22 C2：TVBox 响应正文结果分类（自 src/tvbox-checks.js 随迁，语义零改动）。 */
import { detectBookSourceChallenge } from '../../../book-source-checks.js';
import { parseTvboxJson } from '../../../tvbox.js';
import { SNIFF_LIMIT } from './outcome.js';

function looksLikeHtml(text) {
  const head = String(text || '')
    .trimStart()
    .slice(0, 64)
    .toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

export function judgeJsonTarget(text) {
  let config;
  try {
    config = parseTvboxJson(text, 'TVBox 接口');
  } catch {
    return { status: 'unknown', reasonCode: 'parse_error', parseStatus: 'parse_error' };
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { status: 'unknown', reasonCode: 'parse_error', parseStatus: 'parse_error' };
  }
  const hasSites = Array.isArray(config.sites);
  const hasLives = Array.isArray(config.lives);
  if (!hasSites && !hasLives) {
    return { status: 'unknown', reasonCode: 'parse_error', parseStatus: 'parse_error' };
  }
  return { status: 'pass', reasonCode: '', parseStatus: 'ok' };
}

export function judgeLiveTarget(text, deps) {
  if (looksLikeHtml(text)) {
    return {
      status: 'unknown',
      reasonCode: 'parse_error',
      parseStatus: 'parse_error',
      channels: [],
      groupCount: 0,
      badLines: 0,
    };
  }
  const parsed = deps.parseTvboxLiveList(text);
  if (!parsed.channels.length) {
    return {
      status: 'unknown',
      reasonCode: parsed.parseStatus === 'parse_error' ? 'parse_error' : 'no_channels',
      parseStatus: parsed.parseStatus === 'parse_error' ? 'parse_error' : 'no_channels',
      channels: [],
      groupCount: parsed.groupCount,
      badLines: parsed.badLines,
    };
  }
  return {
    status: 'pass',
    reasonCode: '',
    parseStatus: 'ok',
    channels: parsed.channels,
    groupCount: parsed.groupCount,
    badLines: parsed.badLines,
  };
}

export function judgeTvboxBody(target, { text, contentType, finalUrl }, deps) {
  if (!String(text || '').trim()) {
    return { status: 'unknown', reasonCode: 'empty_body', parseStatus: '' };
  }
  const challenge = detectBookSourceChallenge(
    String(text).slice(0, SNIFF_LIMIT),
    finalUrl,
    contentType,
  );
  if (challenge) {
    return { status: 'unknown', reasonCode: challenge, parseStatus: '' };
  }
  if (target.type === 'live') return judgeLiveTarget(text, deps);
  return judgeJsonTarget(text);
}
