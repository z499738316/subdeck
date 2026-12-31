/*
 * Quantumult X 远程过滤列表渲染（只读衍生格式，纯函数，不访问网络/数据库）。
 * 行格式固定 `<qx-type>,<payload>`（不含策略；策略由模板 [filter_remote] 的
 * force-policy/policy 指定）。类型映射：
 *   DOMAIN→host、DOMAIN-SUFFIX→host-suffix、DOMAIN-KEYWORD→host-keyword、
 *   IP-CIDR→ip-cidr、IP-CIDR6→ip6-cidr；其它类型跳过并记录原因。
 * 跳过明细沿用 500 条上限 + skippedTotal；输出清洗控制字符，payload 需通过受限校验。
 */
import { parseIpv4, parseIpv6 } from '../../shared/net-guard.js';

export interface QxRuleItem {
  line: number;
  type: string;
  payload: string;
  policy: string;
  raw?: string;
  implicit?: boolean;
}

export interface QxSkippedItem {
  line: number;
  type: string;
  reason: string;
  source?: string;
}

export interface QxParseState {
  rules: QxRuleItem[];
  skipped: QxSkippedItem[];
  skippedTotal: number;
}

export interface QxSource {
  content: unknown;
  behavior?: unknown;
  label?: string;
}

export interface QxRenderDeps {
  parseRuleSource(content: unknown, options: { behavior?: unknown }): QxParseState;
  makeSkipped(line: number, type: unknown, reason: unknown): QxSkippedItem;
  skippedRule(rule: QxRuleItem, reason: unknown, sourceLabel: unknown): QxSkippedItem;
  pushBoundedSkipped(items: QxSkippedItem[], item: QxSkippedItem, total: number): number;
  mergeParsedSkipped(output: QxSkippedItem[], parsed: QxParseState, sourceLabel: unknown): number;
  sanitizeText(value: unknown, maxLength?: number): string;
  contentType: string;
}

export interface QxRenderResult {
  body: string;
  contentType: string;
  stats: { format: string; converted: number; skipped: number; total: number };
  skipped: QxSkippedItem[];
}

export const QX_TYPE_MAP: Readonly<Record<string, string>> = Object.freeze({
  DOMAIN: 'host',
  'DOMAIN-SUFFIX': 'host-suffix',
  'DOMAIN-KEYWORD': 'host-keyword',
  'IP-CIDR': 'ip-cidr',
  'IP-CIDR6': 'ip6-cidr',
});

// eslint-disable-next-line no-control-regex -- 拒绝含控制字符的 payload
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const HOST_SAFE = /^[A-Za-z0-9._-]+$/;
const IP_PREFIX = /^\d{1,3}$/;

function qxSkipReason(type: string): string {
  if (type === 'DOMAIN-WILDCARD') return 'Quantumult X 不支持通配符域名规则';
  if (type === 'DOMAIN-REGEX') return 'Quantumult X 不支持正则域名规则';
  if (type === 'GEOIP') return 'Quantumult X 规则列表不支持 GEOIP 规则';
  if (type === 'GEOSITE') return 'Quantumult X 规则列表不支持 GEOSITE 规则';
  if (type === 'RULE-SET') return 'RULE-SET 依赖外部规则集，无法内联输出';
  if (type === 'MATCH' || type === 'FINAL') return `${type} 是兜底规则，没有可导出的目标`;
  if (type.startsWith('PROCESS-')) return `${type} 进程规则无法在过滤列表中表达`;
  if (
    type.startsWith('SRC-') ||
    type.startsWith('IN-') ||
    type === 'DST-PORT' ||
    type === 'SRC-PORT'
  ) {
    return `${type} 源地址/入站/端口规则无法在过滤列表中表达`;
  }
  return `Quantumult X 不支持 ${type} 规则`;
}

function validIpPayload(qxType: string, payload: string): boolean {
  const slash = payload.indexOf('/');
  const address = slash >= 0 ? payload.slice(0, slash) : payload;
  const prefix = slash >= 0 ? payload.slice(slash + 1) : '';
  if (slash >= 0) {
    if (!IP_PREFIX.test(prefix) || payload.indexOf('/', slash + 1) >= 0) return false;
    if (Number(prefix) > 128) return false;
  }
  if (qxType === 'ip-cidr') {
    if (!parseIpv4(address)) return false;
    return slash < 0 || Number(prefix) <= 32;
  }
  if (!parseIpv6(address)) return false;
  return slash < 0 || Number(prefix) <= 128;
}

function cleanHostPayload(type: string, payload: string): string | null {
  let value = String(payload ?? '').trim();
  if (type === 'DOMAIN-SUFFIX') value = value.replace(/^\+\./, '');
  if (!value || CONTROL_CHARS.test(value) || !HOST_SAFE.test(value)) return null;
  return value;
}

/** 校验并映射单条规则；返回 null 表示跳过（原因由调用方记录）。 */
function convertRule(rule: QxRuleItem): { line: string } | { skip: string } {
  const qxType = QX_TYPE_MAP[rule.type];
  if (!qxType) return { skip: qxSkipReason(rule.type) };
  if (!rule.payload) return { skip: '目标值为空' };
  if (/[\s,]/.test(rule.payload) || CONTROL_CHARS.test(rule.payload)) {
    return { skip: '目标值包含不允许的字符' };
  }
  if (qxType === 'ip-cidr' || qxType === 'ip6-cidr') {
    if (!validIpPayload(qxType, rule.payload)) return { skip: '目标值不是合法的 IP/CIDR' };
    return { line: `${qxType},${rule.payload}` };
  }
  const host = cleanHostPayload(rule.type, rule.payload);
  if (!host) return { skip: '目标值不是合法的域名' };
  return { line: `${qxType},${host}` };
}

function qxHeader(deps: QxRenderDeps, sourceLabels: string[], converted: number): string {
  const labels = sourceLabels
    .map((label) => deps.sanitizeText(label))
    .filter(Boolean)
    .join('、');
  return [
    '# Sub-Deck Quantumult X 规则',
    `# 规则来源：${labels || '—'}`,
    `# 规则数量：${converted}`,
    '',
  ].join('\n');
}

export function renderQuantumultX(sources: unknown, deps: QxRenderDeps): QxRenderResult {
  const list: QxSource[] = Array.isArray(sources) ? (sources as QxSource[]) : [];
  const lines: string[] = [];
  const skipped: QxSkippedItem[] = [];
  const seen = new Set<string>();
  const labels: string[] = [];
  let skippedTotal = 0;
  let converted = 0;

  for (const source of list) {
    labels.push(String(source.label ?? ''));
    const parsed = deps.parseRuleSource(source.content, { behavior: source.behavior });
    skippedTotal += deps.mergeParsedSkipped(skipped, parsed, source.label || '');
    for (const rule of parsed.rules) {
      const convertedRule = convertRule(rule);
      if ('skip' in convertedRule) {
        skippedTotal = deps.pushBoundedSkipped(
          skipped,
          deps.skippedRule(rule, convertedRule.skip, source.label || ''),
          skippedTotal,
        );
        continue;
      }
      if (seen.has(convertedRule.line)) continue;
      seen.add(convertedRule.line);
      lines.push(convertedRule.line);
      converted += 1;
    }
  }

  const header = qxHeader(deps, labels, converted);
  const body = `${header}${lines.length ? `${lines.join('\n')}\n` : ''}`;
  return {
    body,
    contentType: deps.contentType,
    stats: {
      format: 'quantumultx',
      converted,
      skipped: skippedTotal,
      total: converted + skippedTotal,
    },
    skipped,
  };
}
