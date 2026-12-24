/*
 * 订阅节点测速分区（02-ui §2.2/§3）：挂在「订阅链接」弹窗内容质量区之后。
 * 状态矩阵：不可用/加载/读取失败/空/进行中/完成/单节点重测中/只读账号/作业丢失。
 * 节点名按纯文本渲染（AC-07）；失败只显示类别文案，不显示地址/端口。
 * 轮询节奏与 TVBox 体检一致：进行中每 2 秒读取，作业结束即停。
 * 文件行数与函数行数受 check:size 约束：节点行与历史拆到 aggregate-speed-test-rows.tsx。
 */
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { Gauge } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/common/inline-error';
import { errorMessage } from '@/lib/errors';
import { api } from '@/lib/api';
import type { Aggregate } from './aggregate-types';
import { NodeRow } from './aggregate-speed-test-rows';
import { useSpeedtestActions } from './use-speedtest-actions';
import {
  deriveSpeedtestState,
  speedtestUnavailableReason,
  type SpeedtestState,
  type SpeedtestNodeViewLike,
} from './aggregate-speed-test-model';

const TITLE_ID = 'aggregate-speed-test-title';

/** 不可用原因行（02 §3.1「不可用」）。 */
function UnavailableNotice({ reason }: { reason: string }) {
  return (
    <div
      role="status"
      className="rounded-[10px] border border-border-soft bg-surface-sunken px-3 py-3"
    >
      <p className="text-body font-medium text-text">节点测速不可用</p>
      <p className="mt-1 text-meta text-muted">{reason}</p>
    </div>
  );
}

function EmptyNotice({ onTrigger }: { onTrigger: () => void }) {
  return (
    <div
      role="status"
      className="rounded-[10px] border border-border-soft bg-surface-sunken px-3 py-3"
    >
      <p className="text-body font-medium text-text">暂无测速记录</p>
      <p className="mt-1 text-meta text-muted">
        点「测速」探测全部节点。加密隧道节点本版只测连接握手，不代表节点可用。
      </p>
      <Button variant="secondary" size="sm" className="mt-2" onClick={onTrigger}>
        测速
      </Button>
    </div>
  );
}

function SkeletonRows() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-1">
      <span className="sr-only">正在加载测速结果</span>
      {[0, 1, 2].map((row) => (
        <div key={row} className="sd-skeleton h-11 w-full bg-surface-active" />
      ))}
    </div>
  );
}

/** 工具行（02 §2.2）：标题 + 元信息（进度/最近测速时间·可用数）+ 测速按钮。 */
function SpeedtestHeader({
  running,
  disabled,
  progress,
  total,
  lastMeasuredAt,
  availableCount,
  nodeCount,
  unavailableReason,
  onTrigger,
}: {
  running: boolean;
  disabled: boolean;
  /** 不可用原因（02 §3.1）：非空时按钮禁用并以 title/aria-description 给出原因。 */
  unavailableReason: string | null;
  progress: number | null;
  total: number;
  lastMeasuredAt: string | null;
  availableCount: number;
  nodeCount: number;
  onTrigger: () => void;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 id={TITLE_ID} className="text-body font-semibold text-text">
          节点测速
        </h3>
        <p className="text-meta text-muted">
          {running && progress !== null
            ? `${progress} / ${total}`
            : lastMeasuredAt
              ? `最近测速于 ${lastMeasuredAt.slice(5, 16).replace('T', ' ')} · 可用 ${availableCount} / ${nodeCount}`
              : '手动触发，探测每个节点的连接延迟。'}
        </p>
      </div>
      <Button
        variant="secondary"
        size="sm"
        loading={running}
        disabled={disabled || Boolean(unavailableReason)}
        title={unavailableReason ?? undefined}
        aria-description={unavailableReason ?? undefined}
        onClick={onTrigger}
        data-testid="speed-trigger"
      >
        <Gauge aria-hidden className="size-4" />
        {running ? '测速中' : '测速'}
      </Button>
    </div>
  );
}

const POLL_INTERVAL_MS = 2_000;

export function AggregateSpeedTestSection({ aggregate }: { aggregate: Aggregate }) {
  const view = useQuery({
    queryKey: queryKeys.aggregateSpeedtest(aggregate.id),
    queryFn: ({ signal }) => api.speedtestView(aggregate.id, signal),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchInterval: (query) => (query.state.data?.data?.status.running ? POLL_INTERVAL_MS : false),
  });
  const { triggering, retestingName, actionError, trigger, retest } = useSpeedtestActions(
    aggregate.id,
  );
  const running = Boolean(view.data?.data?.status.running);
  const nodes = view.data?.data?.nodes ?? [];
  const lastMeasuredAt = view.data?.data?.lastMeasuredAt ?? null;
  const availableCount = nodes.filter((node) => node.latest?.ok).length;
  const availability = view.data?.data?.availability ?? 'available';
  const unavailable = speedtestUnavailableReason(availability);
  const hasTcpOnly = nodes.some((node) => node.tcpOnly);
  const state = deriveSpeedtestState(view, availability, running || triggering, nodes.length);

  const progress = view.data?.data?.status;

  return (
    <section
      aria-labelledby={TITLE_ID}
      data-testid="aggregate-speed-test"
      className="border-t border-border-soft pt-4"
    >
      <SpeedtestHeader
        running={running || triggering}
        disabled={state === 'loading' || running || triggering || Boolean(retestingName)}
        progress={state === 'running' ? (progress?.done ?? 0) : null}
        total={progress?.total ?? 0}
        lastMeasuredAt={lastMeasuredAt}
        availableCount={availableCount}
        nodeCount={nodes.length}
        unavailableReason={unavailable}
        onTrigger={() => void trigger()}
      />
      {actionError ? (
        <p role="status" className="mt-2 text-meta text-warn">
          {actionError}
        </p>
      ) : null}
      <SpeedtestBody
        state={state}
        view={view}
        unavailable={unavailable}
        hasTcpOnly={hasTcpOnly}
        nodes={nodes}
        running={running}
        retestingName={retestingName}
        onTrigger={() => void trigger()}
        onRetest={(name) => void retest(name)}
      />
    </section>
  );
}

interface SpeedtestBodyProps {
  state: SpeedtestState;
  view: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown };
  unavailable: string | null;
  hasTcpOnly: boolean;
  nodes: SpeedtestNodeViewLike[];
  running: boolean;
  retestingName: string | null;
  onTrigger: () => void;
  onRetest: (name: string) => void;
}

/** 列表区（02 §3.1 状态矩阵的列表侧）。 */
function SpeedtestBody(props: SpeedtestBodyProps) {
  const {
    state,
    view,
    unavailable,
    hasTcpOnly,
    nodes,
    running,
    retestingName,
    onTrigger,
    onRetest,
  } = props;
  if (state === 'loading') return <SkeletonRows />;
  if (state === 'error') {
    return (
      <InlineError
        message={`测速结果读取失败：${errorMessage(view.error)}`}
        onRetry={() => void view.refetch()}
      />
    );
  }
  if (state === 'unavailable') return <UnavailableNotice reason={unavailable ?? ''} />;
  if (state === 'empty') return <EmptyNotice onTrigger={onTrigger} />;
  return (
    <>
      {hasTcpOnly ? (
        <p className="mb-2 text-meta text-dim">
          标注「仅 TCP」的加密隧道节点只测连接握手，不代表节点可用。
        </p>
      ) : null}
      <ul className="flex flex-col">
        {nodes.map((node) => (
          <NodeRow
            key={node.nodeName}
            node={node}
            running={running}
            retesting={retestingName === node.nodeName}
            canManage
            onRetest={onRetest}
          />
        ))}
      </ul>
    </>
  );
}
