// 插件宿主表（A7）脱敏：私有仓库信息与清单密文、manifest/来源/哈希重算、快照与错误文案清空。
// 哈希/加密种子一律使用 row.__rowid（或映射后的插件 id），绝不以原始插件 id/版本作
// 哈希输入（T1-5：私名的无盐摘要可对候选做字典验证）。
import { sanitizeApiPath, sanitizeUrl } from './deterministic.ts';
import { sha256Hex } from './crypto.ts';
import { mapNameColumn, newOutput, setColumn, setEncrypted } from './mask-helpers.ts';
import type { MaskHelperContext, MaskOutput } from './mask-helpers.ts';

type Row = Record<string, unknown>;

interface PluginRow extends Row {
  __rowid?: unknown;
  id?: unknown;
  plugin_id?: unknown;
  manifest_json?: unknown;
  source_repo_url?: unknown;
  source_path?: unknown;
  source_ref?: unknown;
  source_commit?: unknown;
  archive_sha256?: unknown;
  lockfile_sha256?: unknown;
}

interface PluginContext extends MaskHelperContext {
  consistency: MaskHelperContext['consistency'] & { pluginId(value: unknown): string };
  bumpClass(name: string, count?: number): void;
  note(table: string, message: unknown): void;
  allowedClear(name: string): void;
}

/** manifest_json：插件清单结构（含私有插件自定义字段）不可证明闭合，fail-closed 清空。 */
function maskManifestJson(
  row: PluginRow,
  out: MaskOutput,
  ctx: PluginContext,
  table: string,
): void {
  const raw = String(row.manifest_json ?? '');
  if (!raw) return;
  ctx.bumpClass('json_unknown_number');
  ctx.allowedClear(`${table}.manifest_json`);
  setColumn(row, out, 'manifest_json', '{}', 'C');
  ctx.note(table, 'manifest_json 已按 fail-closed 清空');
}

function maskPluginSource(
  row: PluginRow,
  out: MaskOutput,
  ctx: PluginContext,
  rowid: string,
): void {
  if (row.source_repo_url) {
    ctx.bumpClass('url');
    setColumn(
      row,
      out,
      'source_repo_url',
      sanitizeUrl(row.source_repo_url, `plugin-repo:${rowid}`),
      'S',
    );
  }
  if (row.source_path) {
    // 私有仓库路径：整段映射（保留扩展名形状）。
    ctx.bumpClass('name');
    setColumn(
      row,
      out,
      'source_path',
      sanitizeApiPath(row.source_path, `plugin-path:${rowid}`),
      'M',
    );
  }
  if (row.source_ref) {
    mapNameColumn(row, out, 'source_ref', `plugin-ref:${rowid}`, ctx);
  }
  if (row.source_commit) {
    ctx.bumpClass('hash');
    setColumn(row, out, 'source_commit', sha256Hex(`plugin-commit:${rowid}`).slice(0, 40), 'R');
  }
  if (row.archive_sha256) {
    ctx.bumpClass('hash');
    setColumn(row, out, 'archive_sha256', sha256Hex(`plugin-archive:${rowid}`), 'R');
  }
  if (row.lockfile_sha256) {
    ctx.bumpClass('hash');
    setColumn(row, out, 'lockfile_sha256', sha256Hex(`plugin-lockfile:${rowid}`), 'R');
  }
}

export function maskHostPlugin(row: PluginRow, ctx: PluginContext): MaskOutput {
  const out = newOutput();
  // 种子只用 rowid：映射后的 id 只用于回写 id 列本身。
  const rowid = String(row.__rowid ?? '');
  mapNameColumn(row, out, 'name', `plugin-name:${rowid}`, ctx);
  mapNameColumn(row, out, 'display_name', `plugin-display:${rowid}`, ctx);
  mapNameColumn(row, out, 'description', `plugin-description:${rowid}`, ctx);
  mapNameColumn(row, out, 'version', `plugin-version:${rowid}`, ctx);
  mapNameColumn(row, out, 'previous_version', `plugin-previous:${rowid}`, ctx);
  mapNameColumn(row, out, 'last_error_category', `plugin-error-category:${rowid}`, ctx);
  setColumn(row, out, 'id', ctx.consistency.pluginId(row.id), 'M');
  maskManifestJson(row, out, ctx, 'host_plugins');
  maskPluginSource(row, out, ctx, rowid);
  if (row.last_snapshot) {
    // 数据目录内的回滚快照引用：夹具不含数据目录，清空。
    setColumn(row, out, 'last_snapshot', null, 'C');
    ctx.allowedClear('host_plugins.last_snapshot');
  }
  if (row.last_error_message) {
    setColumn(row, out, 'last_error_message', null, 'C');
    ctx.allowedClear('host_plugins.last_error_message');
  }
  return out;
}

export function maskHostPluginVersion(row: PluginRow, ctx: PluginContext): MaskOutput {
  const out = newOutput();
  // 种子只用子表 rowid（同一插件多版本也互不碰撞）；映射后的 id 只用于回写外键列。
  const rowid = String(row.__rowid ?? '');
  mapNameColumn(row, out, 'version', `plugin-version:${rowid}`, ctx);
  maskManifestJson(row, out, ctx, 'host_plugin_versions');
  maskPluginSource(row, out, ctx, rowid);
  setColumn(row, out, 'plugin_id', ctx.consistency.pluginId(row.plugin_id), 'M');
  return out;
}

export function maskHostPluginConfig(row: PluginRow, ctx: PluginContext): MaskOutput {
  const out = newOutput();
  setColumn(row, out, 'plugin_id', ctx.consistency.pluginId(row.plugin_id), 'M');
  setEncrypted(row, out, ctx, 'config_cipher', 'secret', `plugin-config:${row.__rowid}`);
  return out;
}
