import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import type { Resource } from '@/lib/api-types';
import type { AggregateFormState } from './aggregate-model';
import { AI_SCENES, AI_STRATEGIES, modelTypeOf, sceneAccepts } from './aggregate-model';
import { BudgetFields } from './budget-fields';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/common/form-field';
import { Input, NativeSelect } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { SelectorList, type SelectorOption } from './selector-list';
import { Alert, InlineNote } from './ui-bits';

type Patch = (next: Partial<AggregateFormState>) => void;

function move(list: number[], index: number, offset: number): number[] {
  const target = index + offset;
  if (target < 0 || target >= list.length) return list;
  const next = [...list];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

function AiSceneFields({ form, patch }: { form: AggregateFormState; patch: Patch }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField label="网关场景" htmlFor="agg-ai-scene" hint="场景决定可加入的模型类型">
        <NativeSelect
          id="agg-ai-scene"
          value={form.aiScene}
          onChange={(event) =>
            patch({ aiScene: event.target.value, aiModelIds: [], aiWeights: {} })
          }
        >
          {AI_SCENES.map((scene) => (
            <option key={scene.value} value={scene.value}>
              {scene.label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="切换策略" htmlFor="agg-ai-strategy">
        <NativeSelect
          id="agg-ai-strategy"
          value={form.aiStrategy}
          onChange={(event) => patch({ aiStrategy: event.target.value })}
        >
          {AI_STRATEGIES.map((strategy) => (
            <option key={strategy.value} value={strategy.value}>
              {strategy.label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
    </div>
  );
}

function AiWeightField({
  id,
  index,
  weight,
  weightsDisabled,
  onWeight,
}: {
  id: number;
  index: number;
  weight: string;
  weightsDisabled: boolean;
  onWeight: (value: string) => void;
}) {
  return (
    <label
      htmlFor={`ai-model-weight-${id}`}
      className="flex items-center gap-1 text-meta text-muted"
    >
      权重
      <Input
        id={`ai-model-weight-${id}`}
        aria-label={`模型 ${index + 1} 权重`}
        className="w-16"
        inputMode="numeric"
        value={weight}
        disabled={weightsDisabled}
        onChange={(event) => onWeight(event.target.value)}
      />
    </label>
  );
}

function AiOrderActions({
  index,
  count,
  onMove,
  onRemove,
}: {
  index: number;
  count: number;
  onMove: (offset: number) => void;
  onRemove: () => void;
}) {
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="上移"
        disabled={index === 0}
        onClick={() => onMove(-1)}
      >
        <ArrowUp aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="下移"
        disabled={index === count - 1}
        onClick={() => onMove(1)}
      >
        <ArrowDown aria-hidden className="size-3.5" />
      </Button>
      <Button variant="danger-outline" size="icon-sm" aria-label="移除模型" onClick={onRemove}>
        <Trash2 aria-hidden className="size-3.5" />
      </Button>
    </>
  );
}

function AiModelRow({
  id,
  index,
  count,
  resource,
  weight,
  weightsDisabled,
  onWeight,
  onMove,
  onRemove,
}: {
  id: number;
  index: number;
  count: number;
  resource?: Resource;
  weight: string;
  weightsDisabled: boolean;
  onWeight: (value: string) => void;
  onMove: (offset: number) => void;
  onRemove: () => void;
}) {
  return (
    <div className="grid gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto_auto_auto] sm:items-center">
      <span className="font-mono text-meta text-muted">#{index + 1}</span>
      <span className="min-w-0 truncate text-body text-text">
        {resource?.name || `#${id}`}
        <span className="ml-2 font-mono text-meta text-muted">
          {resource ? modelTypeOf(resource) : 'chat'}
        </span>
      </span>
      <AiWeightField
        id={id}
        index={index}
        weight={weight}
        weightsDisabled={weightsDisabled}
        onWeight={onWeight}
      />
      <AiOrderActions index={index} count={count} onMove={onMove} onRemove={onRemove} />
    </div>
  );
}

function AiAlerts({
  duplicates,
  readyCount,
  count,
}: {
  duplicates: string[];
  readyCount: number;
  count: number;
}) {
  return (
    <>
      {duplicates.length ? (
        <Alert tone="warn" title="存在同名模型">
          {duplicates.join('、')} 可能让客户端无法区分，请调整权重或移除重复项。
        </Alert>
      ) : null}
      {count > 20 ? (
        <Alert tone="warn" title="模型数量较多">
          建议聚合内不超过 20 个模型。
        </Alert>
      ) : null}
      {readyCount === 0 && count ? (
        <Alert tone="warn" title="暂无可用模型">
          已选模型都缺少 Key 或已停用，网关请求会失败。
        </Alert>
      ) : null}
    </>
  );
}

function buildOptions(compatible: Resource[]): SelectorOption[] {
  return compatible.map((resource) => {
    const reasons = [
      resource.enabled ? '' : '模型已停用，暂不参与网关',
      resource.ai?.hasKey || resource.ai?.auth === 'none' ? '' : '缺少 API Key，请求时会跳过',
    ].filter(Boolean);
    return {
      id: resource.id,
      label: resource.name,
      meta: [modelTypeOf(resource), resource.ai?.model].filter(Boolean).join(' · '),
      disabledReason: resource.enabled ? undefined : reasons[0],
      detail: reasons.length ? (
        <span className="block text-meta text-warn">{reasons.join('；')}</span>
      ) : undefined,
    };
  });
}

function AiFailoverField({ form, patch }: { form: AggregateFormState; patch: Patch }) {
  return (
    <label
      htmlFor="ai-failover-enabled"
      className="flex min-h-10 items-center justify-between gap-3 text-body text-text"
    >
      <span>
        失败时按顺序故障转移
        <span className="block text-meta text-muted">
          {AI_STRATEGIES.find((item) => item.value === form.aiStrategy)?.hint}
        </span>
      </span>
      <Switch
        id="ai-failover-enabled"
        checked={form.aiFailover}
        onCheckedChange={(checked) => patch({ aiFailover: checked === true })}
        aria-label="启用故障转移"
      />
    </label>
  );
}

function AiModelSelection({ count, onAddAll }: { count: number; onAddAll: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="text-label font-semibold text-text">
        模型选择
        <span className="ml-1 font-normal text-muted">（已选 {count}）</span>
      </div>
      <Button variant="secondary" size="sm" onClick={onAddAll}>
        添加全部可用
      </Button>
    </div>
  );
}

function AiBudgetSection({ form, patch }: { form: AggregateFormState; patch: Patch }) {
  return (
    <details className="rounded-sm border border-border-soft p-3">
      <summary className="cursor-pointer text-label font-semibold text-text">预算与用量</summary>
      <div className="mt-3">
        <BudgetFields
          value={form.budget}
          onChange={(budget) => patch({ budget })}
          idPrefix="agg-ai-budget"
        />
      </div>
    </details>
  );
}

function AiModelList({
  form,
  modelMap,
  patch,
}: {
  form: AggregateFormState;
  modelMap: Map<Resource['id'], Resource>;
  patch: Patch;
}) {
  return (
    <div className="flex flex-col gap-1">
      {form.aiModelIds.map((id, index) => (
        <AiModelRow
          key={id}
          id={id}
          index={index}
          count={form.aiModelIds.length}
          resource={modelMap.get(id)}
          weight={form.aiWeights[String(id)] ?? '10'}
          weightsDisabled={form.aiStrategy === 'normal'}
          onWeight={(value) => patch({ aiWeights: { ...form.aiWeights, [String(id)]: value } })}
          onMove={(offset) => patch({ aiModelIds: move(form.aiModelIds, index, offset) })}
          onRemove={() => patch({ aiModelIds: form.aiModelIds.filter((item) => item !== id) })}
        />
      ))}
    </div>
  );
}

export function AiFields({
  form,
  patch,
  resources,
}: {
  form: AggregateFormState;
  patch: Patch;
  resources: Resource[];
}) {
  const models = resources.filter((resource) => resource.kind === 'ai_model');
  const compatible = models.filter((resource) => sceneAccepts(form.aiScene, modelTypeOf(resource)));
  const options = buildOptions(compatible);
  const modelMap = new Map(models.map((resource) => [resource.id, resource]));
  const names = form.aiModelIds.map(
    (id) => modelMap.get(id)?.ai?.model || modelMap.get(id)?.name || '',
  );
  const duplicates = names.filter((name, index) => name && names.indexOf(name) !== index);
  const readyCount = form.aiModelIds.filter((id) => {
    const resource = modelMap.get(id);
    return resource?.enabled && (resource.ai?.hasKey || resource.ai?.auth === 'none');
  }).length;
  return (
    <div className="flex flex-col gap-4">
      <AiSceneFields form={form} patch={patch} />
      <AiFailoverField form={form} patch={patch} />
      <AiModelSelection
        count={form.aiModelIds.length}
        onAddAll={() =>
          patch({
            aiModelIds: [...new Set([...form.aiModelIds, ...compatible.map((item) => item.id)])],
          })
        }
      />
      <AiAlerts duplicates={duplicates} readyCount={readyCount} count={form.aiModelIds.length} />
      <SelectorList
        options={options}
        selected={form.aiModelIds}
        onChange={(next) => patch({ aiModelIds: next.map(Number) })}
        testId="aggregate-ai-models"
      />
      <InlineNote>按资源内部 ID 关联；模型改名不影响引用。</InlineNote>
      <AiModelList form={form} modelMap={modelMap} patch={patch} />
      <InlineNote>
        「常规」策略不使用权重；权重按相对比例分配，缺省为 10。服务端会再次校验场景兼容性。
      </InlineNote>
      <AiBudgetSection form={form} patch={patch} />
    </div>
  );
}
