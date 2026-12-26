// 监控域（主机/服务）脱敏：token 与目标密文整体重加密，名称/分组按一致性映射。
import { mapSecret, sanitizeHost } from './deterministic.ts';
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
  setEncrypted(row, out, ctx, 'token_cipher', 'token', `host-token:${row.id}`);
  if (row.token_hash) {
    ctx.bumpClass('token_hash');
    setColumn(row, out, 'token_hash', sha256HexSeed(`host-token:${row.id}`), 'S');
  }
  if (row.token_hint) {
    // 严格哨兵形状（裸 'fixture' 不是哨兵，会被 fixture-shape 审计命中）。
    setColumn(row, out, 'token_hint', mapSecret(`host-token-hint:${row.id}`, 'token'), 'M');
  }
  if (row.tags) {
    ctx.bumpClass('tags');
    const tags = String(row.tags || '').slice(0, 2) === '[]' ? '[]' : '["fixture"]';
    const safe = tags === '[]' ? tags : JSON.stringify([mapSecret(`host-tags:${row.id}`, 'token')]);
    setColumn(row, out, 'tags', safe, 'M');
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

type MonitorContext = MaskHelperContext & {
  bumpClass(name: string, count?: number): void;
  allowedClear(name: string): void;
};

export function maskServiceMonitor(row: Record<string, unknown>, ctx: MonitorContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `monitor-name:${row.id}`, ctx);
  mapNameColumn(row, out, 'name_key', `monitor-key:${row.id}`, ctx);
  mapNameColumn(row, out, 'group_name', `monitor-group:${row.id}`, ctx);
  setEncrypted(row, out, ctx, 'target_cipher', 'token', `monitor-target:${row.id}`);
  setEncrypted(row, out, ctx, 'target_summary_cipher', 'token', `monitor-summary:${row.id}`);
  if (row.last_notify_detail) setColumn(row, out, 'last_notify_detail', '', 'C');
  if (row.assertions_json) {
    // 断言配置 JSON：结构不可证明闭合（用户可自定义键），fail-closed 清洗为最小结构。
    ctx.bumpClass('json_unknown_number');
    ctx.allowedClear('service_monitors.assertions_json');
    setColumn(row, out, 'assertions_json', '{}', 'C');
  }
  return out;
}

export function maskServiceHeartbeat(): MaskOutput {
  return newOutput();
}
