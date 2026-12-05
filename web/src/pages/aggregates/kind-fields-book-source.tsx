import * as React from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { Resource } from '@/pages/aggregates/aggregate-types';
import type { AggregateFormState } from './aggregate-model';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/common/form-field';
import { NativeSelect } from '@/components/ui/input';
import { SelectorList, type SelectorOption } from './selector-list';
import { Alert, InlineNote } from './ui-bits';

type Patch = (next: Partial<AggregateFormState>) => void;

function BookSourceModes({ form, patch }: { form: AggregateFormState; patch: Patch }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField label="包含方式" htmlFor="agg-book-mode">
        <NativeSelect
          id="agg-book-mode"
          value={form.bookSourceMode}
          onChange={(event) =>
            patch({ bookSourceMode: event.target.value === 'all' ? 'all' : 'selected' })
          }
        >
          <option value="all">自动包含全部书源</option>
          <option value="selected">手动选择书源合集</option>
        </NativeSelect>
      </FormField>
      <FormField label="健康过滤" htmlFor="agg-book-health">
        <NativeSelect
          id="agg-book-health"
          value={form.bookSourceHealth}
          onChange={(event) =>
            patch({
              bookSourceHealth: event.target.value === 'reachable' ? 'reachable' : 'all',
            })
          }
        >
          <option value="all">全部书源</option>
          <option value="reachable">排除疑似失效</option>
        </NativeSelect>
      </FormField>
    </div>
  );
}

function BookPreview({
  preview,
  error,
  busy,
  onPreview,
}: {
  preview: string;
  error: string;
  busy: boolean;
  onPreview: () => void;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" loading={busy} onClick={onPreview}>
          预览合并结果
        </Button>
        <InlineNote>预览不会修改任何书源。</InlineNote>
      </div>
      {error ? (
        <Alert tone="danger" title="预览失败">
          {error}
        </Alert>
      ) : null}
      {preview ? (
        <pre className="max-h-52 overflow-auto rounded-sm border border-border-soft bg-code-bg p-3 font-mono text-meta text-text-soft">
          {preview}
        </pre>
      ) : null}
    </>
  );
}

function bookSourceOptions(resources: Resource[]): SelectorOption[] {
  return resources
    .filter((resource) => resource.kind === 'legado_book_source')
    .map((resource) => ({
      id: resource.id,
      label: resource.name,
      disabledReason: resource.enabled ? undefined : '资源停用，暂不参与聚合',
    }));
}

function bookSourceSelection(form: AggregateFormState, patch: Patch, options: SelectorOption[]) {
  if (form.bookSourceMode === 'all') {
    return (
      <Alert tone="info" title="自动模式">
        保存后动态读取全部书源合集，之后新增的书源会自动加入；当前无需勾选。
      </Alert>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <SelectorList
        options={options}
        selected={form.bookSourceIds}
        onChange={(next) => patch({ bookSourceIds: next.map(Number) })}
        testId="aggregate-book-sources"
      />
      <InlineNote>按资源内部 ID 关联；重命名不影响成员。</InlineNote>
    </div>
  );
}

export function BookSourceFields({
  form,
  patch,
  resources,
}: {
  form: AggregateFormState;
  patch: Patch;
  resources: Resource[];
}) {
  const [preview, setPreview] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const options: SelectorOption[] = bookSourceOptions(resources);

  const runPreview = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await api.bookSourceAggregatePreview({
        mode: form.bookSourceMode,
        resourceIds: form.bookSourceIds.join(','),
        healthFilter: form.bookSourceHealth,
      });
      setPreview(JSON.stringify(result.data, null, 2));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <BookSourceModes form={form} patch={patch} />
      {bookSourceSelection(form, patch, options)}
      <BookPreview
        preview={preview}
        error={error}
        busy={busy}
        onPreview={() => void runPreview()}
      />
    </div>
  );
}
