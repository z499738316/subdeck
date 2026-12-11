/* TVBox 响应正文分类（复制旧 judge，挑战识别走 b3c 副本）。 */
import { parseTvboxJson } from '../../tvbox/core/index.js';
import { detectBookSourceChallenge } from '../book-source/challenge.js';
import { SNIFF_LIMIT } from './outcome.js';
import type { TvboxLiveChannel, TvboxParsedLive } from './live-parse.js';

/** 响应分类结果（字段集合/键序由各分支字面量固定）。 */
export interface TvboxJudgeResult {
  status: string;
  reasonCode: string;
  parseStatus: string;
  channels?: TvboxLiveChannel[];
  groupCount?: number;
  badLines?: number;
}

export interface JudgeLiveDeps {
  parseTvboxLiveList(text: unknown): TvboxParsedLive;
}

function looksLikeHtml(text: unknown): boolean {
  const head = String(text || '')
    .trimStart()
    .slice(0, 64)
    .toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

export function judgeJsonTarget(text: unknown): TvboxJudgeResult {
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

export function judgeLiveTarget(text: unknown, deps: JudgeLiveDeps): TvboxJudgeResult {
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

export function judgeTvboxBody(
  target: { type?: string },
  { text, contentType, finalUrl }: { text: unknown; contentType?: string; finalUrl?: string },
  deps: JudgeLiveDeps,
): TvboxJudgeResult {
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
