/*
 * 订阅聚合「节点骤降通知」编辑器分区（4.9.0）：
 * 默认关闭；开启时三列阈值与冷却，关闭隐藏字段并保留值。
 */
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { AggregateFormState } from './aggregate-model';
import {
  nodeDropFieldErrors,
  nodeDropSummaryText,
  type NodeDropFieldErrors,
  type NodeDropForm,
} from './aggregate-node-drop-model';

const TITLE_ID = 'aggregate-node-drop-title';
const DESCRIPTION_ID = 'aggregate-node-drop-description';

type Patch = (next: Partial<AggregateFormState>) => void;

interface NodeDropFieldSpec {
  key: 'minCount' | 'minPercent' | 'cooldownHours';
  label: string;
  hint: string;
  id: string;
}

const FIELD_SPECS: readonly NodeDropFieldSpec[] = [
  {
    key: 'minCount',
    label: '最少减少节点数（个）',
    hint: '1–10000，整数。',
    id: 'aggregate-node-drop-min-count',
  },
  {
    key: 'minPercent',
    label: '最少减少比例（%）',
    hint: '1–100，整数。',
    id: 'aggregate-node-drop-min-percent',
  },
  {
    key: 'cooldownHours',
    label: '通知冷却（小时）',
    hint: '1–168，整数。',
    id: 'aggregate-node-drop-cooldown-hours',
  },
];

function NodeDropInput({
  spec,
  value,
  error,
  onChange,
}: {
  spec: NodeDropFieldSpec;
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <FormField label={spec.label} htmlFor={spec.id} hint={spec.hint} error={error}>
      <Input
        id={spec.id}
        inputMode="numeric"
        autoComplete="off"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

function NodeDropBody({
  value,
  errors,
  update,
}: {
  value: NodeDropForm;
  errors: NodeDropFieldErrors;
  update: (next: Partial<NodeDropForm>) => void;
}) {
  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {FIELD_SPECS.map((spec) => (
          <NodeDropInput
            key={spec.key}
            spec={spec}
            value={value[spec.key]}
            error={errors[spec.key]}
            onChange={(text) => update({ [spec.key]: text })}
          />
        ))}
      </div>
      <p data-testid="node-drop-summary" className="text-hint text-muted">
        {nodeDropSummaryText(value)}
      </p>
      <p className="text-hint text-dim">只比较同格式、同成员序列的相邻统计点。</p>
    </div>
  );
}

export interface AggregateNodeDropFieldsProps {
  form: AggregateFormState;
  patch: Patch;
}

export function AggregateNodeDropFields({ form, patch }: AggregateNodeDropFieldsProps) {
  const value = form.nodeDrop;
  const update = (next: Partial<NodeDropForm>) => patch({ nodeDrop: { ...value, ...next } });
  return (
    <section
      aria-labelledby={TITLE_ID}
      aria-describedby={DESCRIPTION_ID}
      data-testid="node-drop-fields"
      className="border-t border-border-soft pt-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 id={TITLE_ID} className="text-label font-semibold text-text">
            节点骤降通知
          </h3>
          <p id={DESCRIPTION_ID} className="text-hint text-dim">
            默认关闭；渠道需勾选「订阅节点骤降」。
          </p>
        </div>
        <Switch
          checked={value.enabled}
          aria-labelledby={TITLE_ID}
          onCheckedChange={(checked) => update({ enabled: checked === true })}
        />
      </div>
      {value.enabled ? (
        <NodeDropBody value={value} errors={nodeDropFieldErrors(value)} update={update} />
      ) : null}
    </section>
  );
}
