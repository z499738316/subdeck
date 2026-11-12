import { warningText } from '@/lib/warning-text';

export interface ExportWarning {
  code: string;
  message: string;
}

export interface ExportVariable {
  name: string;
  key?: string;
  kind?: string;
  serverId?: number;
  serverName?: string;
}

export interface ExportResult {
  target: string;
  id: number | null;
  format: string;
  plaintext: boolean;
  baseUrl?: string;
  urlSource?: string;
  publicUrlAvailable?: boolean;
  warning?: string | ExportWarning | null;
  serverCount?: number;
  variables?: ExportVariable[];
  warnings?: ExportWarning[];
  config?: Record<string, unknown>;
  content?: Record<string, unknown>;
  notice?: string;
}

export const MCP_EXPORT_FORMATS = [
  {
    value: 'claude',
    label: 'Claude Code JSON',
    hint: '标准 mcpServers 配置，适用于 Claude Code 与通用 MCP 客户端。',
  },
  {
    value: 'ccswitch',
    label: 'CC Switch JSON',
    hint: '在 mcpServers 条目中补充 type 字段，便于 CC Switch 直接导入。',
  },
] as const;

export type ExportFormat = (typeof MCP_EXPORT_FORMATS)[number]['value'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 预览只展示服务端返回的配置对象；不缓存、不写入任何持久化存储。 */
export function exportPreview(result: ExportResult | undefined): string {
  if (!result) return '';
  const payload = result.content ?? result.config ?? { mcpServers: {} };
  return JSON.stringify(payload, null, 2);
}

/** 端点地址从导出配置里读取，弹窗入参只有端点引用，不含完整 URL。 */
export function exportEndpointUrl(result: ExportResult | undefined): string {
  if (!result) return '';
  const source = result.content ?? result.config;
  if (!isRecord(source)) return '';
  const servers = source.mcpServers;
  if (!isRecord(servers)) return '';
  for (const entry of Object.values(servers)) {
    if (isRecord(entry) && typeof entry.url === 'string' && entry.url) return entry.url;
  }
  return '';
}

/** 合并全局 warning 与结构化 warnings，去重后按出现顺序展示。 */
export function exportWarnings(result: ExportResult | undefined): string[] {
  if (!result) return [];
  const out: string[] = [];
  const push = (message: string | null | undefined) => {
    const value = String(message ?? '').trim();
    if (value && !out.includes(value)) out.push(value);
  };
  push(warningText(result.warning));
  for (const item of result.warnings ?? []) push(item?.message);
  if (result.publicUrlAvailable === false) {
    push('无法生成绝对地址，已使用相对路径；请配置对外地址或通过域名访问');
  }
  return out;
}

/** 明文导出含 env/headers 值，预览区需要持续显眼提示。 */
export function plaintextExportNotice(): string {
  return '明文配置含 env/headers 真实值，只在本弹窗内存中展示；下载/复制后请妥善保管，关闭后不会保留。';
}

/** 下载只在用户点击时触发，不写入 localStorage / sessionStorage / URL。 */
export function downloadTextFile(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
