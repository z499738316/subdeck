import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { LoadingState } from '@/components/common/loading-state';
import { ErrorState } from '@/components/common/error-state';
import { StatusLamp, type LampStatus } from '@/components/common/status-lamp';
import { TypeBadge } from '@/components/common/type-badge';
import { cn } from '@/lib/utils';
import { AI_MODEL_TYPES, AI_MODEL_TYPE_SHORT } from '@/lib/ai-models';
import type { AggregateResourcesState } from './aggregate-model';
import type { PickerCandidate, PickerGroup } from './ai-target-picker-model';
import { hasKeyOf } from './ai-target-picker-model';

function PickerChips({ type, onType }: { type: string; onType: (value: string) => void }) {
  return (
    <div className="flex gap-1 overflow-x-auto pb-1" role="group" aria-label="类型筛选">
      {[
        { value: 'all', label: '全部' },
        ...AI_MODEL_TYPES.map((value) => ({
          value,
          label: AI_MODEL_TYPE_SHORT[value] || value,
        })),
      ].map((item) => (
        <button
          key={item.value}
          type="button"
          aria-pressed={type === item.value}
          data-testid={`ai-picker-type-${item.value}`}
          className={cn(
            'inline-flex h-8 shrink-0 items-center rounded-xs border px-2 text-meta max-lg:h-10',
            type === item.value
              ? 'border-accent-border bg-accent-soft text-text'
              : 'border-border bg-surface-sunken text-muted hover:text-text',
          )}
          onClick={() => onType(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** 对外名 ≠ 上游名时，行内副标题显示上游模型名；同名不重复展示。 */
function OptionSubtitle({ candidate }: { candidate: PickerCandidate }) {
  if (candidate.mapping === candidate.row.model) return null;
  return (
    <span className="block truncate font-mono text-meta text-muted" title={candidate.row.model}>
      {candidate.row.model}
    </span>
  );
}

/** 禁用原因行：id 由组内行序号生成，供 checkbox aria-describedby 引用。 */
function OptionReason({ candidate, reasonId }: { candidate: PickerCandidate; reasonId: string }) {
  if (!candidate.reason) return null;
  return (
    <span
      id={reasonId}
      className={cn('block text-meta', candidate.reason === '已添加' ? 'text-muted' : 'text-warn')}
    >
      {candidate.reason}
    </span>
  );
}

function PickerOption({
  candidate,
  index,
  checked,
  onToggle,
}: {
  candidate: PickerCandidate;
  /** 组内行序号：原因行的 id 用它生成，避免对外名含空格时拼出非法 id。 */
  index: number;
  checked: boolean;
  onToggle: () => void;
}) {
  const typeLabel = AI_MODEL_TYPE_SHORT[candidate.row.effectiveType] || candidate.row.effectiveType;
  const reasonId = `ai-target-reason-${candidate.resource.id}-${index}`;
  return (
    <li className="border-b border-border-soft last:border-b-0">
      <label className="flex min-h-11 cursor-pointer items-start gap-2 px-3 py-2 hover:bg-surface-hover">
        <input
          type="checkbox"
          className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent-fill)]"
          data-testid={`ai-target-option-${candidate.key}`}
          aria-label={`添加 ${candidate.resource.name} ${candidate.mapping} ${typeLabel}`}
          aria-describedby={candidate.reason ? reasonId : undefined}
          checked={checked}
          disabled={Boolean(candidate.reason)}
          onChange={onToggle}
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span
              className="line-clamp-2 break-all font-mono text-body text-text"
              title={candidate.mapping}
            >
              {candidate.mapping}
            </span>
            <TypeBadge code={candidate.row.effectiveType} label={typeLabel} />
          </span>
          <OptionSubtitle candidate={candidate} />
          <OptionReason candidate={candidate} reasonId={reasonId} />
        </span>
      </label>
    </li>
  );
}

function PickerGroupView({
  group,
  selected,
  onToggle,
}: {
  group: PickerGroup;
  selected: Set<string>;
  onToggle: (key: string) => void;
}) {
  const status: { lamp: LampStatus; text: string } = !group.resource.enabled
    ? { lamp: 'error', text: '停用' }
    : hasKeyOf(group.resource)
      ? { lamp: 'ok', text: '可用' }
      : { lamp: 'warn', text: '无密钥' };
  return (
    <section data-testid={`ai-picker-group-${group.resource.id}`}>
      <header className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-y border-border-soft bg-surface-sunken px-3 py-1.5 first:border-t-0">
        <span
          className="min-w-0 truncate text-body font-medium text-text"
          title={group.resource.name}
        >
          {group.resource.name}
        </span>
        <StatusLamp status={status.lamp} label={status.text} />
      </header>
      <ul>
        {group.candidates.map((candidate, index) => (
          <PickerOption
            key={candidate.key}
            candidate={candidate}
            index={index}
            checked={selected.has(candidate.key)}
            onToggle={() => onToggle(candidate.key)}
          />
        ))}
      </ul>
    </section>
  );
}

function PickerEmpty({ kind, onClear }: { kind: 'resources' | 'filter'; onClear: () => void }) {
  if (kind === 'resources') {
    return (
      <div className="rounded-md border border-border-soft bg-surface-sunken px-4 py-6 text-center">
        <p className="text-body text-text">还没有 AI 模型资源。</p>
        <p className="text-meta text-muted">
          先在
          <a className="underline underline-offset-2 hover:text-text" href="#/resources">
            资源页
          </a>
          创建 AI 模型资源。
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-2 rounded-md border border-border-soft bg-surface-sunken px-4 py-6 text-center">
      <p className="text-body text-text">没有匹配的对外名。</p>
      <Button variant="secondary" size="sm" onClick={onClear}>
        清除筛选
      </Button>
    </div>
  );
}

export function PickerFooter({
  count,
  onCancel,
  onConfirm,
}: {
  count: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <DialogFooter>
      <span className="mr-auto font-mono text-meta text-muted num">已选 {count} 个</span>
      <Button variant="secondary" onClick={onCancel}>
        取消
      </Button>
      <Button variant="primary" disabled={count === 0} onClick={onConfirm}>
        添加 {count} 个目标
      </Button>
    </DialogFooter>
  );
}

function PickerResults({
  filtered,
  selected,
  onToggle,
  onClear,
}: {
  filtered: PickerGroup[];
  selected: Set<string>;
  onToggle: (key: string) => void;
  onClear: () => void;
}) {
  if (!filtered.length) return <PickerEmpty kind="filter" onClear={onClear} />;
  return (
    <div
      data-testid="ai-target-picker-list"
      className="min-h-0 overflow-y-auto overscroll-contain rounded-md border border-border-soft bg-surface"
    >
      {filtered.map((group) => (
        <PickerGroupView
          key={group.resource.id}
          group={group}
          selected={selected}
          onToggle={onToggle}
        />
      ))}
    </div>
  );
}

export function PickerContent({
  groups,
  filtered,
  search,
  type,
  selected,
  onSearch,
  onType,
  onToggle,
  onClear,
  resourcesState,
}: {
  groups: PickerGroup[];
  filtered: PickerGroup[];
  search: string;
  type: string;
  selected: Set<string>;
  onSearch: (value: string) => void;
  onType: (value: string) => void;
  onToggle: (key: string) => void;
  onClear: () => void;
  resourcesState?: AggregateResourcesState;
}) {
  if (resourcesState?.loading) {
    return <LoadingState variant="table" rows={4} label="正在加载模型资源" />;
  }
  if (resourcesState?.error) {
    return (
      <ErrorState
        compact
        title="模型资源加载失败"
        message="请重试后再添加目标。"
        onRetry={resourcesState.retry}
      />
    );
  }
  if (!groups.length) return <PickerEmpty kind="resources" onClear={onClear} />;
  return (
    <>
      <div className="flex flex-col gap-2">
        <Input
          aria-label="搜索对外名"
          placeholder="搜索对外名、上游模型或资源"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
        />
        <PickerChips type={type} onType={onType} />
      </div>
      <PickerResults
        filtered={filtered}
        selected={selected}
        onToggle={onToggle}
        onClear={onClear}
      />
    </>
  );
}
