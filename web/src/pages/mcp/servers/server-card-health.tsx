import { Badge } from '@/components/ui/badge';
import { StatusLamp } from '@/components/common/status-lamp';
import type { McpServer } from '@/components/mcp/types';
import { checkCategory } from '@/components/mcp/check-model';
import { errorSummary, healthLamp, lastCheckLabel, serverStatus } from './server-model';

/** 统一卡片健康行：状态灯 + 最近检查 + 异常类别；完整错误只放 title，不撑高卡片。 */
export function ServerCardHealthLine({ server }: { server: McpServer }) {
  const status = serverStatus(server);
  const error = errorSummary(server, false);
  const checkStatus = String(server.health?.status || server.lastCheckStatus || '');
  const category = checkCategory(server.health?.lastErrorCode || server.lastErrorCode);
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={error || undefined}>
      <StatusLamp status={healthLamp(server.health?.status)} label={status.label} />
      <span className="truncate text-meta text-muted">最近检查 {lastCheckLabel(server)}</span>
      {checkStatus === 'bad' ? <Badge tone="danger">检查失败</Badge> : null}
      {checkStatus === 'warn' ? <Badge tone="warn">有警告</Badge> : null}
      {category ? <Badge>{category}</Badge> : null}
    </span>
  );
}
