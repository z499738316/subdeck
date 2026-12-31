/**
 * D12：在 mihomo / Clash 代理规则之上生成只读衍生格式。
 *
 * 纯函数模块，不访问网络、不读写数据库；旧 .list 输出不经过这里。
 * 转换矩阵见 01-requirements §5.9；无法等价表达的规则显式跳过并给出原因。
 */
import { normalizeRuleProviderYaml, splitRuleFields } from '../proxy/service.js';
import { normalizeClassicalRuleLine } from '../proxy/rules-normalize.js';
import { renderQuantumultX } from './quantumultx.js';

type RuleItem = {
  line: number;
  type: string;
  payload: string;
  policy: string;
  raw?: string;
  implicit?: boolean;
};

type SkippedItem = {
  line: number;
  type: string;
  reason: string;
  source?: string;
};

type ParseState = { rules: RuleItem[]; skipped: SkippedItem[]; skippedTotal: number };

type RuleFormatStats = {
  format: string;
  converted: number;
  skipped: number;
  total: number;
  strategy?: string;
};

type RuleFormatResult = {
  body: string;
  contentType: string;
  stats: RuleFormatStats;
  skipped: SkippedItem[];
};

type RuleSource = { content: unknown; behavior?: unknown; label?: string };

type CleanDomainResult = { error: string } | { value: string };

type AdGuardState = {
  lines: string[];
  skipped: SkippedItem[];
  skippedTotal: number;
  seen: Set<string>;
  selected: string;
  wants: string;
};

export const RULE_FORMAT_SING_BOX = 'sing-box';
export const RULE_FORMAT_ADGUARD = 'adguard';
export const RULE_FORMAT_QX = 'quantumultx';
export const RULE_FORMAT_MIHOMO_TEXT = 'mihomo-text';
export const RULE_FORMAT_MIHOMO_YAML = 'mihomo-yaml';
export const RULE_FORMAT_IDS = [
  RULE_FORMAT_MIHOMO_TEXT,
  RULE_FORMAT_MIHOMO_YAML,
  RULE_FORMAT_SING_BOX,
  RULE_FORMAT_ADGUARD,
  RULE_FORMAT_QX,
];
export const DEFAULT_ADGUARD_STRATEGY = 'REJECT';
export const MAX_STRATEGY_LENGTH = 80;
export const MAX_SKIPPED_ITEMS = 500;
// eslint-disable-next-line no-control-regex -- 剥离输出文本中的控制字符与行分隔符
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const MAX_TEXT_LENGTH = 120;

export const RULE_FORMAT_INFO = {
  [RULE_FORMAT_MIHOMO_TEXT]: {
    label: 'mihomo 文本',
    short: 'mihomo',
    ext: 'list',
    contentType: 'text/plain; charset=utf-8',
  },
  [RULE_FORMAT_MIHOMO_YAML]: {
    label: 'mihomo YAML',
    short: 'YAML',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
  },
  [RULE_FORMAT_SING_BOX]: {
    label: 'sing-box',
    short: 'sing-box',
    ext: 'sing-box.json',
    contentType: 'application/json; charset=utf-8',
  },
  [RULE_FORMAT_ADGUARD]: {
    label: 'AdGuard DNS',
    short: 'AdGuard',
    ext: 'adguard.txt',
    contentType: 'text/plain; charset=utf-8',
  },
  [RULE_FORMAT_QX]: {
    label: 'Quantumult X',
    short: 'QX',
    ext: 'qx.txt',
    contentType: 'text/plain; charset=utf-8',
  },
};

export function normalizeRuleFormat(value: unknown): string {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  if (raw === RULE_FORMAT_SING_BOX || raw === 'singbox' || raw === 'sing_box') {
    return RULE_FORMAT_SING_BOX;
  }
  if (raw === RULE_FORMAT_ADGUARD || raw === 'adguard-dns' || raw === 'adguarddns') {
    return RULE_FORMAT_ADGUARD;
  }
  if (raw === RULE_FORMAT_MIHOMO_TEXT || raw === 'text' || raw === 'mihomo') {
    return RULE_FORMAT_MIHOMO_TEXT;
  }
  if (raw === RULE_FORMAT_MIHOMO_YAML || raw === 'yaml' || raw === 'clash-yaml') {
    return RULE_FORMAT_MIHOMO_YAML;
  }
  if (
    raw === RULE_FORMAT_QX ||
    raw === 'qx' ||
    raw === 'quantumultx-text' ||
    raw === 'quantumult-x'
  ) {
    return RULE_FORMAT_QX;
  }
  return '';
}

export function normalizeStrategy(value: unknown): string {
  const raw = String(value ?? '')
    .replace(CONTROL_CHARS_RE, '')
    .trim();
  if (!raw) return DEFAULT_ADGUARD_STRATEGY;
  const clipped = raw.slice(0, MAX_STRATEGY_LENGTH).trim();
  if (!clipped) return DEFAULT_ADGUARD_STRATEGY;
  const lower = clipped.toLowerCase();
  if (lower === 'merge' || lower === 'dedupe') return DEFAULT_ADGUARD_STRATEGY;
  return clipped;
}

function sanitizeText(value: unknown, maxLength = MAX_TEXT_LENGTH): string {
  const text = String(value ?? '')
    .replace(CONTROL_CHARS_RE, '')
    .trim();
  if (!text) return '';
  return text.slice(0, maxLength).trim();
}

function makeSkipped(line: number, type: unknown, reason: unknown): SkippedItem {
  return { line, type: sanitizeText(type), reason: sanitizeText(reason) };
}

function withSource(item: SkippedItem, sourceLabel: unknown): SkippedItem {
  return { ...makeSkipped(item.line, item.type, item.reason), source: sanitizeText(sourceLabel) };
}

function skippedRule(rule: RuleItem, reason: unknown, sourceLabel: unknown): SkippedItem {
  return {
    line: rule.line,
    type: sanitizeText(rule.type),
    reason: sanitizeText(reason),
    source: sanitizeText(sourceLabel),
  };
}

function appendBoundedSkipped(items: SkippedItem[], item: SkippedItem): void {
  if (items.length < MAX_SKIPPED_ITEMS) items.push(item);
}

function pushBoundedSkipped(items: SkippedItem[], item: SkippedItem, total: number): number {
  appendBoundedSkipped(items, item);
  return total + 1;
}

function recordSkipped(state: ParseState, item: SkippedItem): void {
  appendBoundedSkipped(state.skipped, item);
  state.skippedTotal += 1;
}

function mergeParsedSkipped(
  output: SkippedItem[],
  parsed: ParseState,
  sourceLabel: unknown,
): number {
  for (const item of parsed.skipped) {
    appendBoundedSkipped(output, withSource(item, sourceLabel));
  }
  return parsed.skippedTotal;
}

const SING_BOX_FIELDS: Record<string, string> = {
  DOMAIN: 'domain',
  'DOMAIN-SUFFIX': 'domain_suffix',
  'DOMAIN-KEYWORD': 'domain_keyword',
  'DOMAIN-REGEX': 'domain_regex',
  'IP-CIDR': 'ip_cidr',
  'IP-CIDR6': 'ip_cidr',
  'SRC-IP-CIDR': 'source_ip_cidr',
  'DST-PORT': 'port',
  'SRC-PORT': 'source_port',
};

const SKIP_REASONS: Record<string, string> = {
  'DOMAIN-KEYWORD': 'AdGuard 无法安全表达关键词规则',
  'DOMAIN-REGEX': 'AdGuard 不支持正则域名规则',
  'IP-CIDR': 'AdGuard 不支持 IP 网段规则',
  'IP-CIDR6': 'AdGuard 不支持 IP 网段规则',
  'SRC-IP-CIDR': 'AdGuard 不支持源 IP 规则',
  'DST-PORT': 'AdGuard 不支持端口规则',
  'SRC-PORT': 'AdGuard 不支持源端口规则',
  GEOIP: 'AdGuard 不支持 GEOIP 规则',
  GEOSITE: 'AdGuard 不支持 GEOSITE 规则',
  'RULE-SET': '规则依赖外部 rule-set，无法内联输出',
  MATCH: 'MATCH/FINAL 是兜底规则，没有可输出的域名',
  FINAL: 'MATCH/FINAL 是兜底规则，没有可输出的域名',
  'PROCESS-NAME': 'AdGuard 不支持进程规则',
  'PROCESS-PATH': 'AdGuard 不支持进程规则',
  'PROCESS-NAME-REGEX': 'AdGuard 不支持进程规则',
  'PROCESS-PATH-REGEX': 'AdGuard 不支持进程规则',
  'IN-NAME': 'AdGuard 不支持入站规则',
  'IN-TYPE': 'AdGuard 不支持入站规则',
  'IN-USER': 'AdGuard 不支持入站规则',
  'IN-PORT': 'AdGuard 不支持入站规则',
  'SUB-RULE': 'AdGuard 不支持子规则',
  'SRC-GEOIP': 'AdGuard 不支持来源地区规则',
  'SRC-IP-ASN': 'AdGuard 不支持 ASN 规则',
  'IP-ASN': 'AdGuard 不支持 ASN 规则',
};

function isLogicRule(type: string): boolean {
  return (
    type === 'AND' ||
    type === 'OR' ||
    type === 'NOT' ||
    type === 'SUB-RULE' ||
    type.startsWith('AND(') ||
    type.startsWith('OR(') ||
    type.startsWith('NOT(')
  );
}

const DOMAIN_SAFE_RE = /^[A-Za-z0-9._-]+$/;

function skipReasonFor(type: string): string {
  return SKIP_REASONS[type] || `AdGuard 不支持 ${sanitizeText(type)} 规则`;
}

function parseDomainRule(trimmed: string, lineNumber: number, state: ParseState) {
  if (/\s/.test(trimmed)) {
    recordSkipped(state, makeSkipped(lineNumber, 'DOMAIN-SUFFIX', '规则集条目包含空白字符'));
    return;
  }
  state.rules.push({
    line: lineNumber,
    type: 'DOMAIN-SUFFIX',
    payload: trimmed,
    policy: '',
    implicit: true,
  });
}

function parseIpCidrRule(trimmed: string, lineNumber: number, { rules }: ParseState) {
  const type = trimmed.includes(':') ? 'IP-CIDR6' : 'IP-CIDR';
  rules.push({ line: lineNumber, type, payload: trimmed, policy: '', implicit: true });
}

function parseClassicalRule(trimmed: string, lineNumber: number, state: ParseState) {
  const { rules } = state;
  // 先做 classical 简写规范化（+.domain/裸域名/裸 IP/CIDR），再按完整规则解析。
  const normalized = normalizeClassicalRuleLine(trimmed);
  const fields = splitRuleFields(normalized);
  const type = String(fields[0] || '').toUpperCase();
  if (!type) return;
  if (isLogicRule(type)) {
    recordSkipped(state, makeSkipped(lineNumber, type, '逻辑规则无法安全转换为静态格式'));
    return;
  }
  if (type === 'MATCH' || type === 'FINAL') {
    rules.push({
      line: lineNumber,
      type,
      payload: '',
      policy: String(fields[1] || ''),
      raw: normalized,
    });
    return;
  }
  if (fields.length < 2) {
    recordSkipped(state, makeSkipped(lineNumber, type, '规则格式不完整，缺少目标值'));
    return;
  }
  rules.push({
    line: lineNumber,
    type,
    payload: String(fields[1] || '').trim(),
    policy: String(fields[2] || '').trim(),
    raw: normalized,
  });
}

/**
 * 解析一份 mihomo 规则集，保留行号。
 * 跳过明细最多保留 MAX_SKIPPED_ITEMS 条，skippedTotal 为完整总数。
 * behavior=domain / ipcidr 是 Clash rule-provider 的两种纯值格式：
 * domain 条目按 DOMAIN-SUFFIX、ipcidr 条目按 IP-CIDR 输出；它们不带策略，
 * 因而在 AdGuard 策略筛选中会被跳过。
 */
export function parseRuleSource(
  content: unknown,
  { behavior = 'classical' }: { behavior?: unknown } = {},
): ParseState {
  const yaml = normalizeRuleProviderYaml(content);
  const source = yaml.converted ? yaml.content : String(content ?? '');
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const rules: RuleItem[] = [];
  const skipped: SkippedItem[] = [];
  const state: ParseState = { rules, skipped, skippedTotal: 0 };

  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    const trimmed = line.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith(';')) return;

    if (behavior === 'domain') {
      parseDomainRule(trimmed, lineNumber, state);
      return;
    }
    if (behavior === 'ipcidr') {
      parseIpCidrRule(trimmed, lineNumber, state);
      return;
    }

    parseClassicalRule(trimmed, lineNumber, state);
  });

  return state;
}

function emptySingBox(): string {
  return '{"version":1,"rules":[]}';
}

function singBoxSkipReason(type: string): string {
  if (type === 'GEOIP') return 'GEOIP 需要外部数据库，未内联转换';
  if (type === 'GEOSITE') return 'GEOSITE 需要外部数据库，未内联转换';
  if (type === 'RULE-SET') return 'RULE-SET 依赖外部规则集，无法内联输出';
  if (type === 'MATCH' || type === 'FINAL') return `${type} 是兜底规则，不是静态规则项`;
  if (type.startsWith('PROCESS-')) return `${type} 进程规则无法在 source rule-set 中表达`;
  if (type === 'SRC-GEOIP' || type === 'SRC-IP-ASN' || type === 'IP-ASN') {
    return `${type} 来源/ASN 规则无法在 source rule-set 中表达`;
  }
  if (type.startsWith('IN-')) return `${type} 入站规则无法在 source rule-set 中表达`;
  return `sing-box source rule-set 不支持 ${type} 规则`;
}

function cleanDomainPayload(type: string, payload: string): CleanDomainResult {
  let value = String(payload ?? '').trim();
  if (!value) return { error: '目标值为空' };
  if (type === 'DOMAIN-SUFFIX') {
    // mihomo 允许 +.example.com 表示包含子域；转换时去掉该前缀。
    value = value.replace(/^\+\./, '');
  }
  if (!value) return { error: '目标值为空' };
  if (/\s/.test(value)) return { error: '目标值包含空白字符' };
  if (type === 'DOMAIN' && /[*+]/.test(value)) {
    return { error: '通配符域名无法用 AdGuard 精确域名规则表达' };
  }
  if (!DOMAIN_SAFE_RE.test(value)) {
    return { error: '目标值包含 AdGuard 过滤语法字符' };
  }
  return { value };
}

function renderSingBox(sources: RuleSource[]): RuleFormatResult {
  const output: Array<Record<string, string[]>> = [];
  const skipped: SkippedItem[] = [];
  const seen = new Set<string>();
  let skippedTotal = 0;
  let converted = 0;

  for (const source of sources) {
    const parsed = parseRuleSource(source.content, { behavior: source.behavior });
    skippedTotal += mergeParsedSkipped(skipped, parsed, source.label || '');
    for (const rule of parsed.rules) {
      const field = SING_BOX_FIELDS[rule.type];
      if (!field) {
        skippedTotal = pushBoundedSkipped(
          skipped,
          skippedRule(rule, singBoxSkipReason(rule.type), source.label || ''),
          skippedTotal,
        );
        continue;
      }
      if (!rule.payload) {
        skippedTotal = pushBoundedSkipped(
          skipped,
          skippedRule(rule, '目标值为空', source.label || ''),
          skippedTotal,
        );
        continue;
      }
      const key = `${field}\u0000${rule.payload}`;
      if (seen.has(key)) continue;
      seen.add(key);
      output.push({ [field]: [rule.payload] });
      converted += 1;
    }
  }

  const body = output.length
    ? `${JSON.stringify({ version: 1, rules: output }, null, 2)}\n`
    : emptySingBox();
  return {
    body,
    contentType: RULE_FORMAT_INFO[RULE_FORMAT_SING_BOX].contentType,
    stats: {
      format: RULE_FORMAT_SING_BOX,
      converted,
      skipped: skippedTotal,
      total: converted + skippedTotal,
    },
    skipped,
  };
}

/** 单条规则转换为 AdGuard 行；返回 1 表示计入 converted，0 表示跳过/去重。 */
function convertAdGuardRule(rule: RuleItem, sourceLabel: string, state: AdGuardState): number {
  const { lines, skipped, seen, selected, wants } = state;
  const addSkipped = (item: SkippedItem) => {
    state.skippedTotal = pushBoundedSkipped(skipped, item, state.skippedTotal);
  };
  if (rule.type !== 'DOMAIN' && rule.type !== 'DOMAIN-SUFFIX') {
    addSkipped(skippedRule(rule, skipReasonFor(rule.type), sourceLabel));
    return 0;
  }
  if (!rule.policy) {
    addSkipped(skippedRule(rule, '规则没有策略，无法按 AdGuard 策略筛选', sourceLabel));
    return 0;
  }
  if (String(rule.policy).toUpperCase() !== wants) {
    const policyName = sanitizeText(rule.policy, MAX_STRATEGY_LENGTH);
    const reason = `策略为 ${policyName}，未纳入所选策略 ${selected}`;
    addSkipped(skippedRule(rule, reason, sourceLabel));
    return 0;
  }
  const cleaned = cleanDomainPayload(rule.type, rule.payload);
  if ('error' in cleaned) {
    addSkipped(skippedRule(rule, cleaned.error, sourceLabel));
    return 0;
  }
  const line = rule.type === 'DOMAIN' ? `|${cleaned.value}^` : `||${cleaned.value}^`;
  if (seen.has(line)) return 0;
  seen.add(line);
  lines.push(line);
  return 1;
}

function renderAdGuard(sources: RuleSource[], strategy: unknown): RuleFormatResult {
  const selected = normalizeStrategy(strategy);
  const lines: string[] = [];
  const skipped: SkippedItem[] = [];
  const seen = new Set<string>();
  let converted = 0;
  const state: AdGuardState = {
    lines,
    skipped,
    skippedTotal: 0,
    seen,
    selected,
    wants: selected.toUpperCase(),
  };

  for (const source of sources) {
    const parsed = parseRuleSource(source.content, { behavior: source.behavior });
    state.skippedTotal += mergeParsedSkipped(skipped, parsed, source.label || '');
    for (const rule of parsed.rules) {
      converted += convertAdGuardRule(rule, source.label || '', state);
    }
  }

  const header = [
    '! Sub-Deck AdGuard DNS filter',
    `! 策略：${selected}`,
    `! 已转换 ${converted} 条 / 跳过 ${state.skippedTotal} 条`,
  ];
  if (!lines.length) {
    header.push('! 没有符合所选策略的域名规则，这是合法的空过滤器');
  }
  const body = `${[...header, ...lines].join('\n')}\n`;
  return {
    body,
    contentType: RULE_FORMAT_INFO[RULE_FORMAT_ADGUARD].contentType,
    stats: {
      format: RULE_FORMAT_ADGUARD,
      converted,
      skipped: state.skippedTotal,
      total: converted + state.skippedTotal,
      strategy: selected,
    },
    skipped,
  };
}

/**
 * 将一组规则来源转换为 sing-box / AdGuard。
 * sources: [{ content, behavior, label? }]；内容按来源顺序处理，去重按最终输出项。
 */
export function convertRuleSources(
  sources: unknown,
  { format, strategy }: { format?: unknown; strategy?: unknown } = {},
): RuleFormatResult {
  const list: RuleSource[] = Array.isArray(sources) ? sources : [];
  const target = normalizeRuleFormat(format);
  if (target === RULE_FORMAT_SING_BOX) return renderSingBox(list);
  if (target === RULE_FORMAT_ADGUARD) return renderAdGuard(list, strategy);
  if (target === RULE_FORMAT_QX) {
    return renderQuantumultX(list, {
      parseRuleSource,
      makeSkipped,
      skippedRule,
      pushBoundedSkipped,
      mergeParsedSkipped,
      sanitizeText,
      contentType: RULE_FORMAT_INFO[RULE_FORMAT_QX].contentType,
    });
  }
  throw new Error(`不支持的规则输出格式：${format}`);
}
