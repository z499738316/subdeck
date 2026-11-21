/*
 * MCP 客户端配置导出域（S4-18 自 src/mcp.js 原样移出，owner=src/mcp.js）。
 *
 * 安全语义冻结（R4/R5）：格式仅 claude/ccswitch（先 lowercase）；明文导出仅
 * plaintext ∈ {true,'1',1} 且必须 confirm ∈ {true,'1',1}，否则 400
 * confirmation_required（format 校验先于 confirm）；非明文外部 env/header
 * 全部替换为 ${SUB_DECK_MCP_…} 占位并生成 variables；内置/聚合端点 Token
 * 永不导出明文，只用 ${SUBDECK_MCP_TOKEN} 占位；同名资源后写覆盖但保留
 * 首次属性位置，variables 按处理顺序追加；公开地址不可用时 warning unshift。
 *
 * 接线（prep 方案 A）：decodeMcpConfig、buildPublicUrl、DB 行查询与
 * MCP_EXPORT_FORMATS 均为根单主共享项，经冻结 deps 注入；本目录不反向
 * import src/mcp.js，不引用 normalize/ 域或既有 src/modules/mcp/**。
 */
import { HttpError } from '../../../errors.js';

function gatewayExportEntry(
  deps,
  { name, pathName, baseUrl, transport = 'http', description = '' },
) {
  const url = deps.buildPublicUrl(baseUrl, pathName);
  return {
    name,
    entry: {
      type: transport,
      url,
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

function placeholderToken(value) {
  return (
    String(value || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'VALUE'
  );
}

function placeholderName(serverName, serverId, key) {
  const server =
    placeholderToken(serverName) === 'VALUE' ? `SERVER_${serverId}` : placeholderToken(serverName);
  return `SUB_DECK_MCP_${server}_${placeholderToken(key)}`;
}

function buildUpstreamExportEntry(deps, row, { format, plaintext }) {
  const config = deps.decodeMcpConfig(row.config_cipher);
  const variables = [];
  const entry = {};
  if (row.transport === 'stdio') {
    if (format === 'ccswitch') entry.type = 'stdio';
    entry.command = config.command;
    if (config.args.length) entry.args = [...config.args];
    if (config.cwd) entry.cwd = config.cwd;
  } else {
    entry.type = row.transport;
    entry.url = config.url;
  }
  const env = {};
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
    const headers = {};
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

// format 规范化/拒绝 → plaintext 判定 → confirm 拒绝，顺序与 base 一致。
function resolveExportFlags(deps, { format, plaintext, confirm }) {
  const exportFormat = String(format || 'claude').toLowerCase();
  if (!deps.MCP_EXPORT_FORMATS.includes(exportFormat)) {
    throw new HttpError(400, '导出格式只支持 claude / ccswitch', {
      code: 'invalid_format',
      field: 'format',
    });
  }
  const includePlaintext = plaintext === true || plaintext === '1' || plaintext === 1;
  if (includePlaintext && confirm !== true && confirm !== '1' && confirm !== 1) {
    throw new HttpError(400, '明文导出需要二次确认', {
      code: 'confirmation_required',
      field: 'confirm',
    });
  }
  return { exportFormat, includePlaintext };
}

// 承接 base 内嵌 addGateway 闭包：不改对象键的创建时机。
function addGatewayExport(deps, context, name, pathName) {
  const built = gatewayExportEntry(deps, { name, pathName, baseUrl: context.baseUrl });
  context.mcpServers[name] = built.entry;
  context.variables.push(built.variable);
}

function appendUpstreamExport(deps, row, flags, context) {
  const built = buildUpstreamExportEntry(deps, row, {
    format: flags.exportFormat,
    plaintext: flags.includePlaintext,
  });
  context.mcpServers[row.name] = built.entry;
  context.variables.push(...built.variables);
}

// 按 aggregation → resource → 其他 target → 默认 的原 if/else 分支及行序编排；
// 资源行仍按 id ASC（由根 DB 查询保证），同名覆盖不 sort、不去重。
function appendTargetExports(deps, target, id, flags, context) {
  const { warnings } = context;
  if (target === 'aggregation') {
    const aggregation = deps.getAggregationRow(id);
    if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
    context.targetName = 'aggregation';
    context.targetId = Number(aggregation.id);
    addGatewayExport(deps, context, aggregation.name, `/mcp/g/${aggregation.slug}`);
    if (!aggregation.enabled)
      warnings.push({ code: 'endpoint_disabled', message: '聚合当前已停用' });
    if (!deps.listAggregationServerRows(aggregation.id).length) {
      warnings.push({ code: 'empty_aggregation', message: '聚合内还没有 MCP，tools/list 为空' });
    }
  } else if (target === 'resource') {
    context.targetName = 'resource';
    context.targetId = Number(id ?? 0);
    if (Number.isInteger(context.targetId) && context.targetId === 0) {
      addGatewayExport(deps, context, 'subdeck', '/mcp/s/subdeck');
    } else {
      const row = deps.getMcpResourceRow(context.targetId);
      if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
      appendUpstreamExport(deps, row, flags, context);
      if (!row.direct_enabled) {
        warnings.push({ code: 'endpoint_disabled', message: '该资源未开启直连' });
      }
    }
  } else if (target) {
    throw new HttpError(400, 'target 只支持 resource / aggregation', {
      code: 'invalid_target',
      field: 'target',
    });
  } else {
    addGatewayExport(deps, context, 'subdeck', '/mcp/s/subdeck');
    for (const row of deps.listMcpResourceRows()) {
      appendUpstreamExport(deps, row, flags, context);
    }
  }
}

function appendPublicUrlWarning(baseUrl, warnings) {
  if (!baseUrl) {
    warnings.unshift({
      code: 'public_url_unavailable',
      message: '无法生成绝对地址，已使用相对路径；请配置对外地址或通过域名访问',
    });
  }
}

function buildExportResult({
  targetName,
  targetId,
  exportFormat,
  includePlaintext,
  baseUrl,
  publicInfo,
  mcpServers,
  variables,
  warnings,
}) {
  return {
    target: targetName,
    id: targetId,
    format: exportFormat,
    plaintext: includePlaintext,
    baseUrl,
    urlSource: publicInfo.urlSource || 'relative',
    publicUrlAvailable: Boolean(publicInfo.publicUrlAvailable),
    warning: publicInfo.warning || null,
    serverCount: Object.keys(mcpServers).length,
    variables,
    warnings,
    config: { mcpServers },
    content: { mcpServers },
    notice: '内置/聚合端点使用 ${SUBDECK_MCP_TOKEN} 占位；MCP Token 永不导出明文。',
  };
}

/**
 * 导出 MCP 客户端配置。
 * - target=resource&id=0：内置网关端点；
 * - target=resource&id>0：外部资源保持 1.31.0 的上游配置导出；
 * - target=aggregation&id>0：聚合网关端点；
 * - 不传 target：旧行为（内置 + 全部外部资源）。
 */
function exportMcpConfig(
  deps,
  { target = '', id, format = 'claude', plaintext = false, confirm = false, publicInfo = {} } = {},
) {
  const { exportFormat, includePlaintext } = resolveExportFlags(deps, {
    format,
    plaintext,
    confirm,
  });
  const baseUrl = publicInfo.baseUrl || '';
  const context = {
    baseUrl,
    warnings: [],
    mcpServers: {},
    variables: [],
    targetName: 'all',
    targetId: null,
  };
  appendTargetExports(deps, target, id, { exportFormat, includePlaintext }, context);
  appendPublicUrlWarning(baseUrl, context.warnings);
  return buildExportResult({ exportFormat, includePlaintext, baseUrl, publicInfo, ...context });
}

export function createMcpConfigExport(deps) {
  return {
    exportMcpConfig: (options) => exportMcpConfig(deps, options),
  };
}
