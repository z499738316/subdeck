/*
 * R5 校验消息结构化脱敏：按分析器固定模板生成固定中文，不依赖括号匹配解析；
 * 任何未被模板识别的消息统一替换为固定文案，绝不回显字段值/正文/哨兵/私有内容。
 */

import {
  BOOK_RULES,
  EXPRESSION_PREFIXES,
  FIXED_MESSAGES,
  GENERAL_RULES,
  LINE_SUFFIX_RE,
  OPML_RULES,
  PROXY_CORE_PATTERNS,
  TVBOX_RULES,
  type MessageRule,
} from './validation-message-rules.js';

const MESSAGE_LIMIT = 200;
const MATCH_LIMIT = 2048;
const FALLBACK_MESSAGE = '内容校验未通过';
// C0 / DEL / C1 与行分隔符统一替换为空格后再压缩空白。
// eslint-disable-next-line no-control-regex -- 有意清洗 C0/C1/DEL 控制字符
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

function mapProxyMessage(text: string): string | null {
  const core = text.replace(LINE_SUFFIX_RE, '');
  return PROXY_CORE_PATTERNS.some((pattern) => pattern.test(core)) ? core : null;
}

function applyRules(text: string, rules: MessageRule[]): string | null {
  for (const item of rules) {
    const match = item.pattern.exec(text);
    if (!match) continue;
    return typeof item.output === 'string' ? item.output : item.output(match);
  }
  return null;
}

function cleanText(raw: unknown): string {
  const text = String(raw ?? '')
    .replace(CONTROL_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= MATCH_LIMIT) return text;
  return text.slice(0, MATCH_LIMIT).trim();
}

function mapPrefixDynamic(text: string): string | null {
  if (text.startsWith('通用限制的字段名「')) return '通用限制的字段名不合法';
  if (text.startsWith('通用限制「')) return '通用限制的值必须是非负整数';
  if (text.startsWith('通用限制必须是')) return '通用限制必须是 JSON 对象';
  if (text.startsWith('未知的模型能力「')) return '未知的模型能力';
  if (text.startsWith('模型类型「')) return '模型类型不支持所选的模型能力；请取消选择后再保存';
  if (text.startsWith('模型类型必须是 ')) return '模型类型不在支持列表中';
  if (text.startsWith('端点名称重复：')) return '端点名称重复';
  if (text.startsWith('端点类型重复：')) return '端点类型重复';
  if (text.startsWith('未知端点类型：')) return '未知端点类型';
  if (/^「.*」模型不支持「/.test(text)) return '模型不支持该端点类型；请改用兼容端点';
  const duplicate = /^与模型 (\d+) 的对外名重复/.exec(text);
  if (duplicate) return `与模型 ${duplicate[1]} 的对外名重复`;
  if (text.startsWith('对外名重复：')) return '对外名重复';
  if (text.startsWith('未知的规则 behavior「')) return '未知的规则 behavior，已使用 classical';
  if (text.startsWith('未知的规则输出格式「')) return '未知的规则输出格式，已使用 text';
  if (text.startsWith('API Key 不能超过 ')) return 'API Key 超过长度限制';
  if (text.startsWith('书源「')) return mapBookSourcePrefixed(text);
  if (text.startsWith('多仓「')) return mapMultiRepoPrefixed(text);
  if (text.startsWith('TVBox 配置「')) return mapTvboxPrefixed(text);
  if (/^有 \d+ 个站点 key 重复/.test(text)) return '有站点 key 重复';
  return null;
}

function mapBookSourcePrefixed(text: string): string | null {
  if (text.includes('最多包含')) {
    const match = /最多包含 (\d+) 个书源/.exec(text);
    return match ? `最多包含 ${match[1]} 个书源` : '书源数量超过上限';
  }
  if (text.includes('必须是书源数组或单个书源对象')) return '书源必须是书源数组或单个书源对象';
  if (text.includes('中找不到书源数组')) return '书源中找不到书源数组';
  if (text.includes('为空')) return '书源内容为空';
  return null;
}

function mapMultiRepoPrefixed(text: string): string | null {
  const match = /^多仓「.*」第 (\d+) 项(.*)$/.exec(text);
  if (!match) return null;
  const rest = match[2] ?? '';
  const trimmed = rest.trim();
  const reasons = [
    '格式无效',
    '缺少 URL',
    'URL 不合法',
    '只支持 http/https',
    'URL 不能包含账号密码',
    '与前面的子源地址重复',
  ];
  if (!reasons.some((item) => trimmed === `${item}，已跳过`)) return null;
  return `多仓第 ${match[1]} 项${rest}`;
}

function mapTvboxPrefixed(text: string): string | null {
  if (text.includes('sites 与 lives 都为空')) {
    return 'TVBox 配置的 sites 与 lives 都为空，客户端加载后不会显示任何内容';
  }
  const field = /\b(spider|jar|logo|wallpaper)\b/.exec(text);
  if (field && text.includes('应为字符串')) return `TVBox 配置的 ${field[1]} 应为字符串`;
  return null;
}
function mapExpressionMessage(text: string): string | null {
  if (!EXPRESSION_PREFIXES.some((prefix) => text.startsWith(prefix))) return null;
  return text.startsWith('试算') ? '表达式试算失败' : '表达式校验失败';
}

function mapKnownMessage(text: string): string | null {
  if (FIXED_MESSAGES.has(text)) return text;
  const proxy = mapProxyMessage(text);
  if (proxy) return proxy;
  const mapped =
    applyRules(text, GENERAL_RULES) ||
    applyRules(text, OPML_RULES) ||
    applyRules(text, BOOK_RULES) ||
    applyRules(text, TVBOX_RULES) ||
    mapPrefixDynamic(text);
  if (mapped) return mapped;
  if (
    /JSON 解析失败|不是合法 JSON|is not valid JSON|Unexpected token|Unexpected end of JSON/i.test(
      text,
    )
  ) {
    return 'JSON 解析失败';
  }
  if (/^有 (\d+) 个站点 key 重复/.test(text)) return '有站点 key 重复';
  return mapExpressionMessage(text);
}

/** 任意校验消息 → 结构化固定文案（含控制字符清洗与长度上限）。 */
export function sanitizeValidationMessage(raw: unknown): string {
  const text = cleanText(raw);
  if (!text) return '';
  const mapped = mapKnownMessage(text) || FALLBACK_MESSAGE;
  return Array.from(mapped).slice(0, MESSAGE_LIMIT).join('').trim();
}
