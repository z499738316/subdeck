import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import type { AggregateFormState } from './aggregate-model';
import { RULE_TYPE_LABELS } from './aggregate-model';
import { FormField } from '@/components/common/form-field';
import { NativeSelect } from '@/components/ui/input';
import { SelectorList, type SelectorOption } from './selector-list';
import { Alert, InlineNote } from './ui-bits';

const RULE_TYPES = ['proxy', 'replace', 'toc'];

function ruleOptions(form: AggregateFormState, candidates: Resource[]): SelectorOption[] {
  return candidates.map((resource) => {
    const reasons: string[] = [];
    if (!resource.enabled) reasons.push('资源停用，暂不参与聚合');
    if (form.ruleType === 'proxy' && resource.behavior !== form.behavior) {
      reasons.push(`behavior 为 ${resource.behavior}，与聚合输出不一致会被跳过`);
    }
    return {
      id: resource.id,
      label: resource.name,
      disabledReason: resource.enabled ? undefined : reasons[0],
      detail:
        reasons.length && resource.enabled ? (
          <span className="block text-meta text-warn">{reasons.join('；')}</span>
        ) : undefined,
    };
  });
}

function ruleSubtypeField(
  form: AggregateFormState,
  patch: (next: Partial<AggregateFormState>) => void,
  lockType: boolean,
) {
  return (
    <FormField
      label="规则子类型"
      htmlFor="agg-rule-type"
      hint={lockType ? '子类型创建后不可变更，公开地址保持固定。' : undefined}
    >
      <NativeSelect
        id="agg-rule-type"
        value={form.ruleType}
        disabled={lockType}
        onChange={(event) => {
          if (lockType) return;
          patch({ ruleType: event.target.value, ruleIds: [], rulePolicies: {} });
        }}
      >
        {RULE_TYPES.map((type) => (
          <option key={type} value={type}>
            {RULE_TYPE_LABELS[type]}
          </option>
        ))}
      </NativeSelect>
    </FormField>
  );
}

function ruleOutputFields(
  form: AggregateFormState,
  patch: (next: Partial<AggregateFormState>) => void,
) {
  if (form.ruleType === 'proxy') {
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="规则 behavior" htmlFor="agg-rule-behavior" hint="需与成员资源一致">
          <NativeSelect
            id="agg-rule-behavior"
            value={form.behavior}
            onChange={(event) => patch({ behavior: event.target.value })}
          >
            <option value="classical">classical</option>
            <option value="domain">domain</option>
            <option value="ipcidr">ipcidr</option>
          </NativeSelect>
        </FormField>
        <FormField label="输出格式" htmlFor="agg-rule-format">
          <NativeSelect
            id="agg-rule-format"
            value={form.format}
            onChange={(event) => patch({ format: event.target.value })}
          >
            <option value="text">text</option>
            <option value="yaml">yaml</option>
          </NativeSelect>
        </FormField>
      </div>
    );
  }
  return (
    <Alert tone="info" title={RULE_TYPE_LABELS[form.ruleType]}>
      该子类型不输出代理规则，只输出 Legado 规则 JSON；behavior 与格式不适用。
    </Alert>
  );
}

function RulesBehaviorFields({
  form,
  patch,
  lockType,
}: {
  form: AggregateFormState;
  patch: (next: Partial<AggregateFormState>) => void;
  lockType: boolean;
}) {
  return (
    <>
      {ruleSubtypeField(form, patch, lockType)}
      {ruleOutputFields(form, patch)}
    </>
  );
}

export function RulesFields({
  form,
  patch,
  resources,
  existing,
}: {
  form: AggregateFormState;
  patch: (next: Partial<AggregateFormState>) => void;
  resources: Resource[];
  existing?: Aggregate | null;
}) {
  const candidates = resources.filter(
    (resource) => resource.kind === 'rules' && resource.ruleType === form.ruleType,
  );
  return (
    <div className="flex flex-col gap-3">
      <RulesBehaviorFields form={form} patch={patch} lockType={Boolean(existing)} />
      <SelectorList
        options={ruleOptions(form, candidates)}
        selected={form.ruleIds}
        onChange={(next) => patch({ ruleIds: next.map(Number) })}
        testId="aggregate-rules"
      />
      <InlineNote>按资源内部 ID 关联；重命名不会断开成员。</InlineNote>
      <InlineNote>停用或 behavior 不一致的资源会被标记；最终生成时服务端仍会再次校验。</InlineNote>
    </div>
  );
}
