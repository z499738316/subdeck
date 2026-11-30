import * as React from 'react';
import type { LucideIcon } from 'lucide-react';
import { KeyRound, Scale, Send, Settings2, Wallet, Waypoints } from 'lucide-react';
import { SectionPanel } from '@/components/common/section-panel';
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import type { Aggregate } from '@/lib/api-types';
import { AggregateTokenField } from './aggregate-token-field';
import { BudgetFields } from './budget-fields';
import { ExpiryField } from './aggregate-expiry-field';
import type { AggregateFormState, BudgetForm } from './aggregate-model';
import { AI_AGGREGATE_MODES, aiModeHint, normalizeAiMode } from './ai-aggregate-model';
import { InlineNote } from './ui-bits';

type Patch = (next: Partial<AggregateFormState>) => void;

export interface AiSegmentedOption {
  value: string;
  label: string;
  icon?: React.ReactNode;
}

export function AiSegmented({
  label,
  value,
  options,
  onChange,
  testIdPrefix,
  className,
}: {
  label: string;
  value: string;
  options: AiSegmentedOption[];
  onChange: (value: string) => void;
  testIdPrefix: string;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn('grid gap-2', className)}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <label
            key={option.value}
            className={cn(
              'relative flex h-10 w-full cursor-pointer items-center justify-center gap-1.5 rounded-sm border px-3 text-label font-medium max-lg:h-11',
              'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus',
              checked
                ? 'border-accent-border bg-surface-raised text-text'
                : 'border-border bg-surface-sunken text-muted hover:text-text',
            )}
          >
            {checked ? (
              <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-accent" />
            ) : null}
            <input
              type="radio"
              name={testIdPrefix}
              value={option.value}
              checked={checked}
              data-testid={`${testIdPrefix}-${option.value}`}
              className="sr-only"
              onChange={() => onChange(option.value)}
            />
            {option.icon}
            <span>{option.label}</span>
          </label>
        );
      })}
    </div>
  );
}

export function SectionHeading({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <Icon aria-hidden className="size-4 text-muted" />
      {children}
    </span>
  );
}

const MODE_OPTIONS: AiSegmentedOption[] = AI_AGGREGATE_MODES.map((mode) => ({
  value: mode.value,
  label: mode.label,
  icon:
    mode.value === 'primary_backup' ? (
      <Waypoints aria-hidden className="size-4" />
    ) : (
      <Scale aria-hidden className="size-4" />
    ),
}));

function ModeField({ form, patch }: { form: AggregateFormState; patch: Patch }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-label font-medium text-text-soft">模式</span>
      <AiSegmented
        label="模式"
        value={form.aiMode}
        options={MODE_OPTIONS}
        testIdPrefix="ai-mode"
        onChange={(value) => patch({ aiMode: normalizeAiMode(value) })}
      />
      <p className="text-hint text-dim">{aiModeHint(form.aiMode)}</p>
    </div>
  );
}

export function AiBaseFields({
  form,
  patch,
  existing,
  showErrors,
  nameRef,
}: {
  form: AggregateFormState;
  patch: Patch;
  existing?: Aggregate | null;
  showErrors: boolean;
  nameRef: React.RefObject<HTMLInputElement | null>;
}) {
  const nameMissing = showErrors && !form.name.trim();
  return (
    <SectionPanel
      title={<SectionHeading icon={Settings2}>基础</SectionHeading>}
      bodyClassName="flex flex-col gap-3"
    >
      <FormField
        label="名称"
        htmlFor="aggregate-name"
        required
        counter={`${Array.from(form.name).length}/80`}
        error={nameMissing ? '名称不能为空' : undefined}
      >
        <Input
          ref={nameRef}
          id="aggregate-name"
          value={form.name}
          maxLength={80}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- 有意初始焦点：打开聚合编辑器即聚焦名称；由 Radix Dialog 与页头关闭焦点回触发按钮共同保证可达性。
          autoFocus
          placeholder="例如：家庭 AI 聚合"
          onChange={(event) => patch({ name: event.target.value })}
        />
      </FormField>
      {existing ? (
        <InlineNote>
          公开地址 <code className="break-all font-mono">{existing.publicPath}</code> 创建后固定
        </InlineNote>
      ) : null}
      <div className="grid gap-3 md:grid-cols-2">
        <ModeField form={form} patch={patch} />
      </div>
    </SectionPanel>
  );
}

export function AiTokenSection({
  form,
  patch,
  existing,
  sectionRef,
}: {
  form: AggregateFormState;
  patch: Patch;
  existing?: Aggregate | null;
  sectionRef?: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <SectionPanel
      title={<SectionHeading icon={KeyRound}>访问密钥</SectionHeading>}
      bodyClassName="flex flex-col gap-2"
    >
      <InlineNote>已保存的密钥永不显示。</InlineNote>
      <div ref={sectionRef} tabIndex={-1} className="outline-none">
        <AggregateTokenField form={form} patch={patch} existing={existing} />
      </div>
    </SectionPanel>
  );
}

export function budgetSummaryText(budget: BudgetForm): string {
  const parts: string[] = [];
  if (budget.dailyTokens.trim()) parts.push(`日 Token ${budget.dailyTokens}`);
  if (budget.monthlyTokens.trim()) parts.push(`月 Token ${budget.monthlyTokens}`);
  if (budget.dailyCost.trim()) parts.push(`日 $${budget.dailyCost}`);
  if (budget.monthlyCost.trim()) parts.push(`月 $${budget.monthlyCost}`);
  if (!budget.enabled && !parts.length) return '未启用';
  return parts.length ? parts.join(' · ') : '启用且未设上限';
}

export function AiBudgetSection({ form, patch }: { form: AggregateFormState; patch: Patch }) {
  return (
    <SectionPanel
      title={<SectionHeading icon={Wallet}>预算</SectionHeading>}
      meta={budgetSummaryText(form.budget)}
    >
      <details>
        <summary className="cursor-pointer text-label text-muted">展开预算设置</summary>
        <div className="mt-3">
          <BudgetFields
            value={form.budget}
            onChange={(budget) => patch({ budget })}
            idPrefix="agg-ai-budget"
          />
        </div>
      </details>
    </SectionPanel>
  );
}

export function AiPublishSection({
  form,
  patch,
  showErrors = false,
}: {
  form: AggregateFormState;
  patch: Patch;
  showErrors?: boolean;
}) {
  return (
    <SectionPanel title={<SectionHeading icon={Send}>发布到公开链接</SectionHeading>}>
      <div className="mb-3">
        <ExpiryField
          value={form.expiry}
          onChange={(expiry) => patch({ expiry })}
          showErrors={showErrors}
        />
      </div>
      <label
        htmlFor="ai-aggregate-enabled"
        className="flex min-h-10 items-center justify-between gap-3 text-body text-text"
      >
        <span className="text-meta text-muted">关闭后链接返回 404。</span>
        <Switch
          id="ai-aggregate-enabled"
          checked={form.enabled}
          aria-label="发布到公开链接"
          onCheckedChange={(checked) => patch({ enabled: checked === true })}
        />
      </label>
    </SectionPanel>
  );
}
