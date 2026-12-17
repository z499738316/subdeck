import { useEffect, useState, type FormEvent } from 'react';
import { Controller, useForm, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormField } from '@/components/common/form-field';
import { SecretField } from '@/components/common/secret-field';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  NEW_RESOURCE_DEFAULTS,
  buildCreateInput,
  newResourceSchema,
  type NewResourceValues,
} from '../list/new-resource-schema';
import { ThinkingPolicyField } from '../ai-cluster/thinking-policy-field';
const FORM_ID = 'new-ai-cluster-form';
const SECTION_TITLE = 'border-b border-border-soft pb-1.5 text-label font-semibold text-text';
const AUTH_CHOICES = [
  { value: 'auto', label: '自动鉴权' },
  { value: 'none', label: '上游不需要鉴权' },
] as const;
function AuthAndKeyFields({ form }: { form: UseFormReturn<NewResourceValues> }) {
  const noAuth = form.watch('noAuth');
  const keyError = form.formState.errors.apiKey?.message;
  return (
    <>
      <div className="mb-1 text-label font-medium text-text-soft">鉴权方式</div>
      <RadioGroup
        value={noAuth ? 'none' : 'auto'}
        onValueChange={(value) =>
          form.setValue('noAuth', value === 'none', { shouldValidate: true })
        }
        className="flex flex-col gap-2 sm:flex-row sm:gap-4"
      >
        {AUTH_CHOICES.map((choice) => (
          <div key={choice.value} className="flex items-center gap-2">
            <RadioGroupItem value={choice.value} id={`ai-cluster-auth-${choice.value}`} />
            <Label htmlFor={`ai-cluster-auth-${choice.value}`} className="text-body text-text-soft">
              {choice.label}
            </Label>
          </div>
        ))}
      </RadioGroup>
      {noAuth ? (
        <p className="text-meta text-muted">已选择「上游不需要鉴权」，不会向上游发送密钥。</p>
      ) : (
        <div data-testid="field-cluster-apiKey">
          <SecretField
            mode="new"
            label="密钥"
            value={form.watch('apiKey')}
            onChange={(value) => form.setValue('apiKey', value, { shouldValidate: true })}
            hint="创建后可在基础信息管理有序密钥列表；只保存在服务端加密存储中，页面不会回显。"
          />
          {keyError ? (
            <p role="alert" className="mt-1 text-meta text-danger">
              {keyError}
            </p>
          ) : null}
        </div>
      )}
    </>
  );
}
function NewThinkingPolicyField({ form }: { form: UseFormReturn<NewResourceValues> }) {
  const error = form.formState.errors.thinkingPolicy?.message;
  return (
    <Controller
      control={form.control}
      name="thinkingPolicy"
      render={({ field }) => (
        <ThinkingPolicyField
          id="new-cluster-thinking-policy"
          value={field.value}
          onChange={field.onChange}
          onBlur={field.onBlur}
          error={error}
          testId="field-cluster-thinkingPolicy"
        />
      )}
    />
  );
}
function EnabledField({
  enabled,
  onEnabledChange,
}: {
  enabled: boolean;
  onEnabledChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Switch
        id="ai-cluster-enabled"
        checked={enabled}
        onCheckedChange={onEnabledChange}
        data-testid="field-cluster-enabled"
      />
      <Label htmlFor="ai-cluster-enabled" className="text-body text-text-soft">
        创建后启用
      </Label>
    </div>
  );
}
function ConnectionSection({
  form,
  enabled,
  onEnabledChange,
}: {
  form: UseFormReturn<NewResourceValues>;
  enabled: boolean;
  onEnabledChange: (value: boolean) => void;
}) {
  const errors = form.formState.errors;
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h3 className={SECTION_TITLE}>连接</h3>
      <FormField label="名称" required error={errors.name?.message}>
        <Input
          {...form.register('name')}
          data-testid="field-cluster-name"
          placeholder="例如：DeepSeek"
          autoComplete="off"
        />
      </FormField>
      <FormField
        label="接口地址"
        required
        error={errors.baseUrl?.message}
        hint="服务根地址；端点路径在模型内配置。"
      >
        <Input
          {...form.register('baseUrl')}
          data-testid="field-cluster-baseUrl"
          placeholder="https://api.example.com"
          autoComplete="off"
          spellCheck={false}
        />
      </FormField>
      <AuthAndKeyFields form={form} />
      <NewThinkingPolicyField form={form} />
      <EnabledField enabled={enabled} onEnabledChange={onEnabledChange} />
    </section>
  );
}
type ServerFieldKey = 'name' | 'baseUrl' | 'apiKey' | 'thinkingPolicy';
function mapServerField(field: string): ServerFieldKey | null {
  const key = field.toLowerCase();
  if (key === 'name' || key === 'slug') return 'name';
  if (key.includes('baseurl')) return 'baseUrl';
  if (key.includes('thinkingpolicy')) return 'thinkingPolicy';
  return key.includes('apikey') ? 'apiKey' : null;
}
function applyServerError(err: unknown, form: UseFormReturn<NewResourceValues>): string {
  if (!(err instanceof ApiError)) return errorMessage(err);
  for (const item of err.fieldErrors) {
    const target = mapServerField(item.path);
    if (target) form.setError(target, { message: item.message });
  }
  return err.status === 409 ? '名称或标识已被占用，请修改后重试。' : errorMessage(err);
}
function useNewClusterDialog(open: boolean, onOpenChange: (open: boolean) => void) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discardOpen, setDiscard] = useState(false);
  const form = useForm<NewResourceValues>({
    resolver: zodResolver(newResourceSchema),
    defaultValues: { ...NEW_RESOURCE_DEFAULTS, kind: 'ai_model' },
    mode: 'onBlur',
  });
  useEffect(() => {
    if (!open) return;
    form.reset({ ...NEW_RESOURCE_DEFAULTS, kind: 'ai_model' });
    setEnabled(true);
    setBusy(false);
    setError(null);
  }, [open, form]);
  const requestClose = (next: boolean) => {
    if (next || busy) return;
    if (form.formState.isDirty || !enabled) setDiscard(true);
    else onOpenChange(false);
  };
  const submit = form.handleSubmit(async (values) => {
    setBusy(true);
    setError(null);
    try {
      const input = buildCreateInput(values);
      input.enabled = enabled;
      const result = await api.createResource(input);
      void queryClient.invalidateQueries({ queryKey: queryKeys.resources });
      toast.success('AI 模型已创建');
      onOpenChange(false);
      navigate(`/r/${result.data.resource.id}`);
    } catch (err) {
      setError(applyServerError(err, form));
    } finally {
      setBusy(false);
    }
  });
  return { form, enabled, setEnabled, busy, error, submit, requestClose, discardOpen, setDiscard };
}
function ClusterDialogBody({
  form,
  enabled,
  onEnabledChange,
  busy,
  error,
  onSubmit,
}: {
  form: UseFormReturn<NewResourceValues>;
  enabled: boolean;
  onEnabledChange: (value: boolean) => void;
  busy: boolean;
  error: string | null;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <DialogBody>
      <form id={FORM_ID} className="flex flex-col gap-4" noValidate onSubmit={onSubmit}>
        {error ? (
          <p
            role="alert"
            className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-danger"
          >
            {error}
          </p>
        ) : null}
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <ConnectionSection form={form} enabled={enabled} onEnabledChange={onEnabledChange} />
        </fieldset>
      </form>
    </DialogBody>
  );
}
export function NewAiClusterDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const state = useNewClusterDialog(open, onOpenChange);
  const cancel = () => state.requestClose(false);
  return (
    <Dialog open={open} onOpenChange={state.requestClose}>
      <DialogContent size="lg" className="max-w-[640px]" data-testid="dialog-new-ai-cluster">
        <DialogHeader>
          <DialogTitle>新建 AI 模型</DialogTitle>
          <DialogDescription id="new-ai-cluster-desc">
            先建连接；创建后进入编辑器，可继续添加模型、映射、端点与价格。
          </DialogDescription>
        </DialogHeader>
        <ClusterDialogBody
          form={state.form}
          enabled={state.enabled}
          onEnabledChange={state.setEnabled}
          busy={state.busy}
          error={state.error}
          onSubmit={state.submit}
        />
        <DialogFooter>
          <Button variant="secondary" onClick={cancel} disabled={state.busy}>
            取消
          </Button>
          <Button type="submit" form={FORM_ID} loading={state.busy} loadingLabel="创建中…">
            创建并编辑
          </Button>
        </DialogFooter>
      </DialogContent>
      <ConfirmDialog
        open={state.discardOpen}
        onOpenChange={state.setDiscard}
        title="放弃新建 AI 模型？"
        description="已填写的连接信息会丢失。"
        confirmLabel="放弃"
        cancelLabel="继续编辑"
        onConfirm={() => {
          state.setDiscard(false);
          onOpenChange(false);
        }}
      />
    </Dialog>
  );
}
