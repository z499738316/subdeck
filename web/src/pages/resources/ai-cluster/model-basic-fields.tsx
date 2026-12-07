/*
 * 模型抽屉 · 基础：上游模型名 / 类型（radio chips）/ 启用。
 * 旧行 type==='' 时预选有效类型并提示「保存后固定到本模型」；不提供继承选项。
 */
import type { KeyboardEvent } from 'react';
import { FormField } from '@/components/common/form-field';
import { handleRadioKeyDown } from '@/lib/radio-group-keys';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { AI_MODEL_TYPES, AI_MODEL_TYPE_SHORT } from '@/lib/ai-models';
import { cn } from '@/lib/utils';
import type { ClusterEditor } from './use-cluster-editor';

function TypeChip({
  selected,
  label,
  onClick,
  testId,
  tabIndex,
  onKeyDown,
}: {
  selected: boolean;
  label: string;
  onClick: () => void;
  testId: string;
  tabIndex: number;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      tabIndex={tabIndex}
      data-testid={testId}
      onClick={onClick}
      onKeyDown={onKeyDown}
      className={cn(
        'min-h-10 min-w-0 rounded-sm border px-2 py-1.5 text-left text-label transition-colors',
        selected
          ? 'border-accent-border bg-accent-soft font-medium text-text'
          : 'border-border bg-surface-sunken text-muted hover:border-border-control hover:text-text',
      )}
    >
      {label}
    </button>
  );
}

function TypeHint({ editor }: { editor: ClusterEditor }) {
  if (!editor.drawer.draft || editor.drawer.draft.type !== '') return null;
  return <p className="text-meta text-muted">保存后固定到本模型</p>;
}

function TypeChoices({ editor }: { editor: ClusterEditor }) {
  const drawer = editor.drawer;
  const effectiveType = drawer.effectiveType;
  const typeKeys = [...AI_MODEL_TYPES];
  return (
    <div>
      <span id="drawer-type-label" className="text-label font-medium text-text-soft">
        类型
      </span>
      <div
        id="drawer-type-group"
        role="radiogroup"
        aria-labelledby="drawer-type-label"
        tabIndex={-1}
        className="mt-1 grid grid-cols-2 gap-1.5 md:grid-cols-4"
      >
        {AI_MODEL_TYPES.map((type) => (
          <TypeChip
            key={type}
            selected={effectiveType === type}
            label={AI_MODEL_TYPE_SHORT[type] ?? type}
            testId={`model-drawer-type-${type}`}
            tabIndex={effectiveType === type ? 0 : -1}
            onClick={() => drawer.requestTypeChange(type)}
            onKeyDown={(event) =>
              handleRadioKeyDown(event, typeKeys, effectiveType, drawer.requestTypeChange)
            }
          />
        ))}
      </div>
      <TypeHint editor={editor} />
      {drawer.errors.basicFields.type ? (
        <p role="alert" className="mt-1 text-meta text-danger">
          {drawer.errors.basicFields.type}
        </p>
      ) : null}
    </div>
  );
}

function ModelNameField({ editor }: { editor: ClusterEditor }) {
  const error = editor.drawer.errors.basicFields.model;
  return (
    <FormField
      label="上游模型名"
      htmlFor="model-drawer-name"
      required
      error={error}
      hint="实际发给上游的模型名"
    >
      <Input
        id="model-drawer-name"
        data-testid="model-drawer-name"
        value={editor.drawer.draft?.model ?? ''}
        spellCheck={false}
        maxLength={200}
        placeholder="例如 glm-5"
        onChange={(event) => editor.drawer.update({ model: event.target.value })}
        className="font-mono"
      />
    </FormField>
  );
}

function EnabledField({ editor }: { editor: ClusterEditor }) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <div className="min-w-0">
        <Label htmlFor="model-drawer-enabled" className="text-label font-medium text-text-soft">
          启用
        </Label>
        <p className="mt-0.5 text-meta text-muted">停用后全部对外名失效。</p>
      </div>
      <Switch
        id="model-drawer-enabled"
        aria-label="启用模型"
        data-testid="model-drawer-enabled"
        checked={editor.drawer.draft?.enabled ?? true}
        onCheckedChange={(value) => editor.drawer.update({ enabled: value })}
      />
    </div>
  );
}

export function ModelBasicFields({ editor }: { editor: ClusterEditor }) {
  if (!editor.drawer.draft) return null;
  return (
    <section aria-label="基础" className="flex flex-col gap-3 border-b border-border-soft pb-4">
      <h3 className="text-label font-semibold text-text-soft">基础</h3>
      <ModelNameField editor={editor} />
      <TypeChoices editor={editor} />
      <EnabledField editor={editor} />
    </section>
  );
}
