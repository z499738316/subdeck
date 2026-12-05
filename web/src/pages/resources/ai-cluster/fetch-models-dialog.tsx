/*
 * FetchModels 弹窗（P1a 1a）：打开即用当前草稿的 baseUrl/auth + 第一个启用密钥请求上游模型列表。
 * 只读；勾选只把 {model,mappings:[id],type:'chat',endpoints:[]} 加入当前草稿，不自动补端点。
 */
import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import type { ResourceAi } from '@/lib/contracts/generated';
import { clusterBaseHost } from '@/lib/ai-cluster';
import { cn } from '@/lib/utils';
import type { AiModelFormValues } from '../ai-model/schema';
import { sortKeys } from './key-actions';
import type { ClusterEditor } from './use-cluster-editor';

type FetchRowStatus = 'available' | 'exists' | 'mapping';

function existingNames(values: AiModelFormValues): {
  upstream: Set<string>;
  mappings: Set<string>;
} {
  const upstream = new Set<string>();
  const mappings = new Set<string>();
  for (const row of values.models ?? []) {
    const model = String(row.model ?? '').trim();
    if (model) upstream.add(model);
    for (const mapping of row.mappings ?? []) {
      const name = String(mapping ?? '').trim();
      if (name) mappings.add(name);
    }
  }
  return { upstream, mappings };
}

function authLabel(editor: ClusterEditor): string {
  return editor.values.auth === 'none' ? '无需鉴权' : '自动';
}

function keyLabel(editor: ClusterEditor): string {
  if (editor.values.auth === 'none') return '密钥：无需密钥';
  const first = sortKeys(editor.keys.data?.items ?? []).find((item) => item.enabled);
  return first ? `密钥：第一个启用（${first.name}）` : '密钥：第一个启用';
}

function connectionSummary(editor: ClusterEditor): string {
  const host = clusterBaseHost({ baseUrl: editor.values.baseUrl } as ResourceAi);
  return `${host} · 鉴权：${authLabel(editor)} · ${keyLabel(editor)} · 只读取模型列表。`;
}

function statusOf(id: string, names: ReturnType<typeof existingNames>): FetchRowStatus {
  if (names.upstream.has(id)) return 'exists';
  if (names.mappings.has(id)) return 'mapping';
  return 'available';
}

function ModelRow({
  id,
  index,
  status,
  checked,
  onToggle,
}: {
  id: string;
  index: number;
  status: FetchRowStatus;
  checked: boolean;
  onToggle: (id: string) => void;
}) {
  const disabled = status !== 'available';
  const inputId = `fetch-model-${index}`;
  return (
    <li className="flex min-h-10 min-w-0 items-center gap-2 rounded-xs px-2 py-1.5 hover:bg-surface-hover">
      <Checkbox
        id={inputId}
        checked={checked}
        disabled={disabled}
        onCheckedChange={() => onToggle(id)}
        aria-label={`选择模型 ${id}`}
      />
      <label
        htmlFor={inputId}
        className={cn(
          'min-w-0 flex-1 cursor-pointer truncate font-mono text-label',
          disabled ? 'cursor-not-allowed text-muted' : 'text-text-soft',
        )}
        title={id}
      >
        {id}
      </label>
      {status === 'exists' ? <span className="shrink-0 text-meta text-muted">已存在</span> : null}
      {status === 'mapping' ? (
        <span className="shrink-0 text-meta text-warn">对外名已被占用</span>
      ) : null}
    </li>
  );
}

function FetchBlocked({ editor, reason }: { editor: ClusterEditor; reason: string }) {
  const fixable = reason.includes('接口地址') || reason.includes('密钥');
  return (
    <div className="flex flex-col items-start gap-2">
      <p
        role="alert"
        data-testid="fetch-blocked"
        className="w-full rounded-sm border border-warn/40 bg-warn-soft px-2.5 py-2 text-meta text-warn"
      >
        {reason}
      </p>
      {fixable ? (
        <Button
          variant="secondary"
          size="sm"
          data-testid="fetch-go-basic"
          onClick={() => {
            editor.fetch.close();
            editor.goToField(reason.includes('接口地址') ? 'baseUrl' : 'auth');
          }}
        >
          去基础信息
        </Button>
      ) : null}
    </div>
  );
}

function FetchError({ editor, error }: { editor: ClusterEditor; error: string }) {
  const needsBasic = /密钥|鉴权|401|403|接口地址/.test(error);
  return (
    <div className="flex flex-col gap-2">
      <ErrorState compact message={error} onRetry={editor.fetch.retry} />
      {needsBasic ? (
        <Button
          variant="secondary"
          size="sm"
          className="self-center"
          data-testid="fetch-go-basic"
          onClick={() => {
            editor.fetch.close();
            editor.goToField(error.includes('接口地址') ? 'baseUrl' : 'auth');
          }}
        >
          去基础信息
        </Button>
      ) : null}
    </div>
  );
}

function FetchEmpty({ editor }: { editor: ClusterEditor }) {
  if (editor.fetch.search.trim()) {
    return (
      <EmptyState
        compact
        title="没有匹配的模型"
        primary={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => editor.fetch.setSearch('')}
            data-testid="fetch-clear-search"
          >
            清除搜索
          </Button>
        }
      />
    );
  }
  return (
    <EmptyState
      compact
      title="上游没有返回模型。"
      primary={
        <Button
          variant="secondary"
          size="sm"
          onClick={editor.fetch.retry}
          data-testid="fetch-empty-retry"
        >
          重试
        </Button>
      }
    />
  );
}

function FetchRows({
  editor,
  names,
}: {
  editor: ClusterEditor;
  names: ReturnType<typeof existingNames>;
}) {
  const noAvailable = editor.fetch.availableCount === 0 && !editor.fetch.search.trim();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul
        aria-label="上游模型列表"
        data-testid="fetch-model-list"
        className="max-h-[50vh] min-w-0 overflow-y-auto rounded-sm border border-border-soft bg-surface p-1"
      >
        {editor.fetch.models.map((id, index) => (
          <ModelRow
            key={id}
            id={id}
            index={index}
            status={statusOf(id, names)}
            checked={editor.fetch.selected.has(id)}
            onToggle={editor.fetch.toggle}
          />
        ))}
      </ul>
      {noAvailable ? (
        <p className="text-meta text-muted" data-testid="fetch-none-available">
          没有可添加的模型。
        </p>
      ) : null}
    </div>
  );
}

function FetchMain({ editor }: { editor: ClusterEditor }) {
  const fetch = editor.fetch;
  const names = useMemo(() => existingNames(editor.values), [editor.values]);
  if (fetch.blocked) return <FetchBlocked editor={editor} reason={fetch.blocked} />;
  if (fetch.loading) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-meta text-muted">正在获取模型…</p>
        <LoadingState variant="form" rows={3} label="正在获取模型" />
      </div>
    );
  }
  if (fetch.error) return <FetchError editor={editor} error={fetch.error} />;
  if (!fetch.models.length) return <FetchEmpty editor={editor} />;
  return <FetchRows editor={editor} names={names} />;
}

function FetchToolbar({ editor }: { editor: ClusterEditor }) {
  const fetch = editor.fetch;
  if (fetch.blocked || fetch.loading || fetch.error || !fetch.models.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-dim"
          />
          <Input
            type="search"
            value={fetch.search}
            onChange={(event) => fetch.setSearch(event.target.value)}
            placeholder="搜索模型 ID"
            aria-label="搜索模型 ID"
            className="pl-8"
            data-testid="fetch-search"
          />
        </div>
        <span role="status" data-testid="fetch-count" className="text-meta text-muted">
          共 {fetch.models.length} 个，可添加 {fetch.availableCount} 个
        </span>
        <span role="status" data-testid="fetch-selected-status" className="sr-only">
          已选择 {fetch.selected.size} 个模型
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={!fetch.availableCount}
          onClick={fetch.selectAllAvailable}
          data-testid="fetch-select-all"
        >
          全选可添加
        </Button>
      </div>
    </div>
  );
}

function focusFirstNewCard(index: number): void {
  window.setTimeout(() => {
    const target =
      document.querySelector<HTMLElement>(`[data-testid="model-edit-${index}"]`) ??
      document.querySelector<HTMLElement>(`li[data-row-index="${index}"] button`);
    target?.scrollIntoView({ block: 'nearest' });
    target?.focus();
  }, 0);
}

export function FetchModelsDialog({ editor }: { editor: ClusterEditor }) {
  const [announcement, setAnnouncement] = useState('');
  const fetch = editor.fetch;
  const onConfirm = () => {
    const firstNewIndex = editor.values.models?.length ?? 0;
    const added = fetch.confirm();
    if (!added) return;
    setAnnouncement(`已添加 ${added} 个模型。`);
    focusFirstNewCard(firstNewIndex);
  };
  return (
    <>
      <Dialog
        open={fetch.open}
        onOpenChange={(open) => {
          if (!open) fetch.close();
        }}
      >
        <DialogContent size="lg" className="max-w-[840px]" data-testid="fetch-models-dialog">
          <DialogHeader>
            <DialogTitle>从上游获取模型</DialogTitle>
            <DialogDescription>{connectionSummary(editor)}</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex min-h-0 flex-col gap-3">
            <FetchToolbar editor={editor} />
            <FetchMain editor={editor} />
          </DialogBody>
          <FetchFooterWithConfirm editor={editor} onConfirm={onConfirm} />
        </DialogContent>
      </Dialog>
      <p role="status" data-testid="fetch-announce" className="sr-only">
        {announcement}
      </p>
    </>
  );
}

function FetchFooterWithConfirm({
  editor,
  onConfirm,
}: {
  editor: ClusterEditor;
  onConfirm: () => void;
}) {
  const fetch = editor.fetch;
  const confirmDisabled = !fetch.canConfirm || Boolean(fetch.error) || Boolean(fetch.blocked);
  return (
    <DialogFooter>
      <p className="text-meta text-muted sm:mr-auto">新模型类型为对话，端点需手动补全。</p>
      <Button
        variant="secondary"
        className="max-md:w-full"
        onClick={fetch.close}
        data-testid="fetch-cancel"
      >
        取消
      </Button>
      <Button
        variant="primary"
        className="max-md:w-full"
        disabled={confirmDisabled}
        onClick={onConfirm}
        data-testid="fetch-confirm"
      >
        添加 {fetch.selected.size} 个模型
      </Button>
    </DialogFooter>
  );
}
