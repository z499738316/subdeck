import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { Aggregate, Resource } from '@/lib/api-types';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { EmptyState } from '@/components/common/empty-state';
import { clampInterval, type ProfileConfig, type ProfileRule } from './profile-model';
import { InlineNote } from './ui-bits';

const INTERVAL_MIN = 300;
const INTERVAL_MAX = 7 * 86400;

function RowActions({
  index,
  count,
  onMove,
  onRemove,
  removeLabel,
}: {
  index: number;
  count: number;
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
  removeLabel: string;
}) {
  return (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="上移"
        disabled={index === 0}
        onClick={() => onMove(index, index - 1)}
      >
        <ArrowUp aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="下移"
        disabled={index >= count - 1}
        onClick={() => onMove(index, index + 1)}
      >
        <ArrowDown aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="danger-outline"
        size="icon-sm"
        aria-label={removeLabel}
        onClick={() => onRemove(index)}
      >
        <Trash2 aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}

export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (to < 0 || to >= items.length) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function subscriptionRow(options: {
  subscription: ProfileConfig['subscriptions'][number];
  index: number;
  count: number;
  subscriptions: ProfileConfig['subscriptions'];
  patch: (index: number, values: Partial<ProfileConfig['subscriptions'][number]>) => void;
  onChange: (subscriptions: ProfileConfig['subscriptions']) => void;
}) {
  const { subscription, index, count, subscriptions, patch, onChange } = options;
  return (
    <div
      key={`${subscription.name}-${index}`}
      className="flex flex-wrap items-end gap-2 rounded-sm border border-border-soft bg-surface p-2"
    >
      <FormField label="订阅名称" htmlFor={`profile-sub-${index}`} className="min-w-[180px] flex-1">
        <Input
          id={`profile-sub-${index}`}
          value={subscription.name}
          onChange={(event) => patch(index, { name: event.target.value })}
        />
      </FormField>
      <FormField label="更新间隔（秒）" htmlFor={`profile-sub-interval-${index}`}>
        <Input
          id={`profile-sub-interval-${index}`}
          type="number"
          min={INTERVAL_MIN}
          max={INTERVAL_MAX}
          value={subscription.interval}
          onChange={(event) =>
            patch(index, {
              interval: clampInterval(event.target.value, 3600, INTERVAL_MIN, INTERVAL_MAX),
            })
          }
        />
      </FormField>
      <RowActions
        index={index}
        count={count}
        onMove={(from, to) => onChange(moveItem(subscriptions, from, to))}
        onRemove={(target) => onChange(subscriptions.filter((_, i) => i !== target))}
        removeLabel="移除订阅"
      />
    </div>
  );
}

export function ProfileSubscriptionsSection({
  config,
  subscriptionNames,
  onChange,
}: {
  config: ProfileConfig;
  subscriptionNames: string[];
  onChange: (subscriptions: ProfileConfig['subscriptions']) => void;
}) {
  const used = new Set(config.subscriptions.map((item) => item.name));
  const nextName = subscriptionNames.find((name) => !used.has(name)) || '';
  const patch = (index: number, values: Partial<ProfileConfig['subscriptions'][number]>) =>
    onChange(config.subscriptions.map((item, i) => (i === index ? { ...item, ...values } : item)));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={!nextName || config.subscriptions.length >= 20}
          onClick={() => onChange([...config.subscriptions, { name: nextName, interval: 3600 }])}
        >
          <Plus aria-hidden className="size-3.5" />
          添加代理订阅
        </Button>
        <InlineNote>最多 20 个；间隔 5 分钟–7 天。已停用订阅生成时会跳过。</InlineNote>
      </div>
      {config.subscriptions.length === 0 ? (
        <EmptyState
          compact
          title="还没有代理订阅"
          description="从已存在的 Sub-Store 订阅中添加。"
        />
      ) : null}
      {config.subscriptions.map((subscription, index) =>
        subscriptionRow({
          subscription,
          index,
          count: config.subscriptions.length,
          subscriptions: config.subscriptions,
          patch,
          onChange,
        }),
      )}
    </div>
  );
}

export interface RuleOption {
  value: string;
  label: string;
}

export function ruleOptions(resources: Resource[], aggregates: Aggregate[]): RuleOption[] {
  const resourceOptions = resources
    .filter((resource) => resource.kind === 'rules')
    .map((resource) => ({ value: `resource:${resource.id}`, label: `资源 · ${resource.name}` }));
  const aggregateOptions = aggregates
    .filter((aggregate) => aggregate.kind === 'rules' && aggregate.config?.ruleType === 'proxy')
    .map((aggregate) => ({
      value: `aggregate:${aggregate.id}`,
      label: `聚合 · ${aggregate.name}`,
    }));
  return [...resourceOptions, ...aggregateOptions];
}

function ruleSourceField({
  rule,
  index,
  options: choices,
  onPatch,
}: {
  rule: ProfileRule;
  index: number;
  options: RuleOption[];
  onPatch: (index: number, values: Partial<ProfileRule>) => void;
}) {
  const keyOf = (value: ProfileRule) => `${value.type}:${value.id}`;
  return (
    <FormField label="来源" htmlFor={`profile-rule-${index}`} className="min-w-[220px] flex-1">
      <NativeSelect
        id={`profile-rule-${index}`}
        value={keyOf(rule)}
        onChange={(event) => {
          const [type, id] = event.target.value.split(':');
          onPatch(index, {
            type: type === 'aggregate' ? 'aggregate' : 'resource',
            id: Number(id),
            name: undefined,
          });
        }}
      >
        {choices.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </FormField>
  );
}

function ProfileRuleRow({
  rule,
  index,
  count,
  options,
  onPatch,
  onMove,
  onRemove,
}: {
  rule: ProfileRule;
  index: number;
  count: number;
  options: RuleOption[];
  onPatch: (index: number, values: Partial<ProfileRule>) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-sm border border-border-soft bg-surface p-2">
      {ruleSourceField({ rule, index, options, onPatch })}
      <FormField label="更新间隔（秒）" htmlFor={`profile-rule-interval-${index}`}>
        <Input
          id={`profile-rule-interval-${index}`}
          type="number"
          min={INTERVAL_MIN}
          max={INTERVAL_MAX}
          value={rule.interval}
          onChange={(event) =>
            onPatch(index, {
              interval: clampInterval(event.target.value, 86400, INTERVAL_MIN, INTERVAL_MAX),
            })
          }
        />
      </FormField>
      <RowActions
        index={index}
        count={count}
        onMove={onMove}
        onRemove={onRemove}
        removeLabel="移除规则集"
      />
    </div>
  );
}

function RulesHeader({ canAdd, onAdd }: { canAdd: boolean; onAdd: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="secondary" size="sm" disabled={!canAdd} onClick={onAdd}>
        <Plus aria-hidden className="size-3.5" />
        添加规则集
      </Button>
      <InlineNote>仅列出代理规则资源与代理规则聚合；最多 50 个。</InlineNote>
    </div>
  );
}

export function ProfileRulesSection({
  config,
  options,
  onChange,
}: {
  config: ProfileConfig;
  options: RuleOption[];
  onChange: (rules: ProfileRule[]) => void;
}) {
  const keyOf = (rule: ProfileRule) => `${rule.type}:${rule.id}`;
  const used = new Set(config.rules.map(keyOf));
  const next = options.find((option) => !used.has(option.value));
  const add = () => {
    if (!next) return;
    const [type, id] = next.value.split(':');
    onChange([
      ...config.rules,
      { type: type === 'aggregate' ? 'aggregate' : 'resource', id: Number(id), interval: 86400 },
    ]);
  };
  const patch = (index: number, values: Partial<ProfileRule>) =>
    onChange(config.rules.map((rule, i) => (i === index ? { ...rule, ...values } : rule)));
  return (
    <div className="flex flex-col gap-3">
      <RulesHeader canAdd={Boolean(next) && config.rules.length < 50} onAdd={add} />
      {config.rules.length === 0 ? (
        <EmptyState
          compact
          title="还没有规则集"
          description="添加规则资源后按顺序生成 RULE-SET。"
        />
      ) : null}
      {config.rules.map((rule, index) => (
        <ProfileRuleRow
          key={`${keyOf(rule)}-${index}`}
          rule={rule}
          index={index}
          count={config.rules.length}
          options={options}
          onPatch={patch}
          onMove={(from, to) => onChange(moveItem(config.rules, from, to))}
          onRemove={(target) => onChange(config.rules.filter((_, i) => i !== target))}
        />
      ))}
    </div>
  );
}
