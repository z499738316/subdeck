import * as React from 'react';
import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import { formatBytes } from '@/lib/format';
import {
  asNumberArray,
  fileFieldErrors,
  fileFormatOf,
  fileResourceKind,
  FILE_FORMAT_LABELS,
  type AggregateFormState,
  type AggregateResourcesState,
  type FileFormat,
} from './aggregate-model';
import { FileFormatChoices, FileFormatMeta, FileResourceNotice } from './kind-fields-file-parts';
import { SelectorList, type SelectorOption } from './selector-list';
import { Alert, InlineNote } from './ui-bits';

export { FilePublicLinkNote } from './file-public-link-note';

type Patch = (next: Partial<AggregateFormState>) => void;

const FILE_TEST_ID = 'aggregate-file-resources';

function resourceSummaryMeta(resource: Resource, format: FileFormat): string {
  if (format === 'opml') {
    return typeof resource.stats?.feeds === 'number'
      ? `OPML · ${resource.stats.feeds} 个订阅`
      : 'OPML 资源';
  }
  const entries = resource.stats?.entries;
  const bytes = resource.stats?.bytes;
  return typeof entries === 'number' && typeof bytes === 'number'
    ? `raw · ${entries} 行 · ${formatBytes(bytes)}`
    : 'raw 资源';
}

function resourceDetail(resource: Resource): React.ReactNode {
  return (
    <>
      <span className="block text-meta text-muted">
        {resource.sourceUrl ? '第三方' : '自定义'} · {resource.enabled ? '启用' : '停用'}
      </span>
      {resource.sourceError ? (
        <span className="block text-meta text-warn">来源更新失败</span>
      ) : null}
    </>
  );
}

function candidateOption(resource: Resource, format: FileFormat): SelectorOption {
  return {
    id: resource.id,
    label: resource.name,
    meta: resourceSummaryMeta(resource, format),
    disabledReason: resource.enabled ? undefined : '资源停用，启用后才能选择。',
    detail: resourceDetail(resource),
    selectedStatus: resource.enabled ? '启用' : '停用，生成时会跳过',
  };
}

function candidateOptions(resources: Resource[], format: FileFormat): SelectorOption[] {
  return resources
    .filter((resource) => resource.kind === fileResourceKind(format))
    .map((resource) => candidateOption(resource, format));
}

function selectedExtras(
  selectedIds: number[],
  resources: Resource[],
  format: FileFormat,
  known: boolean,
): SelectorOption[] {
  const candidates = new Set(
    resources.filter((resource) => resource.kind === fileResourceKind(format)).map((r) => r.id),
  );
  const byId = new Map(resources.map((resource) => [resource.id, resource]));
  return selectedIds
    .filter((id) => !candidates.has(id))
    .map((id) => {
      if (!known) return { id, label: `资源 #${id}`, hideInList: true };
      const resource = byId.get(id);
      return resource
        ? {
            id,
            label: resource.name,
            selectedStatus: '不匹配',
            selectedTone: 'danger' as const,
            hideInList: true,
          }
        : {
            id,
            label: `资源 #${id}`,
            selectedStatus: '已移除',
            selectedTone: 'danger' as const,
            hideInList: true,
          };
    });
}

function useFileFieldDerived({
  form,
  resources,
  resourcesState,
  showErrors,
  existing,
}: {
  form: AggregateFormState;
  resources: Resource[];
  resourcesState?: AggregateResourcesState;
  showErrors: boolean;
  existing?: Aggregate | null;
}) {
  const format = fileFormatOf(form.fileFormat);
  const locked = Boolean(existing);
  const known = !resourcesState || (!resourcesState.loading && !resourcesState.error);
  const candidates = resources.filter((resource) => resource.kind === fileResourceKind(format));
  const allDisabled = candidates.length > 0 && candidates.every((resource) => !resource.enabled);
  const selectedIds = asNumberArray(form.fileResourceIds);
  const options = [
    ...candidateOptions(resources, format),
    ...selectedExtras(selectedIds, resources, format, known),
  ];
  const resolved = known
    ? selectedIds.map((id) => resources.find((resource) => resource.id === id))
    : [];
  const allSelectedDisabled =
    known &&
    selectedIds.length > 0 &&
    resolved.every(
      (resource) =>
        resource && resource.enabled === false && resource.kind === fileResourceKind(format),
    );
  const fieldErrors = fileFieldErrors(form, known ? resources : null);
  // 已删除/格式不匹配随数据加载立即提示；空选择只在尝试保存后提示。
  const errors = {
    format: fieldErrors.format,
    resources: selectedIds.length === 0 && !showErrors ? undefined : fieldErrors.resources,
  };
  return {
    format,
    locked,
    known,
    candidates,
    allDisabled,
    allSelectedDisabled,
    selectedIds,
    options,
    errors,
  };
}

function useFileFocus({
  showErrors,
  errors,
  selectedIds,
  formatRef,
  listRef,
}: {
  showErrors: boolean;
  errors: { format?: string; resources?: string };
  selectedIds: number[];
  formatRef: React.RefObject<HTMLButtonElement | null>;
  listRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { format: formatError, resources: resourcesError } = errors;
  const firstId = selectedIds[0];
  React.useEffect(() => {
    if (!showErrors) return;
    if (formatError) {
      formatRef.current?.focus();
      return;
    }
    if (!resourcesError) return;
    const checkbox = firstId
      ? document.getElementById(`selector-${FILE_TEST_ID}-${firstId}`)
      : null;
    const removeButton = listRef.current?.querySelector<HTMLButtonElement>(
      'ol li button[aria-label^="移除"]',
    );
    (checkbox ?? removeButton ?? listRef.current)?.focus();
  }, [showErrors, formatError, resourcesError, firstId, formatRef, listRef]);
}

function useFileFieldModel({
  form,
  patch,
  resources,
  resourcesState,
  showErrors,
  existing,
}: {
  form: AggregateFormState;
  patch: Patch;
  resources: Resource[];
  resourcesState?: AggregateResourcesState;
  showErrors: boolean;
  existing?: Aggregate | null;
}) {
  const derived = useFileFieldDerived({ form, resources, resourcesState, showErrors, existing });
  const [clearedWarning, setClearedWarning] = React.useState(false);
  const formatRef = React.useRef<HTMLButtonElement | null>(null);
  const listRef = React.useRef<HTMLDivElement | null>(null);
  useFileFocus({
    showErrors,
    errors: derived.errors,
    selectedIds: derived.selectedIds,
    formatRef,
    listRef,
  });
  React.useEffect(() => {
    if (form.fileResourceIds.length) setClearedWarning(false);
  }, [form.fileResourceIds.length]);
  const changeFormat = (next: FileFormat) => {
    if (derived.locked || next === form.fileFormat) return;
    const hadSelection = form.fileResourceIds.length > 0;
    patch(hadSelection ? { fileFormat: next, fileResourceIds: [] } : { fileFormat: next });
    setClearedWarning(hadSelection);
  };
  return { ...derived, clearedWarning, formatRef, listRef, changeFormat };
}

function FileSelectionGroup({
  model,
  form,
  patch,
  resourcesState,
}: {
  model: ReturnType<typeof useFileFieldModel>;
  form: AggregateFormState;
  patch: Patch;
  resourcesState?: AggregateResourcesState;
}) {
  const { format, candidates, errors, allDisabled, allSelectedDisabled, known, selectedIds } =
    model;
  return (
    <div
      ref={model.listRef}
      tabIndex={-1}
      aria-invalid={errors.resources ? true : undefined}
      aria-describedby={errors.resources ? 'file-resources-error' : undefined}
      className="flex flex-col gap-2 outline-none"
    >
      <div
        role="group"
        aria-label={`${FILE_FORMAT_LABELS[format]} 资源选择`}
        className="flex flex-col gap-2"
      >
        <FileResourceNotice
          format={format}
          resourcesState={resourcesState}
          showEmpty={known && candidates.length === 0}
        />
        <SelectorList
          options={model.options}
          selected={form.fileResourceIds}
          onChange={(next) => patch({ fileResourceIds: next.map(Number) })}
          emptyText={`没有可选的 ${FILE_FORMAT_LABELS[format]} 资源`}
          testId={FILE_TEST_ID}
          reorderable
        />
        {errors.resources ? (
          <p id="file-resources-error" role="alert" className="text-meta text-danger">
            {errors.resources}
          </p>
        ) : null}
        {allDisabled ? (
          <p className="text-meta text-warn">
            当前 {candidates.length} 个 {FILE_FORMAT_LABELS[format]} 资源均停用。
          </p>
        ) : null}
        {allSelectedDisabled ? (
          <p className="text-meta text-warn">所选资源均停用；生成时会返回 502。</p>
        ) : null}
        {selectedIds.length === 1 ? <InlineNote>单资源也可以发布。</InlineNote> : null}
      </div>
    </div>
  );
}

export function FileFields({
  form,
  patch,
  resources,
  resourcesState,
  showErrors = false,
  existing,
}: {
  form: AggregateFormState;
  patch: Patch;
  resources: Resource[];
  resourcesState?: AggregateResourcesState;
  showErrors?: boolean;
  existing?: Aggregate | null;
}) {
  const model = useFileFieldModel({
    form,
    patch,
    resources,
    resourcesState,
    showErrors,
    existing,
  });
  const { format, candidates, allDisabled, locked, clearedWarning, errors } = model;
  return (
    <div className="flex flex-col gap-3">
      <FileFormatChoices
        form={form}
        locked={locked}
        error={errors.format}
        formatRef={model.formatRef}
        onFormat={model.changeFormat}
      />
      <FileFormatMeta
        format={format}
        count={candidates.length}
        allDisabled={allDisabled}
        locked={locked}
        resourcesState={resourcesState}
      />
      {clearedWarning ? <Alert tone="warn">已清空所选资源：OPML 与 raw 不能混选。</Alert> : null}
      <FileSelectionGroup model={model} form={form} patch={patch} resourcesState={resourcesState} />
      <InlineNote>
        {format === 'opml'
          ? '按选择顺序合并；相同 xmlUrl 只保留首次出现。'
          : '按选择顺序拼接；片段之间不足一个换行时自动补一个。'}
      </InlineNote>
      <InlineNote>按资源内部 ID 关联；顺序即发布顺序。</InlineNote>
    </div>
  );
}
