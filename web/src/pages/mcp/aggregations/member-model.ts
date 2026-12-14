import type { KeyValueRow } from '@/components/common/key-value-editor';
import type { JsonObject } from '@/lib/types';
import { AGG_NAME_MAX, validateAggregationSlug, type AggregationMember } from './aggregation-model';

export const MEMBER_SLUG_MAX = 56;
export const MEMBER_COMMAND_MAX = 512;
export const MEMBER_ARGS_MAX = 50;
const MEMBER_ARG_MAX = 2048;
const MEMBER_ARGS_TOTAL_MAX = 8192;
const MEMBER_URL_MAX = 2048;
export const MEMBER_ENV_MAX = 30;
export const MEMBER_HEADER_MAX = 20;
const MEMBER_VALUE_MAX = 4096;
const MEMBER_TIMEOUT_DEFAULT = 60;
export const MEMBER_TIMEOUT_MIN = 1;
export const MEMBER_TIMEOUT_MAX = 300;

export const MEMBER_TRANSPORTS = [
  { value: 'stdio', label: 'stdio', hint: '本地子进程，通过 stdin/stdout 通信' },
  { value: 'http', label: 'HTTP', hint: 'Streamable HTTP' },
  { value: 'sse', label: 'SSE', hint: 'Server-Sent Events 长连接' },
  { value: 'ws', label: 'WebSocket', hint: 'ws / wss 长连接' },
] as const;

export type MemberTransport = (typeof MEMBER_TRANSPORTS)[number]['value'];

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

function parseArgs(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export interface MemberFormState {
  name: string;
  slug: string;
  transport: MemberTransport;
  transportTouched: boolean;
  command: string;
  argsText: string;
  argsTouched: boolean;
  cwd: string;
  url: string;
  allowPrivate: boolean;
  timeout: string;
  enabled: boolean;
  envRows: KeyValueRow[];
  headerRows: KeyValueRow[];
  envKeys: string[];
  headerKeys: string[];
  envRemoved: string[];
  headerRemoved: string[];
  envReplacing: string[];
  headerReplacing: string[];
}

export function initMemberForm(member: AggregationMember | null): MemberFormState {
  const transport = MEMBER_TRANSPORTS.some((item) => item.value === member?.transport)
    ? (member?.transport as MemberTransport)
    : 'stdio';
  const envKeys = member?.envKeys ?? [];
  const headerKeys = member?.headerKeys ?? [];
  return {
    name: member?.name ?? '',
    slug: member?.slug ?? '',
    transport,
    transportTouched: false,
    command: '',
    argsText: '',
    argsTouched: false,
    cwd: '',
    url: '',
    allowPrivate: Boolean(member?.allowPrivate),
    timeout: String(member?.timeout ?? MEMBER_TIMEOUT_DEFAULT),
    enabled: member ? Boolean(member.enabled) : true,
    envRows: envKeys.map((key) => ({ key, value: '', hasValue: true })),
    headerRows: headerKeys.map((key) => ({ key, value: '', hasValue: true })),
    envKeys,
    headerKeys,
    envRemoved: [],
    headerRemoved: [],
    envReplacing: [],
    headerReplacing: [],
  };
}

export function memberFormSignature(form: MemberFormState): string {
  return JSON.stringify(form);
}

export interface PairBuild {
  pairs: JsonObject[];
  error: string | null;
}

/** 三态载荷：{key}=保持、{key,value}=替换/新增、{key,remove:true}=清除。 */
export function buildPairPayload(
  rows: KeyValueRow[],
  originalKeys: string[],
  removedKeys: string[],
  label: string,
  caseInsensitive: boolean,
): PairBuild {
  const norm = (key: string) => (caseInsensitive ? key.toLowerCase() : key);
  const original = new Set(originalKeys.map(norm));
  const seen = new Set<string>();
  const present = new Set<string>();
  const pairs: JsonObject[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const key = row.key.trim();
    if (!key) {
      if (row.value.trim()) return { pairs: [], error: `${label}第 ${index + 1} 行缺少键名` };
      continue;
    }
    const compareKey = norm(key);
    if (seen.has(compareKey)) return { pairs: [], error: `${label}键名「${key}」重复` };
    seen.add(compareKey);
    present.add(compareKey);
    if (original.has(compareKey) && row.hasValue === true) {
      pairs.push({ key });
      continue;
    }
    if (!original.has(compareKey)) {
      const keyRe = label === '环境变量' ? ENV_KEY_RE : HEADER_KEY_RE;
      if (!keyRe.test(key)) return { pairs: [], error: `${label}键名「${key}」格式不合法` };
    }
    if (!row.value.trim()) return { pairs: [], error: `${label}键名「${key}」的值不能为空` };
    if (row.value.length > MEMBER_VALUE_MAX) {
      return { pairs: [], error: `${label}键名「${key}」的值不能超过 ${MEMBER_VALUE_MAX} 个字符` };
    }
    pairs.push({ key, value: row.value });
  }
  for (const key of removedKeys) {
    if (!present.has(norm(key))) pairs.push({ key, remove: true });
  }
  return { pairs, error: null };
}

/** env/headers 键名不在 3.0 视图回显；未填写时省略字段，避免把已存密钥清空。 */
function hasPairRows(rows: KeyValueRow[]): boolean {
  return rows.some((row) => Boolean(row.key.trim() || row.value.trim()));
}

export interface MemberPayloadResult {
  payload: JsonObject;
  errors: Record<string, string>;
  slugChanged: boolean;
}

function buildStdioPayload(
  form: MemberFormState,
  editing: boolean,
  transportChanged: boolean,
  errors: Record<string, string>,
  payload: JsonObject,
): void {
  const command = form.command.trim();
  if (command) {
    if (command.length > MEMBER_COMMAND_MAX) {
      errors.command = `命令不能超过 ${MEMBER_COMMAND_MAX} 个字符`;
    } else payload.command = command;
  } else if (!editing || transportChanged) {
    errors.command = 'stdio 成员必须填写命令';
  }
  const cwd = form.cwd.trim();
  if (cwd) payload.cwd = cwd;
  if (!form.argsTouched && editing && !transportChanged) return;
  const args = parseArgs(form.argsText);
  if (args.length > MEMBER_ARGS_MAX) {
    errors.args = `参数最多 ${MEMBER_ARGS_MAX} 个`;
  } else if (args.some((arg) => arg.length > MEMBER_ARG_MAX)) {
    errors.args = `每个参数不能超过 ${MEMBER_ARG_MAX} 个字符`;
  } else if (args.reduce((total, arg) => total + arg.length, 0) > MEMBER_ARGS_TOTAL_MAX) {
    errors.args = '参数总长度不能超过 8 KB';
  } else payload.args = args;
}

function buildRemotePayload(
  form: MemberFormState,
  editing: boolean,
  transportChanged: boolean,
  errors: Record<string, string>,
  payload: JsonObject,
): void {
  const url = form.url.trim();
  if (url) {
    if (url.length > MEMBER_URL_MAX) {
      errors.url = `URL 不能超过 ${MEMBER_URL_MAX} 个字符`;
    } else {
      const scheme = form.transport === 'ws' ? /^wss?:/i : /^https?:/i;
      if (!scheme.test(url)) {
        errors.url =
          form.transport === 'ws' ? 'WebSocket 只支持 ws/wss 地址' : 'URL 只支持 http/https';
      } else payload.url = url;
    }
  } else if (!editing || transportChanged) {
    errors.url = '远程成员必须填写 URL';
  }
  payload.allowPrivate = form.allowPrivate;
  const headers = buildPairPayload(
    form.headerRows,
    form.headerKeys,
    form.headerRemoved,
    '请求头',
    true,
  );
  if (headers.error) errors.headers = headers.error;
  else if (!editing || hasPairRows(form.headerRows)) payload.headers = headers.pairs;
}

export function buildMemberPayload(
  form: MemberFormState,
  initial: AggregationMember | null,
): MemberPayloadResult {
  const errors: Record<string, string> = {};
  const payload: JsonObject = {};
  const editing = Boolean(initial);
  const name = form.name.trim();
  if (!name) errors.name = '名称不能为空';
  else if (name.length > AGG_NAME_MAX) errors.name = `名称不能超过 ${AGG_NAME_MAX} 个字符`;
  payload.name = name;
  payload.transport = form.transport;
  payload.enabled = form.enabled;
  const slug = form.slug.trim();
  const slugError = validateAggregationSlug(slug);
  if (slugError) errors.slug = slugError;
  else if (slug) payload.slug = slug;
  const timeout = Number(form.timeout);
  if (!Number.isInteger(timeout) || timeout < MEMBER_TIMEOUT_MIN || timeout > MEMBER_TIMEOUT_MAX) {
    errors.timeout = `调用超时必须是 ${MEMBER_TIMEOUT_MIN}–${MEMBER_TIMEOUT_MAX} 秒`;
  } else payload.timeout = timeout;
  const transportChanged =
    editing && (form.transportTouched || form.transport !== initial?.transport);
  if (form.transport === 'stdio') {
    buildStdioPayload(form, editing, transportChanged, errors, payload);
    const env = buildPairPayload(form.envRows, form.envKeys, form.envRemoved, '环境变量', false);
    if (env.error) errors.env = env.error;
    else if (!editing || hasPairRows(form.envRows)) payload.env = env.pairs;
  } else {
    buildRemotePayload(form, editing, transportChanged, errors, payload);
  }
  return {
    payload,
    errors,
    slugChanged: Boolean(editing && slug && slug !== initial?.slug),
  };
}
