// 凭据与版本表（A3）脱敏：聚合访问密钥 / 管理 API PAT / MCP 聚合版本历史。
import { sha1Hex, sha256Hex } from './crypto.ts';
import { mapSecret, mapToken } from './deterministic.ts';
import { sanitizeJsonText } from './json-sanitize.ts';
import { mapNameColumn, newOutput, parseJson, setColumn, setEncrypted } from './mask-helpers.ts';
import type { MaskHelperContext, MaskOutput } from './mask-helpers.ts';

type Row = Record<string, unknown>;

interface CredentialsContext extends MaskHelperContext {
  bumpClass(name: string, count?: number): void;
  note(table: string, message: unknown): void;
  allowedClear(name: string): void;
}

/** maskSecret 同形状（src/modules/b3b/aggregates/access-keys/model.ts）：末 4 位掩码。 */
function maskHintTail(seed: string): string {
  return `****${mapToken(seed).slice(-4)}`;
}

export function maskAggregateAccessKey(row: Row, ctx: CredentialsContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `agg-key-name:${row.id}`, ctx);
  mapNameColumn(row, out, 'remark', `agg-key-remark:${row.id}`, ctx);
  setEncrypted(row, out, ctx, 'key_cipher', 'secret', `agg-access-key:${row.id}`);
  if (row.key_hint) {
    // 重算提示掩码（R）：由哨兵派生，不保留源值任何片段。
    ctx.bumpClass('token_hash');
    setColumn(row, out, 'key_hint', maskHintTail(`agg-key-hint:${row.id}`), 'R');
  }
  if (row.key_digest) {
    ctx.bumpClass('hash');
    setColumn(row, out, 'key_digest', sha256Hex(`agg-key-digest:${row.id}`), 'R');
  }
  const raw = String(row.budget_json ?? '');
  if (raw) {
    // 限额 JSON：R5 裁决——额度数值可能暴露套餐，未知键数字一律清零。
    const parsed = parseJson(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const result = sanitizeJsonText(raw, `agg-key-budget:${row.id}`, ctx, '{}');
      setColumn(row, out, 'budget_json', result.value, result.parsed ? 'S' : 'C');
      if (!result.parsed) ctx.allowedClear('aggregate_access_keys.budget_json');
    } else {
      setColumn(row, out, 'budget_json', '{}', 'C');
      ctx.allowedClear('aggregate_access_keys.budget_json');
      ctx.note('aggregate_access_keys', 'budget_json 解析失败，已替换为 {}');
    }
  }
  return out;
}

export function maskPatToken(row: Row, ctx: CredentialsContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `pat-token-name:${row.id}`, ctx);
  if (row.token_hash) {
    ctx.bumpClass('token_hash');
    setColumn(row, out, 'token_hash', sha256Hex(`pat-token:${row.id}`), 'R');
  }
  return out;
}

export function maskMcpAggregationVersion(row: Row, ctx: CredentialsContext): MaskOutput {
  const out = newOutput();
  if (row.actor) {
    setColumn(row, out, 'actor', mapSecret(`mcp-agg-version-actor:${row.id}`, 'actor'), 'M');
  }
  const raw = String(row.config_json ?? '');
  const parsed = parseJson(raw);
  let sanitized = '{}';
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    if (raw) {
      ctx.note('mcp_aggregation_versions', 'config_json 解析失败，已替换为 {}');
      ctx.allowedClear('mcp_aggregation_versions.config_json');
      setColumn(row, out, 'config_json', '{}', 'C');
    }
  } else {
    const result = sanitizeJsonText(raw, `mcp-agg-version:${row.id}`, ctx, '{}');
    sanitized = result.value;
    setColumn(row, out, 'config_json', sanitized, result.parsed ? 'S' : 'C');
    if (!result.parsed) ctx.allowedClear('mcp_aggregation_versions.config_json');
  }
  // content_bytes/content_hash 由脱敏后的 config 重新派生（R）。
  ctx.bumpClass('hash');
  setColumn(row, out, 'content_bytes', Buffer.byteLength(sanitized, 'utf8'), 'R');
  setColumn(row, out, 'content_hash', sha1Hex(sanitized), 'R');
  return out;
}
