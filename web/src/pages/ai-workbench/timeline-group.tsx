/**
 * 时间线分组渲染（批次 4 收尾拆分，02-ui §6.4/§6.5/§6.6/§6.7）：按运行分组的
 * 用户消息 → 运行卡片 → 提案卡与按钮 → 澄清候选组 → 流式中块。
 * 拆分自 ai-workbench-page.tsx（只挪结构，不改行为、文案与 testid）。
 */
import * as React from 'react';
import type { AiWorkbenchMessageView, AiWorkbenchRunView } from '@/lib/contracts/generated';
import { TimelineMessages, StreamingBlock } from './timeline-messages';
import { ClarificationGroup } from './clarification-group';
import type { ClarificationCandidate } from './clarification-group';
import { RunCard, parseDiagnosis } from './run-card';
import { RunPlanSection } from './plan-card';
import { ProposalCard, ProposalContent } from './proposal-card';
import { ProposalActions } from './proposal-actions';
import type { ConversationBundle } from './use-conversation';
import type { LiveRunState } from './use-timeline-reducer';
import type { useProposalActions } from './use-proposal-actions';
import type { useComposerDraft } from './use-composer-draft';
import type { RunStatusValue } from './workbench-model';

type ComposerApi = ReturnType<typeof useComposerDraft>;
type ProposalActionsApi = ReturnType<typeof useProposalActions>;
type PrefillFn = (
  prefix: string,
  reference: { type: string; id: string; label: string } | null,
) => void;

/** 提案卡片与按钮矩阵组合（原 renderProposalWithActions 回调的组件化）。 */
function ProposalWithActions({
  proposal,
  actions,
  onPrefill,
  onOpenResult,
}: {
  proposal: ConversationBundle['proposals'][number];
  actions: ProposalActionsApi;
  onPrefill: PrefillFn;
  onOpenResult?: (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void;
  announce?: (text: string, urgent?: boolean) => void;
}): React.ReactElement {
  const view = {
    ...proposal,
    status: proposal.status as 'pending',
    risk: proposal.risk as 'read',
    kind: proposal.kind as 'create',
  } as unknown as Parameters<typeof ProposalActions>[0]['proposal'];
  // 02-ui §6.7：待审批内容区默认收起（经「查看改动与影响 / 查看内容」展开）；其余状态直接可见。
  // Phase 3 批 3（S4）：create 类待审批卡片默认展开（内容在批准前可见；两处各一行）。
  const [contentOpen, setContentOpen] = React.useState(
    proposal.status !== 'awaiting_approval' || proposal.kind === 'create',
  );
  const actionProposal = {
    ...proposal,
    status: proposal.status,
    risk: proposal.risk,
    kind: proposal.kind,
  } as unknown as Parameters<typeof ProposalActions>[0]['proposal'];
  return (
    // 复验轮 ③：按钮矩阵属卡片组成（02-ui §6.7），置于卡片 section 内，
    // `proposal-card >> proposal-primary` 同子树可达；外层 div 仅保留 key 语义。
    <div key={proposal.id}>
      <ProposalCard proposal={view}>
        {contentOpen ? (
          <ProposalContent proposal={view} />
        ) : (
          <p className="text-meta text-muted">内容已收起，点「查看改动与影响」展开</p>
        )}
        <ProposalActions
          proposal={actionProposal}
          actions={actions}
          onPrefill={onPrefill}
          contentOpen={contentOpen}
          onToggleContent={() => setContentOpen((previous) => !previous)}
          onOpenResult={onOpenResult}
        />
      </ProposalCard>
    </div>
  );
}

interface MessageGroupProps {
  message: AiWorkbenchMessageView;
  run: AiWorkbenchRunView | null;
  proposals: ConversationBundle['proposals'];
  /** 该消息是否为运行的首条消息（复验轮 ③）：运行卡片与提案只挂在首条，防同运行重复渲染。 */
  ownsRun: boolean;
  isLast: boolean;
  live: LiveRunState | null;
  urlRunId: number | null;
  highlightRunId: number | null;
  composer: ComposerApi;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  actions: ProposalActionsApi;
  onPrefill: PrefillFn;
  onOpenResult?: (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void;
  announce?: (text: string, urgent?: boolean) => void;
  /** 重试运行：按运行 id 回填该运行对应用户消息原文（由 items 层提供 data.messages）。 */
  onRetryRun(runId: number): void;
}

/** 运行首条消息下的提案列表（透传「查看结果」回调）。 */
function RunProposalList({
  proposals,
  actions,
  onPrefill,
  onOpenResult,
}: {
  proposals: ConversationBundle['proposals'];
  actions: ProposalActionsApi;
  onPrefill: PrefillFn;
  onOpenResult?: (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void;
  announce?: (text: string, urgent?: boolean) => void;
}): React.ReactElement {
  return (
    <>
      {proposals.map((proposal) => (
        <ProposalWithActions
          key={proposal.id}
          proposal={proposal}
          actions={actions}
          onPrefill={onPrefill}
          onOpenResult={onOpenResult}
        />
      ))}
    </>
  );
}

function withoutPlanProposals(
  proposals: ConversationBundle['proposals'],
  run: AiWorkbenchRunView | null,
): ConversationBundle['proposals'] {
  if (run === null || run.status === 'running') return proposals;
  return proposals.filter((item) => {
    const origin = item.origin;
    if (!Array.isArray(origin) || origin.length === 0) return true;
    return origin[0]?.tool !== 'propose_plan' || !(origin[0]?.seq > 0);
  });
}

function RunWithPlan({
  run,
  live,
  diagnosis,
  highlighted,
  onRetryRun,
  proposals,
  actions,
  onPrefill,
  onOpenResult,
  announce,
}: {
  run: AiWorkbenchRunView;
  live: LiveRunState | null;
  diagnosis: ReturnType<typeof parseDiagnosis>;
  highlighted: boolean;
  onRetryRun(): void;
  proposals: ConversationBundle['proposals'];
  actions: ProposalActionsApi;
  onPrefill: PrefillFn;
  onOpenResult?: (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void;
  announce?: (text: string, urgent?: boolean) => void;
}): React.ReactElement {
  return (
    <RunCard
      run={run}
      live={live}
      diagnosis={diagnosis}
      highlighted={highlighted}
      onRetryRun={onRetryRun}
      onOpenSettings={() =>
        window.location.assign('#/settings?section=ai-workbench&panel=capabilities')
      }
    >
      <RunPlanSection
        run={run}
        proposals={proposals}
        actions={actions}
        onPrefill={onPrefill}
        onOpenResult={onOpenResult}
        announce={announce ?? (() => undefined)}
      />
    </RunCard>
  );
}

function ClarificationTail({
  message,
  isLast,
  composer,
  inputRef,
}: {
  message: AiWorkbenchMessageView;
  isLast: boolean;
  composer: ComposerApi;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}): React.ReactElement | null {
  if (message.role !== 'clarification' || !isLast) return null;
  return (
    <ClarificationGroup
      question={message.content}
      candidates={readCandidates(message.meta)}
      chosenId={null}
      onPick={(candidate) => {
        // 裁决 2：候选名称按纯文本插入输入框（可编辑、用户为发送者）。
        composer.setDraft(candidate.name);
        inputRef.current?.focus();
      }}
    />
  );
}

/** 单条消息的分组子项：消息气泡 →（首条消息）运行卡片 → 提案 → 澄清 → 流式中块。 */
function MessageGroup({
  message,
  run,
  proposals,
  ownsRun,
  isLast,
  live,
  urlRunId,
  highlightRunId,
  composer,
  inputRef,
  actions,
  onPrefill,
  onOpenResult,
  announce,
  onRetryRun,
}: MessageGroupProps): React.ReactElement {
  const runStatus = run !== null ? (run.status as RunStatusValue) : null;
  const showRun = run !== null && ownsRun;
  const nonPlanProposals = withoutPlanProposals(proposals, run);
  return (
    <React.Fragment key={message.id}>
      <TimelineMessages message={message} runStatus={runStatus} />
      {showRun && run !== null ? (
        <RunWithPlan
          run={run}
          live={live !== null && live.runId === run.id ? live : null}
          diagnosis={parseDiagnosis(message.meta)}
          highlighted={urlRunId === run.id || highlightRunId === run.id}
          onRetryRun={() => onRetryRun(run.id)}
          proposals={proposals}
          actions={actions}
          onPrefill={onPrefill}
          onOpenResult={onOpenResult}
          announce={announce}
        />
      ) : null}
      {showRun ? (
        <RunProposalList
          proposals={nonPlanProposals}
          actions={actions}
          onPrefill={onPrefill}
          onOpenResult={onOpenResult}
        />
      ) : null}
      <ClarificationTail
        message={message}
        isLast={isLast}
        composer={composer}
        inputRef={inputRef}
      />
      {isLast && live !== null && live.text !== '' && run !== null ? (
        <StreamingBlock text={live.text} />
      ) : null}
    </React.Fragment>
  );
}

export interface WorkbenchTimelineItemsProps {
  data: ConversationBundle;
  runById: Map<number, AiWorkbenchRunView>;
  /** 事件派生的进行中运行状态（stream.live）。 */
  live: LiveRunState | null;
  urlRunId: number | null;
  highlightRunId: number | null;
  composer: ComposerApi;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  actions: ProposalActionsApi;
  onPrefill: PrefillFn;
  onOpenResult?: (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void;
  announce?: (text: string, urgent?: boolean) => void;
}

/** 按运行分组的时间线子项列表（原 children map 的组件化）。 */
export function WorkbenchTimelineItems({
  data,
  runById,
  live,
  urlRunId,
  highlightRunId,
  composer,
  inputRef,
  actions,
  onPrefill,
  onOpenResult,
  announce,
}: WorkbenchTimelineItemsProps): React.ReactElement {
  // 复验轮 ③：user 与 assistant 消息共享 runId——运行卡片与提案只挂运行首条消息，
  // 否则同一运行/提案在时间线重复渲染（02-ui §4.1 按运行分组）。
  const ownedRuns = new Set<number>();
  return (
    <>
      {data.messages.map((message) => {
        const run = message.runId !== null ? (runById.get(message.runId) ?? null) : null;
        const messageRunId = message.runId;
        const ownsRun = messageRunId !== null && !ownedRuns.has(messageRunId);
        if (messageRunId !== null && ownsRun) ownedRuns.add(messageRunId);
        const proposals =
          messageRunId !== null && ownsRun
            ? data.proposals.filter((proposal) => proposal.runId === messageRunId)
            : [];
        const isLast = message.id === data.messages[data.messages.length - 1]?.id;
        return (
          <MessageGroup
            key={message.id}
            message={message}
            run={run}
            proposals={proposals}
            ownsRun={ownsRun}
            isLast={isLast}
            live={live}
            urlRunId={urlRunId}
            highlightRunId={highlightRunId}
            composer={composer}
            inputRef={inputRef}
            actions={actions}
            onPrefill={onPrefill}
            onOpenResult={onOpenResult}
            announce={announce}
            onRetryRun={(runId) => {
              const original = data.messages.find(
                (item) => item.runId === runId && item.role === 'user',
              );
              if (original !== undefined) {
                composer.setDraft(original.content);
                inputRef.current?.focus();
              }
            }}
          />
        );
      })}
    </>
  );
}

/** 澄清候选解析（meta.open + candidates；防御性读取，名称等字段为字符串才消费）。 */
/**
 * 剥 Unicode Cc+Cf 不可见字符（批次 4 返工 M-4，批次 6 扩到全类别）：点选后名称进入
 * 输入框并由用户以 user 角色发送，未剥隐藏字符即「所见非所发」（T17-09）。后端入库前
 * 已剥同族字符（`src/shared/version-redaction.ts` 的 INVISIBLE_CODE_RANGES，两处必须
 * 同步），前端再兜一层；剥离后名称为空的候选直接丢弃。
 */
export interface StripCandidateCharOptions {
  /** 导出正文：保留 LF（U+000A）与 TAB（U+0009），其余 Cc 仍剥除。 */
  keepLfTab?: boolean;
  /** 导出文件名：同时剥除 Zl / Zp（U+2028 / U+2029）行 / 段分隔符。 */
  stripLineSeparators?: boolean;
}

export function stripCandidateChars(
  value: string,
  options: StripCandidateCharOptions = {},
): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    const lfTab = options.keepLfTab === true && (code === 0x0a || code === 0x09);
    const lineSeparator =
      options.stripLineSeparators === true && (code === 0x2028 || code === 0x2029);
    const stripped =
      (!lfTab && code <= 0x1f) ||
      lineSeparator ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0xad ||
      (code >= 0x600 && code <= 0x605) ||
      code === 0x61c ||
      code === 0x6dd ||
      code === 0x70f ||
      (code >= 0x890 && code <= 0x891) ||
      code === 0x8e2 ||
      code === 0x180e ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2060 && code <= 0x2064) ||
      (code >= 0x2066 && code <= 0x206f) ||
      code === 0xfeff ||
      (code >= 0xfff9 && code <= 0xfffb) ||
      code === 0x110bd ||
      code === 0x110cd ||
      (code >= 0x13430 && code <= 0x1343f) ||
      (code >= 0x1bca0 && code <= 0x1bca3) ||
      (code >= 0x1d173 && code <= 0x1d17a) ||
      code === 0xe0001 ||
      (code >= 0xe0020 && code <= 0xe007f);
    if (!stripped) out += ch;
  }
  return out;
}

export function readCandidates(meta: Record<string, unknown> | null): ClarificationCandidate[] {
  if (meta === null || meta.open !== true || !Array.isArray(meta.candidates)) return [];
  return meta.candidates.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Record<string, unknown>;
    if (typeof record.name !== 'string') return [];
    const name = stripCandidateChars(record.name).slice(0, 60).trim();
    if (name === '') return [];
    return [
      {
        id: typeof record.id === 'string' ? record.id : name,
        name,
        detail:
          typeof record.detail === 'string' ? stripCandidateChars(record.detail).slice(0, 200) : '',
        selectable: record.selectable !== false,
      },
    ];
  });
}
