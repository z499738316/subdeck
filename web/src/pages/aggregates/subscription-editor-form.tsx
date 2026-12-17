import type { HTMLAttributes } from 'react';
import { Check, RefreshCw, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import { handleRadioKeyDown } from '@/lib/radio-group-keys';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { SecretField } from '@/components/common/secret-field';
import { Switch } from '@/components/ui/switch';
import {
  generateSubscriptionAccessToken,
  switchSubscriptionSource,
  type SubscriptionFieldErrors,
  type SubscriptionFormState,
  type SubscriptionSourceKind,
} from './subscription-model';
import { Alert, InlineNote } from './ui-bits';

type Patch = (next: Partial<SubscriptionFormState>) => void;

const SOURCE_OPTIONS: { value: SubscriptionSourceKind; label: string }[] = [
  { value: 'remote', label: '远程订阅' },
  { value: 'local', label: '本地内容' },
  { value: 'merge', label: '合并来源' },
];
const SOURCE_KINDS: readonly SubscriptionSourceKind[] = SOURCE_OPTIONS.map((item) => item.value);
const SOURCE_DESCRIPTIONS: Record<SubscriptionSourceKind, string> = {
  remote: '只使用远程订阅地址',
  local: '只使用本地内容',
  merge: '远程与本地合并，按优先级排序',
};
const MERGE_PRIORITY_OPTIONS: { value: 'localFirst' | 'remoteFirst'; label: string }[] = [
  { value: 'localFirst', label: '本地优先' },
  { value: 'remoteFirst', label: '远程优先' },
];
const MERGE_PRIORITY_KEYS: readonly SubscriptionFormState['mergeSources'][] =
  MERGE_PRIORITY_OPTIONS.map((item) => item.value);

function choiceClass(active: boolean): string {
  return cn(
    'flex min-h-11 min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-sm border px-2 text-label font-medium transition-colors',
    active
      ? 'border-accent-border bg-accent-soft text-accent'
      : 'border-border-soft bg-surface text-text-soft hover:border-border-control hover:text-text',
  );
}

function SourceKindPicker({
  value,
  onChange,
  className,
  ...rest
}: {
  value: SubscriptionSourceKind;
  onChange: (next: SubscriptionSourceKind) => void;
} & Omit<HTMLAttributes<HTMLDivElement>, 'onChange'>) {
  return (
    <div
      role="radiogroup"
      aria-label="来源"
      {...rest}
      className={cn('grid grid-cols-3 gap-2', className)}
    >
      {SOURCE_OPTIONS.map((item) => {
        const active = value === item.value;
        return (
          <button
            key={item.value}
            id={`subscription-source-${item.value}`}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.value)}
            onKeyDown={(event) => handleRadioKeyDown(event, SOURCE_KINDS, value, onChange)}
            className={choiceClass(active)}
          >
            {active ? <Check aria-hidden className="size-3.5 shrink-0" /> : null}
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

function MergePriorityPicker({
  value,
  onChange,
  className,
  ...rest
}: {
  value: SubscriptionFormState['mergeSources'];
  onChange: (next: SubscriptionFormState['mergeSources']) => void;
} & Omit<HTMLAttributes<HTMLDivElement>, 'onChange'>) {
  const hasValid = value === 'localFirst' || value === 'remoteFirst';
  return (
    <div
      role="radiogroup"
      aria-label="合并优先级"
      {...rest}
      className={cn('grid grid-cols-2 gap-2', className)}
    >
      {MERGE_PRIORITY_OPTIONS.map((item, index) => {
        const active = value === item.value;
        return (
          <button
            key={item.value}
            id={`subscription-merge-sources-${item.value}`}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active || (!hasValid && index === 0) ? 0 : -1}
            onClick={() => onChange(item.value)}
            onKeyDown={(event) => handleRadioKeyDown(event, MERGE_PRIORITY_KEYS, value, onChange)}
            className={choiceClass(active)}
          >
            {active ? <Check aria-hidden className="size-3.5 shrink-0" /> : null}
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

function SubscriptionIdentityFields({
  form,
  patch,
  fieldErrors,
}: {
  form: SubscriptionFormState;
  patch: Patch;
  fieldErrors: SubscriptionFieldErrors;
}) {
  return (
    <>
      <FormField
        label="名称"
        htmlFor="subscription-display-name"
        required
        error={fieldErrors.displayName}
        hint="内部标识自动生成并隐藏，不影响链接；体检历史会跟随。"
      >
        <Input
          id="subscription-display-name"
          value={form.displayName}
          maxLength={200}
          placeholder="例如：家庭机场"
          onChange={(event) => patch({ displayName: event.target.value })}
        />
      </FormField>
      <FormField
        label="备注"
        htmlFor="subscription-remark"
        className="md:col-span-2"
        error={fieldErrors.remark}
      >
        <Input
          id="subscription-remark"
          value={form.remark}
          maxLength={2000}
          placeholder="可选"
          onChange={(event) => patch({ remark: event.target.value })}
        />
      </FormField>
    </>
  );
}

function SubscriptionUrlField({
  form,
  patch,
  error,
}: {
  form: SubscriptionFormState;
  patch: Patch;
  error?: string;
}) {
  return (
    <FormField
      label="订阅地址"
      htmlFor="subscription-url"
      required
      className="md:col-span-2"
      hint="支持多行，每行一个 http/https 地址；地址不会出现在列表接口。"
      error={error}
    >
      <Textarea
        id="subscription-url"
        value={form.url}
        rows={3}
        placeholder="https://example.com/subscribe?token=..."
        onChange={(event) => patch({ url: event.target.value })}
      />
    </FormField>
  );
}

function SubscriptionContentField({
  form,
  patch,
  required,
  error,
}: {
  form: SubscriptionFormState;
  patch: Patch;
  required?: boolean;
  error?: string;
}) {
  return (
    <FormField
      label="本地内容"
      htmlFor="subscription-content"
      required={required}
      className="md:col-span-2"
      error={error}
    >
      <Textarea
        id="subscription-content"
        value={form.content}
        rows={6}
        className="font-mono"
        placeholder="粘贴订阅内容"
        onChange={(event) => patch({ content: event.target.value })}
      />
    </FormField>
  );
}

function SubscriptionUaField({
  form,
  patch,
  error,
}: {
  form: SubscriptionFormState;
  patch: Patch;
  error?: string;
}) {
  return (
    <FormField label="User-Agent" htmlFor="subscription-ua" error={error}>
      <Input
        id="subscription-ua"
        value={form.ua}
        maxLength={2000}
        placeholder="clash.meta/v1.19.33"
        onChange={(event) => patch({ ua: event.target.value })}
      />
    </FormField>
  );
}

function sourceHiddenNote(form: SubscriptionFormState): string {
  if (form.sourceKind === 'remote' && form.content.trim()) {
    return `本地内容已保留（${form.content.length} 字符），切换到「合并来源」可用。`;
  }
  if (form.sourceKind === 'local' && form.url.trim()) {
    return '订阅地址已保留，切换到「远程订阅」或「合并来源」可用。';
  }
  return '';
}

function SourceKindField({
  form,
  patch,
  error,
}: {
  form: SubscriptionFormState;
  patch: Patch;
  error?: string;
}) {
  const kind = form.sourceKind;
  return (
    <FormField
      label="来源"
      htmlFor="subscription-source"
      className="md:col-span-2"
      hint={SOURCE_DESCRIPTIONS[kind]}
      error={error}
    >
      <SourceKindPicker
        value={kind}
        onChange={(next) => patch(switchSubscriptionSource(form, next))}
      />
    </FormField>
  );
}

function MergePriorityField({
  form,
  patch,
  error,
}: {
  form: SubscriptionFormState;
  patch: Patch;
  error?: string;
}) {
  return (
    <FormField
      label="合并优先级"
      htmlFor="subscription-merge-sources"
      required
      className="md:col-span-2"
      error={error}
    >
      <MergePriorityPicker
        value={form.mergeSources}
        onChange={(mergeSources) => patch({ mergeSources })}
      />
    </FormField>
  );
}

function SourceValueFields({
  form,
  patch,
  fieldErrors,
}: {
  form: SubscriptionFormState;
  patch: Patch;
  fieldErrors: SubscriptionFieldErrors;
}) {
  const kind = form.sourceKind;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <SourceKindField form={form} patch={patch} error={fieldErrors.source} />
      {kind !== 'local' ? (
        <SubscriptionUrlField form={form} patch={patch} error={fieldErrors.url} />
      ) : null}
      {kind === 'merge' ? (
        <>
          <SubscriptionContentField
            form={form}
            patch={patch}
            required
            error={fieldErrors.content}
          />
          <MergePriorityField form={form} patch={patch} error={fieldErrors.mergeSources} />
        </>
      ) : null}
      {kind === 'local' ? (
        <SubscriptionContentField form={form} patch={patch} error={fieldErrors.content} />
      ) : null}
      {kind !== 'local' ? (
        <SubscriptionUaField form={form} patch={patch} error={fieldErrors.ua} />
      ) : null}
    </div>
  );
}

function SubscriptionPreviewBar({
  preview,
  previewing,
  onPreview,
}: {
  preview: string;
  previewing: boolean;
  onPreview: () => void;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" loading={previewing} onClick={onPreview}>
          <Sparkles aria-hidden className="size-3.5" />
          预览解析
        </Button>
        <InlineNote>预览只返回节点数量，不展示订阅内容或密钥。</InlineNote>
      </div>
      {preview ? <Alert tone="info">{preview}</Alert> : null}
    </>
  );
}

/** 来源分区：三态来源、条件字段、隐藏侧保留提示与预览解析。 */
export function SubscriptionSourceFields({
  form,
  patch,
  preview,
  previewing,
  onPreview,
  fieldErrors = {},
}: {
  form: SubscriptionFormState;
  patch: Patch;
  preview: string;
  previewing: boolean;
  onPreview: () => void;
  fieldErrors?: SubscriptionFieldErrors;
}) {
  const hiddenNote = sourceHiddenNote(form);
  return (
    <div className="flex flex-col gap-4">
      <SourceValueFields form={form} patch={patch} fieldErrors={fieldErrors} />
      {hiddenNote ? <InlineNote>{hiddenNote}</InlineNote> : null}
      <SubscriptionPreviewBar preview={preview} previewing={previewing} onPreview={onPreview} />
    </div>
  );
}

function subscriptionTokenBody({
  form,
  patch,
  hasStored,
  rotate,
  clear,
}: {
  form: SubscriptionFormState;
  patch: Patch;
  hasStored: boolean;
  rotate: () => void;
  clear: () => void;
}) {
  return (
    <>
      {!form.tokenEnabled ? (
        <InlineNote>公开链接不鉴权；保存后立即生效。</InlineNote>
      ) : hasStored && form.tokenKind === 'keep' ? (
        <SecretField
          mode="stored"
          label="已保存的访问密钥"
          hasValue
          hint="密钥不可回显；丢失只能重新生成并保存。"
          onRotate={rotate}
          onClear={clear}
        />
      ) : (
        <div
          data-subscription-token-input
          className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3"
        >
          <SecretField
            mode="new"
            label={hasStored ? '新访问密钥（待保存）' : '访问密钥'}
            value={form.tokenValue}
            onChange={(value) => patch({ tokenKind: value ? 'set' : 'keep', tokenValue: value })}
            hint="16–128 个字符；丢失只能重新生成并保存。"
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" onClick={rotate}>
              <RefreshCw aria-hidden className="size-3.5" />
              重新生成
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

function SubscriptionTokenFields({
  form,
  patch,
  hasStored,
  error,
}: {
  form: SubscriptionFormState;
  patch: Patch;
  hasStored: boolean;
  error?: string;
}) {
  const rotate = () =>
    patch({
      tokenEnabled: true,
      tokenKind: 'set',
      tokenValue: generateSubscriptionAccessToken(),
    });
  const clear = () => patch({ tokenEnabled: false, tokenKind: 'clear', tokenValue: '' });
  return (
    <div className="flex flex-col gap-2">
      <label
        htmlFor="subscription-token-enabled"
        className="flex min-h-10 items-center justify-between gap-3 text-body"
      >
        <span>
          访问密钥
          <span className="block text-meta text-muted">
            16–128 个字符；关闭开关会在保存时清除。
          </span>
        </span>
        <Switch
          id="subscription-token-enabled"
          checked={form.tokenEnabled}
          aria-label="启用订阅访问密钥"
          onCheckedChange={(checked) =>
            checked ? patch({ tokenEnabled: true, tokenKind: 'keep', tokenValue: '' }) : clear()
          }
        />
      </label>
      {subscriptionTokenBody({ form, patch, hasStored, rotate, clear })}
      {error ? (
        <p role="alert" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** 基本分区：名称/备注 + 访问密钥。 */
export function SubscriptionBasicFields({
  form,
  patch,
  hasStored,
  fieldErrors = {},
}: {
  form: SubscriptionFormState;
  patch: Patch;
  hasStored: boolean;
  fieldErrors?: SubscriptionFieldErrors;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 md:grid-cols-2">
        <SubscriptionIdentityFields form={form} patch={patch} fieldErrors={fieldErrors} />
      </div>
      <SubscriptionTokenFields
        form={form}
        patch={patch}
        hasStored={hasStored}
        error={fieldErrors.token}
      />
    </div>
  );
}

function SubscriptionCacheFlags({ form, patch }: { form: SubscriptionFormState; patch: Patch }) {
  return (
    <div className="flex flex-wrap gap-4">
      <label className="flex min-h-10 items-center gap-2 text-body">
        <input
          type="checkbox"
          className="size-4 accent-[var(--color-accent-fill)]"
          checked={form.noCache}
          onChange={(event) => patch({ noCache: event.target.checked })}
        />
        禁用缓存
      </label>
      <label className="flex min-h-10 items-center gap-2 text-body">
        <input
          type="checkbox"
          className="size-4 accent-[var(--color-accent-fill)]"
          checked={form.noFlow}
          onChange={(event) => patch({ noFlow: event.target.checked })}
        />
        不查询流量
      </label>
    </div>
  );
}

/** 高级分区：标签、流量信息、处理流程与缓存开关。 */
export function SubscriptionAdvancedFields({
  form,
  patch,
  fieldErrors = {},
}: {
  form: SubscriptionFormState;
  patch: Patch;
  fieldErrors?: SubscriptionFieldErrors;
}) {
  return (
    <div className="flex flex-col gap-3">
      <FormField label="标签" htmlFor="subscription-tags" hint="用逗号分隔，最多 100 个。">
        <Input
          id="subscription-tags"
          value={form.tags}
          onChange={(event) => patch({ tags: event.target.value })}
        />
      </FormField>
      <FormField label="sub-userinfo" htmlFor="subscription-userinfo">
        <Input
          id="subscription-userinfo"
          value={form.subUserinfo}
          onChange={(event) => patch({ subUserinfo: event.target.value })}
        />
      </FormField>
      <FormField
        label="处理流程 JSON"
        htmlFor="subscription-process"
        hint="必须是 JSON 数组；留空表示不处理。"
        error={fieldErrors.process}
      >
        <Textarea
          id="subscription-process"
          value={form.process}
          rows={6}
          className="font-mono"
          onChange={(event) => patch({ process: event.target.value })}
        />
      </FormField>
      <SubscriptionCacheFlags form={form} patch={patch} />
    </div>
  );
}
