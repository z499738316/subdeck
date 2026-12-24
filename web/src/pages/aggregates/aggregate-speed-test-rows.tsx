/*
 * 订阅节点测速分区：节点行与展开历史（02-ui §2.2）。
 * 从 aggregate-speed-test.tsx 拆出（check:size 函数行数）；节点名按纯文本渲染（AC-07）。
 */
import * as React from 'react';
import { ChevronDown, RotateCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  failureText,
  formatLatency,
  type SpeedtestNodeViewLike,
} from './aggregate-speed-test-model';

/** 最近一次结果槽（02 §3.2）；在途行显示「测速中…」。 */
function ResultSlot({ node, running }: { node: SpeedtestNodeViewLike; running: boolean }) {
  if (running && !node.latest) {
    return <span className="font-mono text-meta text-muted">测速中…</span>;
  }
  const latest = node.latest;
  if (!latest) return <span className="font-mono text-meta text-dim">未测</span>;
  if (!latest.ok) {
    return <span className="font-mono text-meta text-danger">{failureText(latest.failure)}</span>;
  }
  return (
    <span className="font-mono text-meta font-semibold text-text">
      {formatLatency(latest.latencyMs)}
    </span>
  );
}

/** 节点行：展开 + 名称/协议/标注/结果/时间/重测。 */
export function NodeRow({
  node,
  running,
  retesting,
  canManage,
  onRetest,
}: {
  node: SpeedtestNodeViewLike;
  running: boolean;
  retesting: boolean;
  canManage: boolean;
  onRetest: (nodeName: string) => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const historyId = `speed-history-${encodeURIComponent(node.nodeName)}`;
  return (
    <li className="border-b border-border-soft last:border-b-0">
      <div className="flex items-center gap-1 py-1">
        <button
          type="button"
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-sm px-1 text-left hover:bg-surface-hover max-lg:min-h-10"
          aria-expanded={expanded}
          aria-controls={historyId}
          onClick={() => setExpanded((current) => !current)}
          data-testid="speed-row"
        >
          <NodeRowBadges node={node} expanded={expanded} />
          <span className="w-24 shrink-0 text-right">
            <ResultSlot node={node} running={running} />
          </span>
        </button>
        <RetestButton
          nodeName={node.nodeName}
          running={running}
          retesting={retesting}
          canManage={canManage}
          onRetest={onRetest}
        />
      </div>
      {expanded ? (
        <NodeHistory nodeName={node.nodeName} history={node.history} id={historyId} />
      ) : null}
    </li>
  );
}

function NodeRowBadges({ node, expanded }: { node: SpeedtestNodeViewLike; expanded: boolean }) {
  return (
    <>
      <ChevronDown
        aria-hidden
        className={cn(
          'size-3.5 shrink-0 text-muted transition-transform',
          expanded && 'rotate-180',
        )}
      />
      <span className="min-w-0 flex-1 truncate text-body text-text" title={node.nodeName}>
        {node.nodeName || '未命名节点'}
      </span>
      <span className="hidden shrink-0 font-mono text-meta text-muted sm:inline">
        {node.protocol}
      </span>
      {node.tcpOnly ? (
        <Badge tone="neutral" title="只测连接握手，不代表节点可用">
          仅 TCP
        </Badge>
      ) : null}
      {node.duplicates >= 2 ? (
        <span className="hidden shrink-0 font-mono text-hint text-dim lg:inline">
          同名 {node.duplicates} 个
        </span>
      ) : null}
    </>
  );
}

function RetestButton({
  nodeName,
  running,
  retesting,
  canManage,
  onRetest,
}: {
  nodeName: string;
  running: boolean;
  retesting: boolean;
  canManage: boolean;
  onRetest: (nodeName: string) => void;
}) {
  if (!canManage) return null;
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      loading={retesting}
      disabled={running || retesting}
      aria-label={`重测 ${nodeName}`}
      title="重测"
      onClick={() => onRetest(nodeName)}
      data-testid="speed-retest"
    >
      <RotateCw aria-hidden className="size-4" />
    </Button>
  );
}

/** 展开后的最近记录：每行 `时间 · 类型 · 结果`，按时间从近到远 ≤20（AC-04）。 */
function NodeHistory({
  nodeName,
  history,
  id,
}: {
  nodeName: string;
  history: SpeedtestNodeViewLike['history'];
  id: string;
}) {
  return (
    <ul
      id={id}
      aria-label={`${nodeName} 的最近测速记录`}
      className="ml-6 flex flex-col pb-2"
      data-testid="speed-history"
    >
      {history.length === 0 ? (
        <li className="py-1 text-meta text-dim">暂无记录</li>
      ) : (
        history.slice(0, 20).map((record, index) => (
          <li key={index} className="flex min-h-7 items-center gap-2 text-meta text-muted">
            <span className="font-mono">{record.measuredAt.slice(5, 16).replace('T', ' ')}</span>
            <span>·</span>
            <span>{record.layer === 'tcp' ? 'TCP' : '隧道'}</span>
            <span>·</span>
            <span className={cn('font-mono', record.ok ? 'text-text' : 'text-danger')}>
              {record.ok ? formatLatency(record.latencyMs) : failureText(record.failure)}
            </span>
          </li>
        ))
      )}
    </ul>
  );
}
