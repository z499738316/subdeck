import net from 'node:net';

/**
 * Nikki / mihomo 代理规则的结构与语义校验。
 *
 * 这里只做静态检查，不执行规则、不访问网络：
 * - classical：每行是 TYPE,payload[,策略][,参数]；
 * - domain：每行只写域名；
 * - ipcidr：每行只写 IP / CIDR。
 *
 * 内容层面的问题统一返回 warning，避免旧资源因为新增校验而无法保存；
 * JSON 结构、字段类型等会破坏导入的问题仍由上层返回 error。
 */

type YamlResult = { detected: boolean; converted: boolean; rules: number; content: string };
type RuleCounter = { count: number; lines: number[] };
type Issues = ReturnType<typeof createIssueCounters>;
type Stats = Record<'lines' | 'rules' | 'comments' | 'blank', number> &
  Record<'duplicates' | 'unknownTypes' | 'invalidPayloads', number>;
type AnalyzeResult = { errors: string[]; warnings: string[]; stats: Stats };
type YamlRuleList = { sawItem: boolean; invalid: boolean; rules: string[] };

const KNOWN_RULE_TYPES = new Set([
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-WILDCARD',
  'DOMAIN-REGEX',
  'GEOSITE',
  'IP-CIDR',
  'IP-CIDR6',
  'IP-SUFFIX',
  'IP-ASN',
  'GEOIP',
  'SRC-GEOIP',
  'SRC-IP-ASN',
  'SRC-IP-CIDR',
  'SRC-IP-SUFFIX',
  'DST-PORT',
  'SRC-PORT',
  'IN-PORT',
  'IN-TYPE',
  'IN-USER',
  'IN-NAME',
  'REMATCH-NAME',
  'PROCESS-PATH',
  'PROCESS-PATH-WILDCARD',
  'PROCESS-PATH-REGEX',
  'PROCESS-NAME',
  'PROCESS-NAME-WILDCARD',
  'PROCESS-NAME-REGEX',
  'UID',
  'NETWORK',
  'DSCP',
  'RULE-SET',
  'AND',
  'OR',
  'NOT',
  'SUB-RULE',
  'MATCH',
  'FINAL',
]);

const DOMAIN_TYPES = new Set(['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD']);
const REGEX_TYPES = new Set(['DOMAIN-REGEX', 'PROCESS-PATH-REGEX', 'PROCESS-NAME-REGEX']);
const IP_TYPES = new Set(['IP-CIDR', 'IP-CIDR6', 'IP-SUFFIX', 'SRC-IP-CIDR', 'SRC-IP-SUFFIX']);
const PORT_TYPES = new Set(['DST-PORT', 'SRC-PORT', 'IN-PORT']);
const MATCH_TYPES = new Set(['MATCH', 'FINAL']);
const LOGIC_TYPES = new Set(['AND', 'OR', 'NOT']);
const PLAIN_TYPES = new Set([
  'GEOSITE',
  'GEOIP',
  'SRC-GEOIP',
  'IN-TYPE',
  'IN-USER',
  'IN-NAME',
  'REMATCH-NAME',
  'PROCESS-PATH',
  'PROCESS-PATH-WILDCARD',
  'PROCESS-NAME',
  'PROCESS-NAME-WILDCARD',
  'RULE-SET',
]);

const EXAMPLE_LIMIT = 3;

/**
 * 解析 YAML 列表项里的标量。
 *
 * rule-provider 的 payload 常见三种写法：
 *   - DOMAIN-SUFFIX,a.example,PROXY
 *   - 'DOMAIN-SUFFIX,a.example,PROXY'
 *   - "DOMAIN-SUFFIX,a.example,PROXY"
 * 单引号内用 '' 表示一个单引号；双引号按 JSON 字符串规则反转义。
 */
function parseYamlRuleScalar(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  if (value.startsWith("'")) {
    const match = value.match(/^'((?:''|[^'])*)'(?:\s*(?:#.*)?)?$/);
    return match ? match[1].replace(/''/g, "'") : '';
  }
  if (value.startsWith('"')) {
    const match = value.match(/^("(?:[^"\\]|\\.)*")(?:\s*(?:#.*)?)?$/);
    if (!match) return '';
    try {
      const parsed: unknown = JSON.parse(match[1]);
      return typeof parsed === 'string' ? parsed : '';
    } catch {
      return '';
    }
  }
  // 无引号时只能去掉空白后的行尾注释；# 紧跟在内容中时仍是内容的一部分。
  return value.replace(/\s+#.*$/, '').trim();
}

function indentOf(line: string): number {
  return line.match(/^\s*/)?.[0].length ?? 0;
}

/** 从某个 `payload:` / `rules:` header 之后提取 YAML 列表项。 */
function extractYamlRuleList(lines: string[], headerIndex: number): YamlRuleList {
  const headerIndent = indentOf(lines[headerIndex]);
  const rules: string[] = [];
  let sawItem = false;
  let invalid = false;
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || trimmed === '---' || trimmed.startsWith('#')) continue;
    const indent = indentOf(line);
    const match = line.match(/^\s*-\s+(.*)$/);
    // YAML 允许 mapping key 下的列表不额外缩进（indentless sequence），
    // 因此列表项只要不在 header 左侧即可；遇到同级的其他键才结束。
    if (match && indent >= headerIndent) {
      sawItem = true;
      const value = parseYamlRuleScalar(match[1]);
      if (value) rules.push(value);
      continue;
    }
    if (indent <= headerIndent) break;
    invalid = true;
    break;
  }
  return { sawItem, invalid, rules };
}

/**
 * 把 Clash / mihomo 的 rule-provider YAML 转换为逐行规则。
 *
 * 支持 `payload:` 与完整配置里的 `rules:`，也支持只有 `- value` 的列表文档。
 * 返回 detected 表示识别到了 YAML 规则结构；converted 表示成功提取出规则。
 * 资源保存、链接导入、公开输出与规则聚合共用这里，避免各处解析不一致。
 */
export function normalizeRuleProviderYaml(content: unknown): YamlResult {
  const source = String(content ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const lines = source.split('\n');
  const headerIndexes: number[] = [];
  for (const [index, line] of lines.entries()) {
    if (/^\s*(?:payload|rules)\s*:\s*(?:#.*)?$/i.test(line)) {
      headerIndexes.push(index);
    }
  }

  if (headerIndexes.length) {
    // 完整配置里可能先出现名为 rules 的 rule-provider，不能看到第一个键
    // 就下结论；逐个候选 header 尝试，直到找到真正的规则列表。
    for (const headerIndex of headerIndexes) {
      const { sawItem, invalid, rules } = extractYamlRuleList(lines, headerIndex);
      if (sawItem && !invalid && rules.length) {
        return {
          detected: true,
          converted: true,
          rules: rules.length,
          content: `${rules.join('\n')}\n`,
        };
      }
    }
    return { detected: true, converted: false, rules: 0, content: source };
  }

  const meaningful = lines.filter((line) => {
    const trimmed = line.trim();
    return trimmed && trimmed !== '---' && !trimmed.startsWith('#');
  });
  if (!meaningful.length || !meaningful.every((line) => /^\s*-\s+/.test(line))) {
    return { detected: false, converted: false, rules: 0, content: source };
  }
  const rules: string[] = [];
  for (const line of meaningful) {
    const match = line.match(/^\s*-\s+(.*)$/);
    const value = match ? parseYamlRuleScalar(match[1]) : '';
    if (value) rules.push(value);
  }
  return {
    detected: true,
    converted: rules.length > 0,
    rules: rules.length,
    content: rules.length ? `${rules.join('\n')}\n` : source,
  };
}

function exampleLineNumbers(numbers: number[]): string {
  const shown = numbers.slice(0, EXAMPLE_LIMIT);
  const suffix = numbers.length > shown.length ? ' 等' : '';
  return `第 ${shown.join('、')} 行${suffix}`;
}

function makeCounter(): RuleCounter {
  return { count: 0, lines: [] };
}

function count(counter: RuleCounter, lineNumber: number): void {
  counter.count += 1;
  if (counter.lines.length < EXAMPLE_LIMIT) counter.lines.push(lineNumber);
}

function warning(counter: RuleCounter, message: string): string {
  if (!counter.count) return '';
  return `${message}（${exampleLineNumbers(counter.lines)}，共 ${counter.count} 行）`;
}

/**
 * 按顶层英文逗号拆分规则字段。
 *
 * AND / OR / NOT / SUB-RULE 的 payload 里会嵌套逗号，直接 split(',') 会把
 * 一条规则拆成多段。这里跟踪括号与引号深度，只拆最外层。
 */
export function splitRuleFields(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let depth = 0;
  let quote = '';
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote) {
      current += char;
      if (char === '\\' && index + 1 < line.length) {
        current += line[index + 1];
        index += 1;
      } else if (char === quote) {
        quote = '';
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === '(' || char === '[') {
      depth += 1;
      current += char;
      continue;
    }
    if (char === ')' || char === ']') {
      depth = Math.max(0, depth - 1);
      current += char;
      continue;
    }
    if (char === ',' && depth === 0) {
      fields.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  fields.push(current.trim());
  return fields;
}

function isBalanced(value: string): boolean {
  let depth = 0;
  for (const char of value) {
    if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function isIpv4Part(value: string): boolean {
  return /^\d{1,3}$/.test(value) && Number(value) <= 255;
}

function isIpSuffix(value: string): boolean {
  if (isIpLike(value)) return true;
  const parts = value.split('.');
  return parts.length > 0 && parts.length <= 4 && parts.every(isIpv4Part);
}

function isIpLike(value: string): boolean {
  if (value.includes('/')) {
    const [address, prefix, ...rest] = value.split('/');
    if (rest.length || !prefix || !/^\d{1,3}$/.test(prefix)) return false;
    const family = net.isIP(address);
    if (!family) return false;
    const max = family === 6 ? 128 : 32;
    return Number(prefix) <= max;
  }
  return net.isIP(value) > 0;
}

function isPort(value: string): boolean {
  const match = value.match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
  if (!match) return false;
  const start = Number(match[1]);
  const end = match[2] === undefined ? start : Number(match[2]);
  return start >= 1 && end <= 65535 && start <= end;
}

function isDomain(value: string, { wildcard = false }: { wildcard?: boolean } = {}): boolean {
  let domain = value.trim();
  if (!domain || /[\s,/]/.test(domain) || domain.includes('://')) return false;
  domain = domain.replace(/^[+*]\./, '');
  if (!domain) return false;
  if (!wildcard && /[*?]/.test(domain)) return false;
  return true;
}

function isRegex(value: string): boolean {
  try {
    // Java 与 JavaScript 的正则语法不完全一致；这里只作为启发式提示，
    // 编译失败时返回 warning，而不是拒绝保存。
    new RegExp(value);
    return true;
  } catch {
    return false;
  }
}

function isPlainPayload(value: string): boolean {
  // 进程名/路径、规则集名称可能包含空格，这里只拒绝空值和逗号，
  // 避免把合法的 Windows 路径或带空格的应用名误报为格式错误。
  return Boolean(value) && !value.includes(',');
}

function isValidPayload(type: string, value: string): boolean {
  if (DOMAIN_TYPES.has(type)) {
    return isDomain(value, { wildcard: type === 'DOMAIN-WILDCARD' || type === 'DOMAIN-KEYWORD' });
  }
  if (REGEX_TYPES.has(type)) return isRegex(value);
  if (IP_TYPES.has(type)) {
    return type === 'IP-SUFFIX' || type === 'SRC-IP-SUFFIX' ? isIpSuffix(value) : isIpLike(value);
  }
  if (PORT_TYPES.has(type)) return isPort(value);
  if (LOGIC_TYPES.has(type))
    return value.startsWith('(') && value.endsWith(')') && isBalanced(value);
  if (type === 'SUB-RULE') {
    return isPlainPayload(value) || (value.startsWith('(') && isBalanced(value));
  }
  if (type === 'IP-ASN' || type === 'SRC-IP-ASN') return /^(?:AS)?\d+$/i.test(value);
  if (type === 'UID') return /^\d+(?:-\d+)?$/.test(value);
  if (type === 'NETWORK') return /^(?:tcp|udp)$/i.test(value);
  if (type === 'DSCP') return /^\d{1,2}$/.test(value) && Number(value) <= 63;
  if (PLAIN_TYPES.has(type)) return isPlainPayload(value);
  return true;
}

function analyzeClassicalLine(fields: string[], issues: Issues, lineNumber: number): void {
  if (fields.length < 2) {
    count(issues.missingComma, lineNumber);
    return;
  }
  const type = fields[0].toUpperCase();
  if (!type) {
    count(issues.missingType, lineNumber);
    return;
  }
  if (!KNOWN_RULE_TYPES.has(type)) {
    count(issues.unknownType, lineNumber);
    return;
  }
  if (fields[0] !== type) count(issues.lowercaseType, lineNumber);

  if (MATCH_TYPES.has(type)) {
    if (!fields[1]) count(issues.missingPolicy, lineNumber);
    if (fields.length > 2) count(issues.extraFields, lineNumber);
    return;
  }

  const payload = fields[1];
  if (!payload) {
    count(issues.invalidPayload, lineNumber);
  } else if (!isValidPayload(type, payload)) {
    count(issues.invalidPayload, lineNumber);
  }

  // 两字段写法在 rule-provider 的 classical payload 中合法：策略由
  // RULE-SET 引用处提供，因此只在显式写了空策略时提示。
  if (fields.length >= 3 && !fields[2]) {
    count(issues.missingPolicy, lineNumber);
  }
  if (fields.length > 3 && fields.slice(3).some((field) => !field)) {
    count(issues.emptyOption, lineNumber);
  }
}

function analyzeDomainLine(line: string, issues: Issues, lineNumber: number): void {
  const fields = splitRuleFields(line);
  if (fields.length > 1) {
    count(issues.commaPayload, lineNumber);
    return;
  }
  if (!isDomain(line, { wildcard: true })) {
    count(issues.invalidPayload, lineNumber);
  }
}

function analyzeIpCidrLine(line: string, issues: Issues, lineNumber: number): void {
  const fields = splitRuleFields(line);
  if (fields.length > 1) {
    count(issues.commaPayload, lineNumber);
    return;
  }
  if (!isIpLike(line) && !isIpSuffix(line)) {
    count(issues.invalidPayload, lineNumber);
  }
}

function createIssueCounters() {
  return {
    missingComma: makeCounter(),
    missingType: makeCounter(),
    unknownType: makeCounter(),
    lowercaseType: makeCounter(),
    invalidPayload: makeCounter(),
    missingPolicy: makeCounter(),
    extraFields: makeCounter(),
    emptyOption: makeCounter(),
    commaPayload: makeCounter(),
    legacyComment: makeCounter(),
    yamlSyntax: makeCounter(),
    duplicate: makeCounter(),
  };
}

function scanProxyRuleLines(lines: string[], behavior: unknown, stats: Stats, issues: Issues) {
  const seenRules = new Map<string, number>();
  for (const [index, raw] of lines.entries()) {
    const lineNumber = index + 1;
    const line = raw.trim();
    if (!line) {
      stats.blank += 1;
      continue;
    }
    if (line.startsWith('#')) {
      stats.comments += 1;
      continue;
    }
    if (line.startsWith('//') || line.startsWith(';')) {
      count(issues.legacyComment, lineNumber);
      continue;
    }
    if (/^(?:payload|rules)\s*:/i.test(line) || /^-\s+/.test(line)) {
      count(issues.yamlSyntax, lineNumber);
      continue;
    }

    stats.rules += 1;
    if (behavior === 'domain') analyzeDomainLine(line, issues, lineNumber);
    else if (behavior === 'ipcidr') analyzeIpCidrLine(line, issues, lineNumber);
    else analyzeClassicalLine(splitRuleFields(line), issues, lineNumber);

    const key = line.replace(/\s+/g, ' ');
    if (seenRules.has(key)) count(issues.duplicate, lineNumber);
    else seenRules.set(key, lineNumber);
  }
}

function collectParseWarnings(issues: Issues, behavior: unknown): string[] {
  const warnings = [];
  if (issues.unknownType.count) {
    warnings.push(
      warning(
        issues.unknownType,
        `有规则行使用了未识别的规则类型（已知 ${KNOWN_RULE_TYPES.size} 种 mihomo 规则）`,
      ),
    );
  }
  if (issues.lowercaseType.count) {
    warnings.push(warning(issues.lowercaseType, '有规则类型不是大写，mihomo 通常按大写识别'));
  }
  if (issues.invalidPayload.count) {
    warnings.push(
      warning(
        issues.invalidPayload,
        behavior === 'domain'
          ? '有域名规则的格式不正确（应为纯域名）'
          : behavior === 'ipcidr'
            ? '有 IP 规则不是合法的 IP / CIDR'
            : '有规则行的 payload 格式不正确',
      ),
    );
  }
  if (issues.commaPayload.count) {
    warnings.push(
      warning(
        issues.commaPayload,
        behavior === 'domain'
          ? '有 domain 规则包含英文逗号；domain 规则集应每行只写一个域名'
          : '有 ipcidr 规则包含英文逗号；ipcidr 规则集应每行只写 IP / CIDR',
      ),
    );
  }
  return warnings;
}

function collectPolicyWarnings(issues: Issues): string[] {
  const warnings = [];
  if (issues.missingPolicy.count) {
    warnings.push(
      warning(issues.missingPolicy, '有规则行缺少策略名（rule-provider 两字段写法可忽略）'),
    );
  }
  if (issues.extraFields.count) {
    warnings.push(warning(issues.extraFields, '有 MATCH 规则包含多余字段'));
  }
  if (issues.emptyOption.count) {
    warnings.push(warning(issues.emptyOption, '有规则行的附加参数为空'));
  }
  if (issues.duplicate.count) {
    warnings.push(warning(issues.duplicate, '有完全重复的规则行'));
  }
  return warnings;
}

function collectProxyWarnings(
  issues: Issues,
  behavior: unknown,
  format: unknown,
  source: string,
): string[] {
  const warnings = [];
  const commentWarning = warning(
    issues.legacyComment,
    '有规则行使用 // 或 ; 注释，建议改用 # 注释',
  );
  if (commentWarning) warnings.push(commentWarning);
  const yamlWarning = warning(
    issues.yamlSyntax,
    '有规则行是 payload: / rules: 或 YAML 列表写法，应改为逐行规则',
  );
  if (yamlWarning) warnings.push(yamlWarning);
  if (issues.missingComma.count) {
    warnings.push(
      warning(issues.missingComma, '有规则行不是完整的 classical 规则（缺少英文逗号）'),
    );
  }
  if (issues.missingType.count) {
    warnings.push(warning(issues.missingType, '有规则行缺少规则类型'));
  }
  warnings.push(...collectParseWarnings(issues, behavior));
  warnings.push(...collectPolicyWarnings(issues));
  if (format === 'yaml' && /^\s*(?:payload\s*:|-\s+)/im.test(source)) {
    warnings.push('内容包含 YAML 结构；规则集内容应逐行填写，由系统按 format 转换输出');
  }
  return warnings;
}

/**
 * 分析代理规则内容。
 */
export function analyzeProxyRules(
  content: unknown,
  { behavior = 'classical', format = 'text' }: { behavior?: unknown; format?: unknown } = {},
): AnalyzeResult {
  const errors: string[] = [];
  const source = String(content ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const lines = source ? source.split('\n') : [];
  const stats: Stats = {
    lines: lines.length,
    rules: 0,
    comments: 0,
    blank: 0,
    duplicates: 0,
    unknownTypes: 0,
    invalidPayloads: 0,
  };

  const issues = createIssueCounters();
  scanProxyRuleLines(lines, behavior, stats, issues);

  stats.unknownTypes = issues.unknownType.count;
  stats.invalidPayloads = issues.invalidPayload.count + issues.commaPayload.count;
  stats.duplicates = issues.duplicate.count;

  const warnings = collectProxyWarnings(issues, behavior, format, source);
  return { errors, warnings, stats };
}
