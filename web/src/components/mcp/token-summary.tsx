import { StatReadout } from '@/components/common/stat-readout';
import type { McpTokenListResponse } from './types';

export function TokenSummary({ summary }: { summary: McpTokenListResponse['meta']['summary'] }) {
  return (
    <div
      data-testid="mcp-token-summary"
      className="grid grid-cols-3 gap-3 rounded-md border border-border-soft bg-surface-sunken px-3 py-2.5"
    >
      <StatReadout label="可用" tone="success" value={summary.active} hint="客户端当前可接入" />
      <StatReadout label="过期" tone="warn" value={summary.expired} hint="到期后自动 401" />
      <StatReadout label="撤销" tone="danger" value={summary.revoked} hint="不可恢复" />
    </div>
  );
}
