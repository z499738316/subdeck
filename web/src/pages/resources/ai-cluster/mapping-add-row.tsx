/*
 * 模型映射添加表单：原始 Input + 替换 Select（只列已有模型行）+ 添加映射。
 * 原始默认=选中替换名（占用时 -2/-3…）；未手改时随替换更新；
 * 校验在行内提示，添加后清搜索并把焦点放到新行。
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { nextAvailableMappingName, validateMappingName } from '@/lib/ai-model-mappings';
import type { AiModelRowValues } from '../ai-model/schema';
import { defaultOriginalName, modelOptionLabel, usedMappingNames } from './mapping-options';
import { flatMappingRows } from './mapping-table';
import type { ClusterEditor } from './use-cluster-editor';

interface AddDraft {
  target: number;
  value: string;
  error: string | null;
  suggestion: string;
  disabled: boolean;
}

function addDraftState(
  models: AiModelRowValues[],
  targetIndex: number,
  originalDraft: string | null,
): AddDraft {
  const target = models.length ? Math.min(Math.max(targetIndex, 0), models.length - 1) : -1;
  const value = originalDraft ?? (target >= 0 ? defaultOriginalName(models, target) : '');
  const trimmed = value.trim();
  const formatError = target >= 0 ? validateMappingName(trimmed) : null;
  const duplicateIndex =
    !formatError && trimmed
      ? flatMappingRows(models).findIndex((row) => String(row.original ?? '').trim() === trimmed)
      : -1;
  const error =
    target < 0
      ? null
      : (formatError ?? (duplicateIndex >= 0 ? `与第 ${duplicateIndex + 1} 行重复` : null));
  const rawSuggestion = error
    ? nextAvailableMappingName(
        trimmed || String(models[target]?.model ?? '').trim() || 'model',
        usedMappingNames(models),
      )
    : '';
  const suggestion =
    rawSuggestion && validateMappingName(rawSuggestion) === null && rawSuggestion !== trimmed
      ? rawSuggestion
      : '';
  return { target, value, error, suggestion, disabled: Boolean(error) || target < 0 };
}

function commitAddMapping(editor: ClusterEditor, target: number, name: string): number {
  const before = (editor.form.getValues('models') ?? [])[target]?.mappings.length ?? 0;
  editor.addMapping(target);
  editor.setMappingValue(target, before, name);
  return before;
}

function AddMappingInput({
  value,
  error,
  suggestion,
  onChange,
}: {
  value: string;
  error: string | null;
  suggestion: string;
  onChange: (value: string) => void;
}) {
  const errorId = 'mapping-add-error';
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <Input
        data-testid="mapping-add-original"
        value={value}
        spellCheck={false}
        placeholder="原始模型"
        aria-label="新映射的原始模型"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <div
          id={errorId}
          role="alert"
          data-testid="mapping-add-error"
          className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-danger"
        >
          <span>{error}</span>
          {suggestion ? (
            <Button
              variant="ghost"
              size="sm"
              data-testid="mapping-add-suggest"
              onClick={() => onChange(suggestion)}
            >
              使用 {suggestion}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function AddMappingTargetSelect({
  editor,
  models,
  duplicates,
  value,
  onChange,
}: {
  editor: ClusterEditor;
  models: AiModelRowValues[];
  duplicates: Set<string>;
  value: number;
  onChange: (index: number) => void;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <NativeSelect
        data-testid="mapping-add-replacement"
        aria-label="新映射的替换模型"
        value={value >= 0 ? String(value) : ''}
        onChange={(event) => onChange(Number(event.target.value))}
      >
        {models.map((_, index) => (
          <option key={index} value={String(index)}>
            {modelOptionLabel(models, index, editor.resourceType, duplicates)}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

export function AddMappingForm({
  editor,
  models,
  duplicates,
}: {
  editor: ClusterEditor;
  models: AiModelRowValues[];
  duplicates: Set<string>;
}) {
  const [targetIndex, setTargetIndex] = useState(0);
  const [originalDraft, setOriginalDraft] = useState<string | null>(null);
  const draft = addDraftState(models, targetIndex, originalDraft);
  const submit = () => {
    if (draft.disabled) return;
    const target = draft.target;
    const newIndex = commitAddMapping(editor, target, draft.value.trim());
    setOriginalDraft(null);
    editor.clearMappingQuery();
    window.setTimeout(() => {
      document
        .querySelector<HTMLElement>(
          `[data-model-index="${target}"][data-mapping-index="${newIndex}"] input`,
        )
        ?.focus();
    }, 0);
  };
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5 md:flex-row md:items-start">
      <AddMappingInput
        value={draft.value}
        error={draft.error}
        suggestion={draft.suggestion}
        onChange={setOriginalDraft}
      />
      <AddMappingTargetSelect
        editor={editor}
        models={models}
        duplicates={duplicates}
        value={draft.target}
        onChange={setTargetIndex}
      />
      <Button
        variant="secondary"
        size="md"
        className="max-md:w-full md:shrink-0"
        data-testid="mapping-add-submit"
        disabled={draft.disabled}
        onClick={submit}
      >
        添加映射
      </Button>
    </div>
  );
}
