// 监控域（主机/服务）脱敏：token 与目标密文整体重加密，名称/分组按一致性映射。
import { sanitizeHost } from './deterministic.ts';
import type { MaskHelperContext, MaskOutput } from './mask-helpers.ts';
import {
  mapNameColumn,
  newOutput,
  setColumn,
  setEncrypted,
  sha256HexSeed,
} from './mask-helpers.ts';

export function maskHost(row: Record<string, unknown>, ctx: MaskHelperContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `host-name:${row.id}`, ctx);
  mapNameColumn(row, out, 'name_key', `host-key:${row.id}`, ctx);
  mapNameColumn(row, out, 'group_name', `host-group:${row.id}`, ctx);
  setEncrypted(row, out, ctx, 'token_cipher', 'host-token', `host-token:${row.id}`);
  if (row.token_hash) {
    ctx.bumpClass('token_hash');
    setColumn(row, out, 'token_hash', sha256HexSeed(`host-token:${row.id}`), 'S');
  }
  if (row.token_hint) setColumn(row, out, 'token_hint', 'fixture', 'M');
  if (row.tags) {
    ctx.bumpClass('tags');
    const tags = String(row.tags || '').slice(0, 2) === '[]' ? '[]' : '["fixture"]';
    setColumn(row, out, 'tags', tags, 'M');
  }
  if (row.last_sample_json) setColumn(row, out, 'last_sample_json', '{}', 'S');
  return out;
}

export function maskHostSample(row: Record<string, unknown>, ctx: MaskHelperContext): MaskOutput {
  const out = newOutput();
  if (row.ip) {
    ctx.bumpClass('host');
    setColumn(row, out, 'ip', sanitizeHost(String(row.ip), `host-ip:${row.id}`), 'S');
  }
  return out;
}

/** 一次性安装短链接：id/token 哈希重新派生，基地址固定为文档示例域。 */
export function maskHostInstallLink(
  row: Record<string, unknown>,
  ctx: MaskHelperContext,
): MaskOutput {
  const out = newOutput();
  if (row.id_hash) {
    ctx.bumpClass('token_hash');
    setColumn(row, out, 'id_hash', sha256HexSeed(`install-link-id:${row.id_hash}`), 'S');
  }
  if (row.token_hash) {
    ctx.bumpClass('token_hash');
    setColumn(row, out, 'token_hash', sha256HexSeed(`install-link-token:${row.token_hash}`), 'S');
  }
  if (row.base_url) setColumn(row, out, 'base_url', 'https://panel.example.test', 'S');
  return out;
}

export function maskServiceMonitor(
  row: Record<string, unknown>,
  ctx: MaskHelperContext,
): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `monitor-name:${row.id}`, ctx);
  mapNameColumn(row, out, 'name_key', `monitor-key:${row.id}`, ctx);
  mapNameColumn(row, out, 'group_name', `monitor-group:${row.id}`, ctx);
  setEncrypted(row, out, ctx, 'target_cipher', 'monitor-target', `monitor-target:${row.id}`);
  setEncrypted(
    row,
    out,
    ctx,
    'target_summary_cipher',
    'monitor-summary',
    `monitor-summary:${row.id}`,
  );
  if (row.last_notify_detail) setColumn(row, out, 'last_notify_detail', '', 'C');
  return out;
}

export function maskServiceHeartbeat(): MaskOutput {
  return newOutput();
}
