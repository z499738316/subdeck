import { useEffect, useState } from 'react';
import { Eye, EyeOff, FilePenLine, GitCompareArrows } from 'lucide-react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { TypeBadge } from '@/components/common/type-badge';
import { Button } from '@/components/ui/button';
import { AiCardShell, AiErrorLine, AiPreviewPanel, AiWarningLine } from './ai-card-shell';
import { diffLines, diffStats, type DiffRow } from './ai-diff';
import { actionKey, type AiActionsState } from './use-ai-actions';
import { useAiApply } from './use-ai-apply';
import {
  actionStats,
  actionTitle,
  actionWarnings,
  contentSize,
  isCreated,
  isSaved,
  kindLabel,
  mergeNames,
  type AiAction,
  type ChatMessage,
} from './ai-model';

export interface AiActionCardProps {
  messageId: string;
  message: ChatMessage;
  action: AiAction;
  actions: AiActionsState;
}

function aiActionPreviewButtons({
  previewOpen,
  diffOpen,
  isCreate,
  onTogglePreview,
  onToggleDiff,
}: {
  previewOpen: boolean;
  diffOpen: boolean;
  isCreate: boolean;
  onTogglePreview: () => void;
  onToggleDiff: () => void;
}) {
  return (
    <>
      <Button variant="ghost" size="sm" aria-expanded={previewOpen} onClick={onTogglePreview}>
        {previewOpen ? (
          <EyeOff aria-hidden className="size-3.5" />
        ) : (
          <Eye aria-hidden className="size-3.5" />
        )}
        {previewOpen ? '收起预览' : '预览内容'}
      </Button>
      {isCreate ? null : (
        <Button variant="ghost" size="sm" aria-expanded={diffOpen} onClick={onToggleDiff}>
          {diffOpen ? '收起差异' : '查看差异'}
        </Button>
      )}
    </>
  );
}

function aiActionCommitButtons({
  isCreate,
  pending,
  disabled,
  saved,
  created,
  onApply,
  onPrimary,
}: {
  isCreate: boolean;
  pending: AiActionsState['pending'][string];
  disabled: boolean;
  saved: boolean;
  created: boolean;
  onApply: () => void;
  onPrimary: () => void;
}) {
  return (
    <>
      {isCreate ? null : (
        <Button variant="secondary" size="sm" disabled={disabled} onClick={onApply}>
          应用到编辑器
        </Button>
      )}
      <Button
        variant="primary"
        size="sm"
        loading={pending === (isCreate ? 'create' : 'save')}
        loadingLabel={isCreate ? '创建中…' : '保存中…'}
        disabled={disabled}
        onClick={onPrimary}
      >
        {isCreate ? (created ? '已创建' : '创建资源') : saved ? '已保存' : '保存修改'}
      </Button>
    </>
  );
}

export function AiActionCard({ messageId, message, action, actions }: AiActionCardProps) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const applyToEditor = useAiApply();
  const key = actionKey(messageId, action.id);
  const pending = actions.pending[key];
  const error = actions.errors[key];
  const isCreate = action.type === 'create';
  const saved = isSaved(message, action);
  const created = isCreated(message, action);
  const disabled = isCreate ? created : saved;
  function handlePrimary() {
    if (isCreate) void actions.createAction(messageId, action);
    else void actions.saveUpdate(messageId, action);
  }
  return (
    <AiCardShell
      title={actionTitle(action)}
      icon={
        isCreate ? <FilePenLine className="size-3.5" /> : <GitCompareArrows className="size-3.5" />
      }
      meta={actionStats(action).map((part) => (
        <span key={part}>{part}</span>
      ))}
      testId={`card-ai-action-${action.id}`}
    >
      <AiActionDetails action={action} />
      <div className="flex flex-wrap gap-1.5">
        {aiActionPreviewButtons({
          previewOpen,
          diffOpen,
          isCreate,
          onTogglePreview: () => setPreviewOpen((current) => !current),
          onToggleDiff: () => setDiffOpen((current) => !current),
        })}
        {aiActionCommitButtons({
          isCreate,
          pending,
          disabled,
          saved,
          created,
          onApply: () => applyToEditor(action.resourceId, action.content),
          onPrimary: handlePrimary,
        })}
      </div>
      {error ? <AiErrorLine message={error} /> : null}
      <AiPreviewPanel open={previewOpen} content={action.content} />
      {isCreate ? null : (
        <AiDiffPanel open={diffOpen} resourceId={action.resourceId} content={action.content} />
      )}
    </AiCardShell>
  );
}

function AiActionDetails({ action }: { action: AiAction }) {
  const stats = actionStats(action);
  const warnings = actionWarnings(action);
  const merge = mergeNames(action);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-all text-body font-semibold text-text">
          {action.name || '当前资源'}
        </span>
        <TypeBadge code={action.kind} label={kindLabel(action.kind, action.ruleType)} />
        {!action.name && action.resourceId ? (
          <span className="font-mono text-meta text-muted">
            #{action.resourceId} · rev {action.revision ?? '—'}
          </span>
        ) : null}
        <span className="ml-auto font-mono text-meta text-dim">{contentSize(action.content)}</span>
      </div>
      {action.summary ? (
        <p className="whitespace-pre-wrap break-words text-body text-text-soft">{action.summary}</p>
      ) : null}
      {stats.length ? (
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-meta text-muted">
          {stats.map((part) => (
            <span key={part}>{part}</span>
          ))}
        </p>
      ) : null}
      {merge.added.length ? (
        <p className="text-meta text-success">
          新增：{merge.added.slice(0, 8).join('、')}
          {merge.added.length > 8 ? '…' : ''}
        </p>
      ) : null}
      {merge.skipped.length ? (
        <p className="text-meta text-muted">
          跳过重复：{merge.skipped.slice(0, 8).join('、')}
          {merge.skipped.length > 8 ? '…' : ''}
        </p>
      ) : null}
      {warnings.slice(0, 5).map((warning) => (
        <AiWarningLine key={warning}>{warning}</AiWarningLine>
      ))}
      {warnings.length > 5 ? (
        <p className="text-meta text-muted">还有 {warnings.length - 5} 条提醒…</p>
      ) : null}
    </div>
  );
}

function aiDiffRows({ rows, stats }: { rows: DiffRow[]; stats: { adds: number; dels: number } }) {
  return (
    <div data-testid="ai-diff" className="flex flex-col gap-1.5">
      <p className="font-mono text-meta text-muted">
        +{stats.adds} / −{stats.dels}
      </p>
      <div className="max-h-64 overflow-auto rounded-sm border border-border-soft bg-code-bg p-2">
        {rows.length ? (
          rows.map((row, index) => (
            <div
              key={`${index}-${row.kind}`}
              className={
                row.kind === 'add'
                  ? 'whitespace-pre-wrap break-words bg-success-soft px-1 font-mono text-code text-success'
                  : row.kind === 'del'
                    ? 'whitespace-pre-wrap break-words bg-danger-soft px-1 font-mono text-code text-danger'
                    : 'whitespace-pre-wrap break-words px-1 font-mono text-code text-text-soft'
              }
            >
              {row.kind === 'add' ? '+ ' : row.kind === 'del' ? '− ' : '  '}
              {row.text || ' '}
            </div>
          ))
        ) : (
          <p className="text-meta text-muted">内容没有差异</p>
        )}
      </div>
    </div>
  );
}

function AiDiffPanel({
  open,
  resourceId,
  content,
}: {
  open: boolean;
  resourceId?: number;
  content?: string;
}) {
  const [previous, setPrevious] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || previous !== null || !resourceId) return;
    let cancelled = false;
    setLoading(true);
    api
      .resource(resourceId)
      .then((response) => {
        if (!cancelled) setPrevious(response.resource.content ?? '');
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, previous, resourceId]);

  if (!open) return null;
  if (loading) {
    return (
      <p role="status" className="text-meta text-muted">
        正在读取原内容…
      </p>
    );
  }
  if (error) return <AiErrorLine message={`无法读取原内容：${error}`} />;
  if (!resourceId) return <AiErrorLine message="提案缺少资源 ID，无法比较差异" />;
  const rows = diffLines(previous ?? '', content ?? '');
  const stats = diffStats(rows);
  return aiDiffRows({ rows, stats });
}
