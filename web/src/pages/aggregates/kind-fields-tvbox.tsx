import type { Resource } from '@/pages/aggregates/aggregate-types';
import type { AggregateFormState, TvboxSourceForm } from './aggregate-model';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { FormField } from '@/components/common/form-field';
import { SelectorList, type SelectorOption } from './selector-list';
import { Alert, InlineNote } from './ui-bits';

type Patch = (next: Partial<AggregateFormState>) => void;

function updateSource(
  sources: TvboxSourceForm[],
  index: number,
  patch: Partial<TvboxSourceForm>,
): TvboxSourceForm[] {
  return sources.map((source, position) => (position === index ? { ...source, ...patch } : source));
}

function TvboxSourceFields({
  index,
  source,
  onName,
  onUrl,
}: {
  index: number;
  source: TvboxSourceForm;
  onName: (value: string) => void;
  onUrl: (value: string) => void;
}) {
  return (
    <>
      <FormField label="名称" htmlFor={`tvbox-source-name-${index}`} hideLabel>
        <Input
          id={`tvbox-source-name-${index}`}
          value={source.name}
          placeholder="源名称"
          onChange={(event) => onName(event.target.value)}
        />
      </FormField>
      <FormField label="URL" htmlFor={`tvbox-source-url-${index}`} hideLabel>
        <Input
          id={`tvbox-source-url-${index}`}
          value={source.url}
          placeholder="https://example.com/tvbox.json"
          spellCheck={false}
          onChange={(event) => onUrl(event.target.value)}
        />
      </FormField>
    </>
  );
}

function TvboxSourceRow({
  index,
  source,
  onChange,
  onRemove,
}: {
  index: number;
  source: TvboxSourceForm;
  onChange: (patch: Partial<TvboxSourceForm>) => void;
  onRemove: () => void;
}) {
  return (
    <div className="grid gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto_auto] sm:items-end">
      <TvboxSourceFields
        index={index}
        source={source}
        onName={(name) => onChange({ name })}
        onUrl={(url) => onChange({ url })}
      />
      <label
        htmlFor={`tvbox-source-enabled-${index}`}
        className="flex min-h-10 items-center gap-2 text-meta text-muted"
      >
        <Switch
          id={`tvbox-source-enabled-${index}`}
          checked={source.enabled}
          onCheckedChange={(checked) => onChange({ enabled: checked === true })}
          aria-label="启用该源"
        />
        启用
      </label>
      <Button variant="danger-outline" size="sm" onClick={onRemove}>
        移除
      </Button>
    </div>
  );
}

function TvboxRemoteSources({ form, patch }: { form: AggregateFormState; patch: Patch }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-label font-semibold text-text">远程源</div>
          <p className="text-meta text-muted">支持多仓索引或单配置 URL，最多 20 个。</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={form.tvboxSources.length >= 20}
          onClick={() =>
            patch({ tvboxSources: [...form.tvboxSources, { name: '', url: '', enabled: true }] })
          }
        >
          添加源
        </Button>
      </div>
      {form.tvboxSources.length === 0 ? (
        <Alert tone="info">尚未添加远程源，可以只选择下方 TVBox 资源。</Alert>
      ) : null}
      {form.tvboxSources.map((source, index) => (
        <TvboxSourceRow
          key={index}
          index={index}
          source={source}
          onChange={(values) =>
            patch({ tvboxSources: updateSource(form.tvboxSources, index, values) })
          }
          onRemove={() =>
            patch({
              tvboxSources: form.tvboxSources.filter((_source, position) => position !== index),
            })
          }
        />
      ))}
    </div>
  );
}

export function TvboxFields({
  form,
  patch,
  resources,
  resourcesState,
}: {
  form: AggregateFormState;
  patch: Patch;
  resources: Resource[];
  resourcesState?: { loading: boolean; error: boolean };
}) {
  const options: SelectorOption[] = resources
    .filter((resource) => resource.kind === 'tvbox_json')
    .map((resource) => ({
      id: resource.id,
      label: resource.name,
      disabledReason: resource.enabled ? undefined : '资源停用，暂不参与聚合',
    }));
  const resourcesKnown = !resourcesState || (!resourcesState.loading && !resourcesState.error);
  const byId = new Map(resources.map((resource) => [resource.id, resource]));
  const partialMembers =
    resourcesKnown &&
    form.tvboxResourceIds.length > 0 &&
    form.tvboxResourceIds.some((id) => {
      const resource = byId.get(id);
      return !resource || resource.kind !== 'tvbox_json' || resource.enabled === false;
    });
  return (
    <div className="flex flex-col gap-4">
      <TvboxRemoteSources form={form} patch={patch} />
      <div>
        <div className="mb-1 text-label font-semibold text-text">TVBox 资源</div>
        {partialMembers ? (
          <Alert tone="warn" title="部分成员不可用" className="mb-2">
            停用或缺失的成员会在生成时跳过，公开输出标记为部分结果。
          </Alert>
        ) : null}
        <SelectorList
          options={options}
          selected={form.tvboxResourceIds}
          onChange={(next) => patch({ tvboxResourceIds: next.map(Number) })}
          testId="aggregate-tvbox-resources"
        />
        <InlineNote>按资源内部 ID 关联；多仓库会在生成时合并。</InlineNote>
      </div>
      <InlineNote>缓存异常只影响读取，不影响保存。</InlineNote>
    </div>
  );
}
