import { RefreshCw, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { SecretField } from '@/components/common/secret-field';
import { Switch } from '@/components/ui/switch';
import { generateSubscriptionAccessToken, type SubscriptionFormState } from './subscription-model';
import { Alert, InlineNote } from './ui-bits';

type Patch = (next: Partial<SubscriptionFormState>) => void;

function SubscriptionIdentityFields({
  form,
  patch,
}: {
  form: SubscriptionFormState;
  patch: Patch;
}) {
  return (
    <>
      <FormField
        label="名称"
        htmlFor="subscription-display-name"
        required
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
      <FormField label="备注" htmlFor="subscription-remark" className="md:col-span-2">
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

function SubscriptionRemoteFields({ form, patch }: { form: SubscriptionFormState; patch: Patch }) {
  return (
    <>
      <FormField
        label="订阅地址"
        htmlFor="subscription-url"
        required
        className="md:col-span-2"
        hint="支持多行，每行一个 http/https 地址；地址不会出现在列表接口。"
      >
        <Textarea
          id="subscription-url"
          value={form.url}
          rows={3}
          placeholder="https://example.com/subscribe?token=..."
          onChange={(event) => patch({ url: event.target.value })}
        />
      </FormField>
      <FormField label="User-Agent" htmlFor="subscription-ua">
        <Input
          id="subscription-ua"
          value={form.ua}
          maxLength={2000}
          placeholder="clash.meta/v1.19.33"
          onChange={(event) => patch({ ua: event.target.value })}
        />
      </FormField>
      <FormField label="合并方式" htmlFor="subscription-merge">
        <NativeSelect
          id="subscription-merge"
          value={form.mergeSources}
          onChange={(event) =>
            patch({
              mergeSources: event.target.value as SubscriptionFormState['mergeSources'],
            })
          }
        >
          <option value="">不合并</option>
          <option value="localFirst">本地优先</option>
          <option value="remoteFirst">远程优先</option>
        </NativeSelect>
      </FormField>
    </>
  );
}

function SubscriptionLocalContent({ form, patch }: { form: SubscriptionFormState; patch: Patch }) {
  return (
    <FormField label="本地内容" htmlFor="subscription-content" className="md:col-span-2">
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

/** 来源分区：远程/本地、地址或内容、UA、合并方式与预览解析。 */
export function SubscriptionSourceFields({
  form,
  patch,
  preview,
  previewing,
  onPreview,
}: {
  form: SubscriptionFormState;
  patch: Patch;
  preview: string;
  previewing: boolean;
  onPreview: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 md:grid-cols-2">
        <FormField label="来源" htmlFor="subscription-source">
          <NativeSelect
            id="subscription-source"
            value={form.source}
            onChange={(event) => patch({ source: event.target.value as 'remote' | 'local' })}
          >
            <option value="remote">远程订阅</option>
            <option value="local">本地内容</option>
          </NativeSelect>
        </FormField>
        {form.source === 'remote' ? (
          <SubscriptionRemoteFields form={form} patch={patch} />
        ) : (
          <SubscriptionLocalContent form={form} patch={patch} />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" loading={previewing} onClick={onPreview}>
          <Sparkles aria-hidden className="size-3.5" />
          预览解析
        </Button>
        <InlineNote>预览只返回节点数量，不展示订阅内容或密钥。</InlineNote>
      </div>
      {preview ? <Alert tone="info">{preview}</Alert> : null}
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
          hint="密钥不可回显；如需复制请轮换并保存。"
          onRotate={rotate}
          onClear={clear}
        />
      ) : (
        <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3">
          <SecretField
            mode="new"
            label={hasStored ? '新访问密钥（待保存）' : '访问密钥'}
            value={form.tokenValue}
            minLength={6}
            onChange={(value) => patch({ tokenKind: value ? 'set' : 'keep', tokenValue: value })}
            hint="保存后只在一次性链接中展示，页面不会回显；请保存后在一次性面板复制。"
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
}: {
  form: SubscriptionFormState;
  patch: Patch;
  hasStored: boolean;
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
          <span className="block text-meta text-muted">6–128 个字符；关闭开关会在保存时清除。</span>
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
    </div>
  );
}

/** 基本分区：名称/备注 + 访问密钥。 */
export function SubscriptionBasicFields({
  form,
  patch,
  hasStored,
}: {
  form: SubscriptionFormState;
  patch: Patch;
  hasStored: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 md:grid-cols-2">
        <SubscriptionIdentityFields form={form} patch={patch} />
      </div>
      <SubscriptionTokenFields form={form} patch={patch} hasStored={hasStored} />
    </div>
  );
}

/** 高级分区：标签、流量信息、处理流程与缓存开关。 */
export function SubscriptionAdvancedFields({
  form,
  patch,
}: {
  form: SubscriptionFormState;
  patch: Patch;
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
      >
        <Textarea
          id="subscription-process"
          value={form.process}
          rows={6}
          className="font-mono"
          onChange={(event) => patch({ process: event.target.value })}
        />
      </FormField>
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
    </div>
  );
}
