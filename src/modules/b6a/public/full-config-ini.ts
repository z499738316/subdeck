/*
 * 完整配置合并 · INI 分段注入（Loon / Surge / Quantumult X / Shadowrocket 共用）：
 * 只把注入节点行追加到目标段末尾；模板其它段/注释/行逐字保留（统一 CRLF→LF）。
 * 模板无目标段时在末尾补建；同名节点保留模板静态行（注入跳过）；节点行清洗控制字符防注入。
 */

export class FullConfigMergeError extends Error {
  constructor() {
    super('full_config_unavailable');
    this.name = 'FullConfigMergeError';
  }
}

export interface IniNodeLine {
  name: string;
  line: string;
}

// eslint-disable-next-line no-control-regex -- 拒绝/剥离控制字符防配置注入
const ANY_CONTROL = /[\u0000-\u001f\u007f]/g;
// eslint-disable-next-line no-control-regex -- 模板不允许除换行/制表外的控制字符
const TEMPLATE_BAD_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SECTION_HEADER = /^\[([^\]\r\n]+)\]$/;
const QX_TAG = /(?:^|,\s*)tag=([^,]+)/;

export function sanitizeNodeText(value: unknown): string {
  return String(value ?? '')
    .replace(ANY_CONTROL, ' ')
    .trim();
}

export function qxNodeName(line: string): string {
  const match = QX_TAG.exec(line);
  return match ? sanitizeNodeText(match[1]) : '';
}

function isCommentLine(trimmed: string): boolean {
  return trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith(';');
}

function isSectionLine(trimmed: string): boolean {
  return SECTION_HEADER.test(trimmed);
}

/** 模板 INI 基础校验：非空、无非法控制字符、至少一个 [Section] 段头。 */
export function normalizeIniTemplate(template: unknown): string[] {
  const text = String(template ?? '').replace(/\r\n?/g, '\n');
  if (!text.trim()) throw new FullConfigMergeError();
  if (TEMPLATE_BAD_CONTROL.test(text)) throw new FullConfigMergeError();
  const lines = text.split('\n');
  if (!lines.some((line) => SECTION_HEADER.test(line.trim()))) throw new FullConfigMergeError();
  return lines;
}

function splitTemplateLines(lines: string[]): string[] {
  // 保留模板其余行内容；去掉末尾多余的单个空元素，输出时统一补一个换行。
  const copy = [...lines];
  if (copy.length && copy[copy.length - 1] === '') copy.pop();
  return copy;
}

function templateSectionNames(sectionLines: string[], sectionName: string): Set<string> {
  const names = new Set<string>();
  for (const raw of sectionLines) {
    const line = raw.trim();
    if (!line || isCommentLine(line) || isSectionLine(line)) continue;
    if (sectionName === 'server_local') {
      names.add(qxNodeName(line) || line);
      continue;
    }
    if (!line.includes('=')) continue;
    names.add(line.split('=')[0].trim());
  }
  return names;
}

function cleanInjectedLine(entry: IniNodeLine): IniNodeLine | null {
  const line = sanitizeNodeText(entry.line);
  const name = sanitizeNodeText(entry.name);
  if (!line || !name || line.includes('\n') || line.includes('\r')) return null;
  if (isSectionLine(line) || isCommentLine(line)) return null;
  if (!line.includes('=')) return null;
  return { name, line };
}

function pickInjected(
  injected: IniNodeLine[],
  sectionName: string,
  sectionLines: string[],
): IniNodeLine[] {
  const seen = templateSectionNames(sectionLines, sectionName);
  const picked: IniNodeLine[] = [];
  for (const entry of injected) {
    const clean = cleanInjectedLine(entry);
    if (!clean) continue;
    const key = sectionName === 'server_local' ? qxNodeName(clean.line) || clean.line : clean.name;
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push({ name: key, line: clean.line });
  }
  return picked;
}

function mergeIntoExisting(
  lines: string[],
  headerIndex: number,
  nextHeaderIndex: number,
  picked: IniNodeLine[],
): string {
  let insertAt = nextHeaderIndex;
  while (insertAt > headerIndex + 1 && lines[insertAt - 1].trim() === '') insertAt -= 1;
  lines.splice(insertAt, 0, ...picked.map((item) => item.line));
  return `${lines.join('\n')}\n`;
}

function appendSection(lines: string[], sectionName: string, picked: IniNodeLine[]): string {
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  const added = [`[${sectionName}]`, ...picked.map((item) => item.line)];
  return `${[...lines, ...added].join('\n')}\n`;
}

/**
 * 把节点行注入模板的指定 INI 段：模板静态同名行优先，注入行按顺序追加；
 * 无目标段时在末尾补建；模板其它内容原样保留。
 */
export function mergeIniSection(
  template: unknown,
  sectionName: string,
  injected: IniNodeLine[],
): string {
  const lines = splitTemplateLines(normalizeIniTemplate(template));
  let headerIndex = -1;
  let nextHeaderIndex = lines.length;
  for (let index = 0; index < lines.length; index += 1) {
    const match = SECTION_HEADER.exec(lines[index].trim());
    if (!match) continue;
    if (headerIndex >= 0) {
      nextHeaderIndex = index;
      break;
    }
    if (match[1].trim() === sectionName) headerIndex = index;
  }
  const sectionLines = headerIndex >= 0 ? lines.slice(headerIndex + 1, nextHeaderIndex) : [];
  const picked = pickInjected(injected, sectionName, sectionLines);
  if (!picked.length) return `${lines.join('\n')}\n`;
  if (headerIndex < 0) return appendSection(lines, sectionName, picked);
  return mergeIntoExisting(lines, headerIndex, nextHeaderIndex, picked);
}

/** 解析引擎输出的节点行（Loon / Surge / Quantumult X）：清洗控制字符、跳过注释/段头。 */
export function collectIniNodeLines(
  engineOutput: unknown,
  client: 'loon' | 'surge' | 'quantumultx',
): IniNodeLine[] {
  const text = String(engineOutput ?? '').replace(/\r\n?/g, '\n');
  const result: IniNodeLine[] = [];
  for (const raw of text.split('\n')) {
    const line = sanitizeNodeText(raw);
    if (!line || isCommentLine(line) || isSectionLine(line)) continue;
    if (!line.includes('=')) continue;
    let name: string;
    if (client === 'quantumultx') {
      name = qxNodeName(line) || line;
    } else {
      name = line.split('=')[0].trim();
    }
    if (!name) continue;
    result.push({ name, line });
  }
  return result;
}
