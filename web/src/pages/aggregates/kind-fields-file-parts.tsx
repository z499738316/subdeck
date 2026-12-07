import * as React from 'react';
import { InlineError } from '@/components/common/inline-error';
import { LoadingState } from '@/components/common/loading-state';
import { FormField } from '@/components/common/form-field';
import {
  FILE_FORMATS,
  FILE_FORMAT_LABELS,
  type AggregateFormState,
  type AggregateResourcesState,
  type FileFormat,
} from './aggregate-model';
import { InlineNote } from './ui-bits';
import { handleRadioKeyDown } from '@/lib/radio-group-keys';

function formatCountText(
  format: FileFormat,
  count: number,
  allDisabled: boolean,
  resourcesState?: AggregateResourcesState,
): string | null {
  if (resourcesState?.loading) return '正在加载资源…';
  if (resourcesState?.error) return null;
  const label = FILE_FORMAT_LABELS[format];
  if (!count) return `当前没有 ${label} 资源。`;
  if (allDisabled) return `当前 ${count} 个 ${label} 资源均停用。`;
  return `当前有 ${count} 个 ${label} 资源可选。`;
}

export function FileFormatChoices({
  form,
  locked,
  error,
  formatRef,
  onFormat,
}: {
  form: AggregateFormState;
  locked: boolean;
  error?: string;
  formatRef: React.RefObject<HTMLButtonElement | null>;
  onFormat: (format: FileFormat) => void;
}) {
  const formatKeys = FILE_FORMATS.map((item) => item.value);
  return (
    <FormField
      label="文件格式"
      htmlFor="file-format"
      required
      hint="决定可选资源与公开后缀。"
      error={error}
    >
      <div
        role="radiogroup"
        aria-label="文件格式"
        className="inline-flex w-full max-w-[420px] rounded-sm border border-border-soft bg-surface p-0.5"
      >
        {FILE_FORMATS.map((item, index) => {
          const active = form.fileFormat === item.value;
          return (
            <button
              key={item.value}
              ref={index === 0 ? formatRef : undefined}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              disabled={locked}
              onClick={() => onFormat(item.value)}
              onKeyDown={(event) =>
                handleRadioKeyDown(event, formatKeys, form.fileFormat, onFormat)
              }
              className={
                active
                  ? 'flex h-11 min-w-0 flex-1 flex-col items-center justify-center rounded-xs bg-accent-soft px-3 text-center text-accent'
                  : 'flex h-11 min-w-0 flex-1 flex-col items-center justify-center rounded-xs px-3 text-center text-muted hover:bg-surface-hover hover:text-text disabled:cursor-not-allowed disabled:opacity-60'
              }
            >
              <span className="text-label font-semibold">{item.label}</span>
              <span className="max-w-full truncate text-hint text-dim">{item.description}</span>
            </button>
          );
        })}
      </div>
    </FormField>
  );
}

export function FileFormatMeta({
  format,
  count,
  allDisabled,
  locked,
  resourcesState,
}: {
  format: FileFormat;
  count: number;
  allDisabled: boolean;
  locked: boolean;
  resourcesState?: AggregateResourcesState;
}) {
  const countText = formatCountText(format, count, allDisabled, resourcesState);
  return (
    <>
      {locked ? <InlineNote>格式创建后不可更改；如需另一种格式请新建聚合。</InlineNote> : null}
      {countText ? <InlineNote>{countText}</InlineNote> : null}
      {format === 'raw' ? <InlineNote>raw 对应资源页的“通用”类型。</InlineNote> : null}
    </>
  );
}

export function FileResourceNotice({
  format,
  resourcesState,
  showEmpty,
}: {
  format: FileFormat;
  resourcesState?: AggregateResourcesState;
  showEmpty: boolean;
}) {
  const label = FILE_FORMAT_LABELS[format];
  if (resourcesState?.loading) {
    return (
      <>
        <LoadingState variant="table" rows={3} label="正在加载资源…" />
        <p role="status" className="text-meta text-muted">
          正在加载资源…
        </p>
      </>
    );
  }
  if (resourcesState?.error) {
    return (
      <>
        <InlineError
          message="资源列表加载失败"
          onRetry={resourcesState.retry}
          testId="file-resources-error-inline"
        />
        <p className="text-meta text-warn">资源列表未加载，保存时由服务端校验。</p>
      </>
    );
  }
  if (!showEmpty) return null;
  return (
    <>
      <p className="text-meta text-muted">没有可选的 {label} 资源</p>
      <p className="text-meta text-muted">先在资源页新建 {label} 资源。</p>
    </>
  );
}
