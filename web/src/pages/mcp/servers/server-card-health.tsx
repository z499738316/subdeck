import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { StatusLamp } from '@/components/common/status-lamp';
import type { McpServer } from '@/lib/api-types';
import { CheckFeedbackPanel } from '@/components/mcp/check-feedback';
import { checkCategory, hasCheckFeedback, type CheckOutcome } from '@/components/mcp/check-model';
import { errorSummary, healthLamp, lastCheckLabel, serverStatus } from './server-model';

/** 资源卡健康行：状态灯 + 最近检查 + 状态/类别徽章 + 手动检查反馈面板。 */
export function ServerCardHealth({
  server,
  feedback,
  onDismissFeedback,
}: {
  server: McpServer;
  feedback?: CheckOutcome | null;
  onDismissFeedback?: () => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const status = serverStatus(server);
  const error = errorSummary(server, expanded);
  const checkStatus = String(server.health?.status || server.lastCheckStatus || '');
  const category = checkCategory(server.health?.lastErrorCode || server.lastErrorCode);
  return (
    <div className="mt-2 flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <StatusLamp status={healthLamp(server.health?.status)} label={status.label} />
        <span className="text-meta text-muted">最近检查 {lastCheckLabel(server)}</span>
        {checkStatus === 'bad' ? (
          <>
            <Badge tone="danger">检查失败</Badge>
            {category ? <Badge>{category}</Badge> : null}
          </>
        ) : null}
        {checkStatus === 'warn' ? (
          <>
            <Badge tone="warn">有警告</Badge>
            <Badge>{category || '工具列表不完整'}</Badge>
          </>
        ) : null}
      </div>
      {error ? (
        <div className="rounded-sm border border-danger/30 bg-danger-soft/50 px-2 py-1.5">
          <p className="break-all text-meta text-danger">{error}</p>
          {(server.health?.lastError || server.lastError || '').length > 200 ? (
            <button
              type="button"
              className="mt-0.5 text-meta text-accent hover:underline"
              onClick={(event) => {
                event.stopPropagation();
                setExpanded((value) => !value);
              }}
            >
              {expanded ? '收起' : '展开全部'}
            </button>
          ) : null}
        </div>
      ) : null}
      {feedback && hasCheckFeedback(feedback) && onDismissFeedback ? (
        <CheckFeedbackPanel outcome={feedback} onDismiss={onDismissFeedback} />
      ) : null}
    </div>
  );
}
