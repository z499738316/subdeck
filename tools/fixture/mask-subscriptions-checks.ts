// tvbox_cache / 订阅 / 体检 / 节假日相关表的脱敏。
import { sha1Hex } from './crypto.ts';
import { mapHash, sanitizeHost } from './deterministic.ts';
import { sanitizeJsonText } from './json-sanitize.ts';
import { mapKnownNameColumn, mapNameColumn, newOutput, setColumn } from './mask-helpers.ts';
import type { MaskHelperContext } from './mask-helpers.ts';
import { sanitizeTvboxJson, tvboxSignature } from './mask-content.ts';
import { normalizeContentType } from './content-type.ts';

const HOLIDAY_ALLOWED_HOSTS = new Set([
  'cdn.jsdelivr.net',
  'fastly.jsdelivr.net',
  'raw.githubusercontent.com',
  'timor.tech',
]);

interface SubscriptionChecksConsistency {
  mapKnownName(value: unknown, seed?: string): string;
  subscriptionName(name: unknown): string;
  subscriptionToken(name: unknown): string;
  bookRunId(value: unknown): string;
  tvRunId(value: unknown): string;
  targetHash(resourceId: unknown, originalHash: unknown): string;
}

interface SubscriptionChecksContext extends MaskHelperContext {
  consistency: SubscriptionChecksConsistency;
  bumpClass(name: string, count?: number): void;
  note(table: string, message: string): void;
  allowedClear(name: string): void;
}

export function maskTvboxCache(row: Record<string, unknown>, ctx: SubscriptionChecksContext) {
  const out = newOutput();
  const raw = String(row.content ?? '');
  const result = sanitizeTvboxJson(raw, `tvbox-cache:${row.resource_id}`, ctx);
  setColumn(row, out, 'content', result.value, result.parsed ? 'M/S' : 'C');
  if (!result.parsed) {
    ctx.note('tvbox_cache', 'content 解析失败，已替换为最小 JSON');
    ctx.allowedClear('tvbox_cache.content');
  }
  setColumn(row, out, 'signature', tvboxSignature(result.value), 'R');
  if (row.last_error) {
    setColumn(row, out, 'last_error', '', 'C');
    ctx.allowedClear('tvbox_cache.last_error');
  }
  return out;
}

export function maskSubscriptionContentCache(
  row: Record<string, unknown>,
  ctx: SubscriptionChecksContext,
) {
  const out = newOutput();
  if (row.content) {
    // 订阅正文可能含节点凭据；夹具只保留「该格式有快照」这一事实，正文清空。
    setColumn(row, out, 'content', '', 'C');
    ctx.allowedClear('subscription_content_cache.content');
  }
  setColumn(
    row,
    out,
    'signature',
    sha1Hex(`fixture-subscription-content-cache:${row.aggregate_id}:${row.format_id}`),
    'R',
  );
  if (row.last_error) {
    setColumn(row, out, 'last_error', '', 'C');
    ctx.allowedClear('subscription_content_cache.last_error');
  }
  return out;
}

export function maskSubscriptionState(
  row: Record<string, unknown>,
  ctx: SubscriptionChecksContext,
) {
  const out = newOutput();
  const original = String(row.name ?? '');
  setColumn(row, out, 'name', ctx.consistency.subscriptionName(original), 'M');
  return out;
}

export function maskSubscriptionAccessToken(
  row: Record<string, unknown>,
  ctx: SubscriptionChecksContext,
) {
  const out = newOutput();
  const original = String(row.name ?? '');
  setColumn(row, out, 'name', ctx.consistency.subscriptionName(original), 'M');
  if (row.secret_encrypted) {
    // 与隐藏聚合 access_token 使用同一份明文 token，保证公开链接一致。
    const token = ctx.consistency.subscriptionToken(original);
    ctx.bumpClass('v1_ciphertext');
    setColumn(row, out, 'secret_encrypted', ctx.encrypt(token), 'E');
  }
  return out;
}

export function maskSubscriptionCheck(
  row: Record<string, unknown>,
  ctx: SubscriptionChecksContext,
) {
  const out = newOutput();
  const name = String(row.subscription_name ?? '');
  setColumn(row, out, 'subscription_name', ctx.consistency.subscriptionName(name), 'M');
  mapNameColumn(row, out, 'display_name', `subscription-display:${row.id}`, ctx);
  if (row.host) {
    ctx.bumpClass('host');
    setColumn(row, out, 'host', sanitizeHost(row.host, `subscription-check:${row.id}`), 'M');
  }
  if (row.config_signature)
    setColumn(row, out, 'config_signature', sha1Hex(`subscription:${row.id}`), 'R');
  if (row.content_type !== undefined && row.content_type !== null) {
    setColumn(row, out, 'content_type', normalizeContentType(row.content_type), 'S');
  }
  return out;
}

export function maskBookSourceCheck(row: Record<string, unknown>, ctx: SubscriptionChecksContext) {
  const out = newOutput();
  if (row.run_id) setColumn(row, out, 'run_id', ctx.consistency.bookRunId(row.run_id), 'M');
  if (row.source_hash) {
    ctx.bumpClass('hash');
    setColumn(
      row,
      out,
      'source_hash',
      mapHash(`book-source:${row.id}`, (row.source_hash as string).length),
      'R',
    );
  }
  mapKnownNameColumn(row, out, 'source_name', `book-source-name:${row.id}`, ctx);
  mapKnownNameColumn(row, out, 'source_group', `book-source-group:${row.id}`, ctx);
  if (row.host) {
    ctx.bumpClass('host');
    setColumn(row, out, 'host', sanitizeHost(row.host, `book-source-host:${row.id}`), 'M');
  }
  if (row.l2_host) {
    ctx.bumpClass('host');
    setColumn(row, out, 'l2_host', sanitizeHost(row.l2_host, `book-source-l2:${row.id}`), 'M');
  }
  return out;
}

export function maskBookSourceCheckRun(
  row: Record<string, unknown>,
  ctx: SubscriptionChecksContext,
) {
  const out = newOutput();
  if (row.run_id) setColumn(row, out, 'run_id', ctx.consistency.bookRunId(row.run_id), 'M');
  setColumn(
    row,
    out,
    'scope_names',
    mapJsonNames(
      row.scope_names,
      `book-run-scope:${row.run_id}`,
      ctx,
      'book_source_check_runs.scope_names',
    ),
    'M',
  );
  setColumn(
    row,
    out,
    'skipped_resources',
    mapJsonNames(
      row.skipped_resources,
      `book-run-skip:${row.run_id}`,
      ctx,
      'book_source_check_runs.skipped_resources',
    ),
    'M',
  );
  return out;
}

function mapJsonNames(
  raw: unknown,
  seed: string,
  ctx: SubscriptionChecksContext,
  columnKey: string,
) {
  const text = String(raw ?? '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed)) {
    ctx.note(columnKey.split('.')[0], `${columnKey.split('.')[1]} 解析失败，已清空并计数`);
    ctx.allowedClear(columnKey);
    return '[]';
  }
  return JSON.stringify(
    parsed.map((item: Record<string, unknown> | string, index: number) => {
      if (typeof item === 'string') return ctx.consistency.mapKnownName(item, `${seed}:${index}`);
      if (item && typeof item === 'object' && typeof item.name === 'string') {
        return { ...item, name: ctx.consistency.mapKnownName(item.name, `${seed}:${index}`) };
      }
      return item;
    }),
  );
}

export function maskTvboxCheck(row: Record<string, unknown>, ctx: SubscriptionChecksContext) {
  const out = newOutput();
  if (row.run_id) setColumn(row, out, 'run_id', ctx.consistency.tvRunId(row.run_id), 'M');
  mapKnownNameColumn(row, out, 'resource_name', `tvbox-resource-name:${row.id}`, ctx);
  if (row.target_hash) {
    ctx.bumpClass('hash');
    setColumn(
      row,
      out,
      'target_hash',
      ctx.consistency.targetHash(row.resource_id, row.target_hash),
      'R',
    );
  }
  mapKnownNameColumn(row, out, 'target_name', `tvbox-target-name:${row.id}`, ctx);
  if (row.host) {
    ctx.bumpClass('host');
    setColumn(row, out, 'host', sanitizeHost(row.host, `tvbox-check-host:${row.id}`), 'M');
  }
  return out;
}

export function maskTvboxCheckRun(row: Record<string, unknown>, ctx: SubscriptionChecksContext) {
  const out = newOutput();
  if (row.run_id) setColumn(row, out, 'run_id', ctx.consistency.tvRunId(row.run_id), 'M');
  setColumn(
    row,
    out,
    'scope_names',
    mapJsonNames(
      row.scope_names,
      `tvbox-run-scope:${row.run_id}`,
      ctx,
      'tvbox_check_runs.scope_names',
    ),
    'M',
  );
  return out;
}

export function maskTvboxLiveChannel(row: Record<string, unknown>, ctx: SubscriptionChecksContext) {
  const out = newOutput();
  if (row.run_id) setColumn(row, out, 'run_id', ctx.consistency.tvRunId(row.run_id), 'M');
  if (row.target_hash) {
    ctx.bumpClass('hash');
    setColumn(
      row,
      out,
      'target_hash',
      ctx.consistency.targetHash(row.resource_id, row.target_hash),
      'R',
    );
  }
  mapKnownNameColumn(row, out, 'channel_name', `tvbox-channel-name:${row.id}`, ctx);
  mapKnownNameColumn(row, out, 'group_name', `tvbox-group-name:${row.id}`, ctx);
  if (row.tvg_id) {
    ctx.bumpClass('name');
    setColumn(row, out, 'tvg_id', `tvg-${mapHash(`tvbox-tvg:${row.id}`, 8)}`, 'M');
  }
  if (row.host) {
    ctx.bumpClass('host');
    setColumn(row, out, 'host', sanitizeHost(row.host, `tvbox-channel-host:${row.id}`), 'M');
  }
  return out;
}

export function maskHolidayCache(row: Record<string, unknown>, ctx: SubscriptionChecksContext) {
  const out = newOutput();
  const raw = String(row.papers_json ?? '');
  if (raw.trim()) {
    // papers_json 结构以数组为主，失败兜底保持原结构形状，避免下游按数组解析报错。
    const fallback = raw.trim().startsWith('{') ? '{}' : '[]';
    const result = sanitizeJsonText(raw, `holiday-papers:${row.year}`, ctx, fallback);
    setColumn(row, out, 'papers_json', result.value, result.parsed ? 'S' : 'C');
    if (!result.parsed) {
      ctx.note('holiday_cache', 'papers_json 解析失败，已替换为空结构');
      ctx.allowedClear('holiday_cache.papers_json');
    }
  }
  return out;
}

export function maskHolidayFetchState(
  row: Record<string, unknown>,
  ctx: SubscriptionChecksContext,
) {
  const out = newOutput();
  const host = String(row.last_error_host ?? '');
  if (host && !HOLIDAY_ALLOWED_HOSTS.has(host.toLowerCase())) {
    ctx.bumpClass('host');
    setColumn(
      row,
      out,
      'last_error_host',
      sanitizeHost(host, `holiday-fetch:${row.source}:${row.year}`),
      'M',
    );
  }
  return out;
}
