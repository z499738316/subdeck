import { getTrafficStats, listAccessLogs, listAuditLogs } from '../../logs.js';

/*
 * 流量统计与日志查询 handler。
 * 只做参数解析与响应编排；查询逻辑在 src/logs.js（getTrafficStats 实现已拆至
 * src/modules/logs/traffic-stats/，经 src/logs.js 转出）。
 */
export function createLogsHandlers({ sendJson }) {
  async function handleTrafficStats(req, res, { query }) {
    // tz：客户端上报的时区偏移（分钟，东八区 = 480），图表按它分桶；
    // 缺省/非法回落 0（UTC），老客户端不受影响。校验在 logs.js 内统一做。
    sendJson(
      res,
      200,
      getTrafficStats({
        range: query?.get('range') || '24h',
        tzMinutes: query?.get('tz'),
      }),
    );
  }

  async function handleAccessLogs(req, res, { query }) {
    sendJson(
      res,
      200,
      listAccessLogs({
        page: query?.get('page'),
        pageSize: query?.get('pageSize'),
        range: query?.get('range') || '7d',
        kind: query?.get('kind') || '',
        status: query?.get('status') || 'all',
        q: query?.get('q') || '',
        // 模型精确过滤（只对 kind=ai 有意义，其余类型 model='' 天然不命中）。
        model: query?.get('model') || '',
        // 「只看流式」开关（'1' 生效）。
        stream: query?.get('stream') || '',
        // 渠道过滤（1.26.0）：resource_id > resource_slug > 历史名称，三者只生效一个。
        resourceId: query?.get('resource_id') || '',
        resourceSlug: query?.get('resource_slug') || '',
        channel: query?.get('channel') || '',
      }),
    );
  }

  async function handleAuditLogs(req, res, { query }) {
    sendJson(
      res,
      200,
      listAuditLogs({
        page: query?.get('page'),
        pageSize: query?.get('pageSize'),
        range: query?.get('range') || '30d',
        q: query?.get('q') || '',
      }),
    );
  }

  return { handleTrafficStats, handleAccessLogs, handleAuditLogs };
}
