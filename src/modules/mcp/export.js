import { HttpError } from '../../errors.js';
import { queryFlag } from '../../shared/query-flag.js';
import { exportMcpConfig } from '../../mcp.js';
import { auditExportTarget } from './helpers.js';

/*
 * MCP 客户端配置导出 handler（1 条路由）。
 *
 * 明文导出必须 confirm；响应始终 no-store，明文时额外 Pragma/Expires。
 * 审计只记录 target/id/format/plaintext 标志与数量，不落导出内容。
 */
export function createMcpExportHandlers({ sendJson, audit, mcpPublicInfo }) {
  async function handleExportMcpConfig(req, res, { query }) {
    let target = String(query?.get('target') || '');
    let rawId = query?.get('id');
    if (!target && queryFlag(query, 'builtinOnly')) {
      target = 'resource';
      rawId = '0';
    }
    let id;
    if (rawId !== undefined && rawId !== null && rawId !== '') {
      id = Number(rawId);
      if (!Number.isInteger(id) || id < 0) throw new HttpError(400, 'id 无效');
    }
    const result = exportMcpConfig({
      target,
      id,
      format: query?.get('format') || 'claude',
      plaintext: queryFlag(query, 'plaintext'),
      confirm: queryFlag(query, 'confirm'),
      publicInfo: mcpPublicInfo(req),
    });
    // 明文导出不落缓存、不进日志；sendJson 默认已是 no-store。
    audit(req, 'mcp.export', {
      targetType: 'mcp',
      targetId: result.id,
      targetName: result.target,
      detail: {
        ...auditExportTarget(query),
        format: result.format,
        plaintext: result.plaintext,
        servers: result.serverCount,
        baseUrlSource: result.urlSource,
      },
    });
    sendJson(res, 200, result, result.plaintext ? { Pragma: 'no-cache', Expires: '0' } : {});
  }

  return { handleExportMcpConfig };
}
