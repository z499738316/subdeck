import type { BookSourceAggregateResponse } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { aggregateErrorDescription } from '@/lib/aggregate-error-copy';
import type { Resource } from '@/pages/aggregates/aggregate-types';
import type { AggregateFormState } from './aggregate-model';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/common/form-field';
import { NativeSelect } from '@/components/ui/input';
import { SelectorList, type SelectorOption } from './selector-list';
import { Alert, InlineNote } from './ui-bits';
import { usePreviewTask } from './use-preview-task';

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
  summary,
  warnings,
  error,
  busy,
  onPreview,
}: {
  summary: string;
  warnings: string[];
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
      {busy ? (
        <p role="status" className="text-meta text-muted">
          正在生成预览…
        </p>
      ) : null}
      {summary ? (
        <div className="flex flex-col gap-2">
          <p className="text-meta text-text-soft">{summary}</p>
          {warnings.length ? (
            <Alert tone="warn" title="生成警告">
              <ul className="list-disc pl-4">
                {warnings.map((item, index) => (
                  <li key={`${item}-${index}`} className="break-words">
                    {item}
                  </li>
                ))}
              </ul>
            </Alert>
          ) : null}
        </div>
      ) : null}
      {!summary && !error && !busy ? <InlineNote>还没有预览结果。</InlineNote> : null}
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
        reorderable
      />
      <InlineNote>按选择顺序合并；重复合集只保留首次。</InlineNote>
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
  const options: SelectorOption[] = bookSourceOptions(resources);
  const inputKey = `${form.bookSourceMode}|${form.bookSourceHealth}|${form.bookSourceIds.join(',')}`;
  const previewTask = usePreviewTask<BookSourceAggregateResponse['data']>(inputKey);
  const runPreview = () =>
    previewTask.run(
      async () =>
        (
          await api.bookSourceAggregatePreview({
            mode: form.bookSourceMode,
            resourceIds: form.bookSourceIds,
            healthFilter: form.bookSourceHealth,
          })
        ).data,
    );
  const stats = previewTask.result?.stats;
  const merged = Number(stats?.merged) || 0;
  const excluded = Number(stats?.excluded) || 0;
  const expired = Number(stats?.expired) || 0;
  const summary = previewTask.result
    ? `合并 ${merged} 个书源 · 排除 ${excluded} 个${expired > 0 ? ` · 到期 ${expired}` : ''}`
    : '';
  const warnings = Array.isArray(previewTask.result?.warnings)
    ? previewTask.result.warnings.map(String)
    : [];
  const error = previewTask.error ? aggregateErrorDescription(previewTask.error, 'preview') : '';

  return (
    <div className="flex flex-col gap-3">
      <BookSourceModes form={form} patch={patch} />
      {bookSourceSelection(form, patch, options)}
      <BookPreview
        summary={summary}
        warnings={warnings}
        error={error}
        busy={previewTask.busy}
        onPreview={() => void runPreview()}
      />
    </div>
  );
}
