/*
 * B5b MCP 配置导出（注入 repo/crypto/clock）：JSON 响应、无文件名/Content-Disposition；
 * 明文必须 confirm=true；Token 永不导出明文，只给 ${SUBDECK_MCP_TOKEN} 占位；
 * format 只接受 claude/ccswitch（大小写归一），target 只接受 resource/aggregation。
 */
import { HttpError } from '../../../infra/errors.js';
import { MCP_EXPORT_FORMATS } from './constants.js';
import { buildPublicUrl, decodeMcpConfig } from './config.js';
import type { McpConfig } from './config.js';
import type { McpCryptoService } from './crypto.js';
import type { McpRepository, McpServerRow } from './repository.js';
import type { McpPublicInfo } from './serialize.js';

/** 导出变量占位（Token 永不导出明文）。 */
export interface ExportVariable {
  name: string;
  serverId: number;
  serverName: unknown;
  key: string;
  kind: string;
}

/** 导出警告。 */
export interface ExportWarning {
  code: string;
  message: string;
}

/** 导出上下文（单次导出的累积状态）。 */
export interface ExportContext {
  repo: McpRepository;
  crypto: McpCryptoService;
  clock: () => number;
  baseUrl: unknown;
  warnings: ExportWarning[];
  mcpServers: { [key: string]: unknown };
  variables: ExportVariable[];
  targetName: string;
  targetId: number | null;
}

/** 导出 flags（格式与明文已归一）。 */
export interface ExportFlags {
  format: string;
  plaintext: boolean;
}

/** 导出服务工厂入参。 */
export interface ExportServiceOptions {
  repo?: McpRepository;
  crypto?: McpCryptoService;
  clock?: () => number;
}

/** 单次导出请求（query 归一前）。 */
export interface ExportMcpConfigOptions {
  target?: unknown;
  id?: unknown;
  format?: unknown;
  plaintext?: unknown;
  confirm?: unknown;
  publicInfo?: McpPublicInfo;
}

function placeholderToken(value: unknown): string {
  return (
    String(value || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'VALUE'
  );
}

function placeholderName(serverName: unknown, serverId: unknown, key: unknown): string {
  const server =
    placeholderToken(serverName) === 'VALUE' ? `SERVER_${serverId}` : placeholderToken(serverName);
  return `SUB_DECK_MCP_${server}_${placeholderToken(key)}`;
}

function gatewayEntry({
  name,
  pathName,
  baseUrl,
  transport = 'http',
  description = '',
}: {
  name: unknown;
  pathName: unknown;
  baseUrl: unknown;
  transport?: string;
  description?: string;
}) {
  return {
    entry: {
      type: transport,
      url: buildPublicUrl(baseUrl, pathName),
      headers: { Authorization: 'Bearer ${SUBDECK_MCP_TOKEN}' },
      ...(description ? { description } : {}),
    },
    variable: {
      name: 'SUBDECK_MCP_TOKEN',
      serverId: 0,
      serverName: name,
      key: 'Authorization',
      kind: 'builtin',
    },
  };
}

function upstreamEntry(row: McpServerRow, config: McpConfig, { format, plaintext }: ExportFlags) {
  const variables: ExportVariable[] = [];
  const entry: { [key: string]: unknown } = {};
  if (row.transport === 'stdio') {
    if (format === 'ccswitch') entry.type = 'stdio';
    entry.command = config.command;
    if (config.args.length) entry.args = [...config.args];
    if (config.cwd) entry.cwd = config.cwd;
  } else {
    entry.type = row.transport;
    entry.url = config.url;
  }
  const env: { [key: string]: string } = {};
  for (const item of config.env) {
    if (plaintext) env[item.key] = item.value;
    else {
      const name = placeholderName(row.name, row.id, item.key);
      env[item.key] = `\${${name}}`;
      variables.push({
        name,
        serverId: Number(row.id),
        serverName: row.name,
        key: item.key,
        kind: 'env',
      });
    }
  }
  if (Object.keys(env).length) entry.env = env;
  if (row.transport !== 'stdio') {
    const headers: { [key: string]: string } = {};
    for (const item of config.headers) {
      if (plaintext) headers[item.key] = item.value;
      else {
        const name = placeholderName(row.name, row.id, item.key);
        headers[item.key] = `\${${name}}`;
        variables.push({
          name,
          serverId: Number(row.id),
          serverName: row.name,
          key: item.key,
          kind: 'header',
        });
      }
    }
    if (Object.keys(headers).length) entry.headers = headers;
  }
  return { entry, variables };
}

function resolveFlags(format: unknown, plaintext: unknown, confirm: unknown) {
  const exportFormat = String(format || 'claude').toLowerCase();
  if (!MCP_EXPORT_FORMATS.includes(exportFormat)) {
    throw new HttpError(400, '导出格式只支持 claude / ccswitch', {
      code: 'invalid_format',
      fieldErrors: [{ path: 'query.format', message: '不支持的导出格式' }],
    });
  }
  if (plaintext === true && confirm !== true) {
    throw new HttpError(400, '明文导出需要二次确认', {
      code: 'confirmation_required',
      fieldErrors: [{ path: 'query.confirm', message: '明文导出需要 confirm=true' }],
    });
  }
  return { exportFormat, includePlaintext: plaintext === true };
}

function addGateway(context: ExportContext, name: string, pathName: unknown) {
  const built = gatewayEntry({ name, pathName, baseUrl: context.baseUrl });
  context.mcpServers[name] = built.entry;
  context.variables.push(built.variable);
}

function addResource(context: ExportContext, id: unknown, flags: ExportFlags) {
  context.targetName = 'resource';
  context.targetId = Number(id ?? 0);
  if (context.targetId === 0) {
    addGateway(context, 'subdeck', '/mcp/s/subdeck');
    return;
  }
  const row = context.repo.getResourceRow(context.targetId);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const built = upstreamEntry(row, decodeMcpConfig(context.crypto, row.config_cipher), flags);
  context.mcpServers[row.name] = built.entry;
  context.variables.push(...built.variables);
  if (!row.direct_enabled) {
    context.warnings.push({ code: 'endpoint_disabled', message: '该资源未开启直连' });
  }
}

function addAggregation(context: ExportContext, id: unknown) {
  const aggregation = context.repo.getAggregationRow(id);
  if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  context.targetName = 'aggregation';
  context.targetId = Number(aggregation.id);
  const built = gatewayEntry({
    name: aggregation.name,
    pathName: `/mcp/g/${aggregation.slug}`,
    baseUrl: context.baseUrl,
  });
  context.mcpServers[aggregation.name] = built.entry;
  context.variables.push(built.variable);
  if (!aggregation.enabled) {
    context.warnings.push({ code: 'endpoint_disabled', message: '聚合当前停用' });
  }
  if (!context.repo.listMemberRows(aggregation.id).length) {
    context.warnings.push({
      code: 'empty_aggregation',
      message: '聚合内还没有 MCP，tools/list 为空',
    });
  }
}

function addTarget(context: ExportContext, target: unknown, id: unknown, flags: ExportFlags): void {
  if (target === 'aggregation') {
    addAggregation(context, id);
    return;
  }
  if (target === 'resource') {
    addResource(context, id, flags);
    return;
  }
  if (target) {
    throw new HttpError(400, 'target 只支持 resource / aggregation', {
      code: 'invalid_target',
      fieldErrors: [{ path: 'query.target', message: 'target 只支持 resource / aggregation' }],
    });
  }
  addGateway(context, 'subdeck', '/mcp/s/subdeck');
  for (const row of context.repo.listResourceRows()) {
    const built = upstreamEntry(row, decodeMcpConfig(context.crypto, row.config_cipher), flags);
    context.mcpServers[row.name] = built.entry;
    context.variables.push(...built.variables);
  }
}

function assertValidExportId(id: unknown) {
  if (id !== undefined && id !== null && (!Number.isInteger(Number(id)) || Number(id) < 0)) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'query.id', message: '必须是非负整数' }],
    });
  }
}

export function createExportService({ repo, crypto, clock = Date.now }: ExportServiceOptions = {}) {
  if (!repo || !crypto) throw new Error('createExportService 需要 repo 与 crypto');
  return {
    exportMcpConfig({
      target = '',
      id,
      format = 'claude',
      plaintext = false,
      confirm = false,
      publicInfo = {},
    }: ExportMcpConfigOptions = {}) {
      assertValidExportId(id);
      const { exportFormat, includePlaintext } = resolveFlags(format, plaintext, confirm);
      const baseUrl = publicInfo.baseUrl || '';
      const context: ExportContext = {
        repo,
        crypto,
        clock,
        baseUrl,
        warnings: [],
        mcpServers: {},
        variables: [],
        targetName: 'all',
        targetId: null,
      };
      addTarget(
        context,
        target,
        id === undefined || id === null || id === '' ? undefined : Number(id),
        { format: exportFormat, plaintext: includePlaintext },
      );
      if (!baseUrl) {
        context.warnings.unshift({
          code: 'public_url_unavailable',
          message: '无法生成绝对地址，已使用相对路径；请配置对外地址或通过域名访问',
        });
      }
      return {
        target: context.targetName,
        id: context.targetId,
        format: exportFormat,
        plaintext: includePlaintext,
        baseUrl,
        urlSource: publicInfo.urlSource || 'relative',
        publicUrlAvailable: Boolean(publicInfo.publicUrlAvailable),
        warning: publicInfo.warning || null,
        serverCount: Object.keys(context.mcpServers).length,
        variables: context.variables,
        warnings: context.warnings,
        config: { mcpServers: context.mcpServers },
        content: { mcpServers: context.mcpServers },
        notice: '内置/聚合端点使用 ${SUBDECK_MCP_TOKEN} 占位；MCP Token 永不导出明文。',
      };
    },
  };
}

/** 导出服务类型（由工厂推断；跨文件 `import type` 使用）。 */
export type ExportService = ReturnType<typeof createExportService>;
