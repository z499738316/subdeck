import { useId, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { HostFormTagChip } from './host-tag-chip';
import { validateTagDraft } from './hosts-model';

const MAX_TAGS = 3;

function TagChips({ tags, onRemove }: { tags: string[]; onRemove: (tag: string) => void }) {
  if (!tags.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {tags.map((tag) => (
        <HostFormTagChip key={tag} tag={tag} onRemove={() => onRemove(tag)} />
      ))}
    </div>
  );
}

function TagDraftRow({
  draft,
  error,
  atLimit,
  disabled,
  inputId,
  onDraftChange,
  onAdd,
}: {
  draft: string;
  error: string | null;
  atLimit: boolean;
  disabled: boolean;
  inputId: string;
  onDraftChange: (value: string) => void;
  onAdd: () => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Input
        id={inputId}
        data-testid="field-host-tag-input"
        value={draft}
        maxLength={16}
        placeholder={atLimit ? '已达上限' : '输入标签后按 Enter'}
        disabled={disabled || atLimit}
        aria-invalid={error ? true : undefined}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            onAdd();
          }
        }}
      />
      <Button
        variant="secondary"
        disabled={disabled || atLimit}
        onClick={onAdd}
        className="gap-1.5"
      >
        <Plus aria-hidden className="size-4" />
        添加
      </Button>
    </div>
  );
}

function TagHeader({ inputId, count }: { inputId: string; count: number }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <label htmlFor={inputId} className="text-label font-medium text-text-soft">
        标签
      </label>
      <span className="font-mono text-hint text-dim num">
        {count} / {MAX_TAGS}
      </span>
    </div>
  );
}

/** 标签输入：0–3 个、trim 1–16、大小写不敏感去重；Enter 或「添加」；3 个后禁用。 */
export function HostTagInput({
  tags,
  error,
  disabled,
  onChange,
}: {
  tags: string[];
  error: string | null;
  disabled: boolean;
  onChange: (tags: string[]) => void;
}) {
  const [draft, setDraft] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);
  const inputId = useId();
  const atLimit = tags.length >= MAX_TAGS;
  const shownError = error ?? draftError;

  const add = () => {
    const result = validateTagDraft(draft, tags);
    if (!result.ok) {
      setDraftError(result.error ?? '标签不合法');
      return;
    }
    onChange([...tags, result.tag as string]);
    setDraft('');
    setDraftError(null);
  };

  const remove = (tag: string) => {
    setDraftError(null);
    onChange(tags.filter((item) => item !== tag));
  };

  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="field-host-tags">
      <TagHeader inputId={inputId} count={tags.length} />
      <TagChips tags={tags} onRemove={remove} />
      <TagDraftRow
        draft={draft}
        error={shownError}
        atLimit={atLimit}
        disabled={disabled}
        inputId={inputId}
        onDraftChange={(value) => {
          setDraft(value);
          setDraftError(null);
        }}
        onAdd={add}
      />
      <p className="text-hint text-dim">
        {atLimit ? '最多 3 个标签；删除后可继续添加。' : '最多 3 个，每个 1–16 字符。'}
      </p>
      {shownError ? (
        <p role="alert" className="text-meta text-danger">
          {shownError}
        </p>
      ) : null}
    </div>
  );
}
