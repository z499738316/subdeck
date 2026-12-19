import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PluginHostConfigResponse } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { ApiError } from '@/lib/errors';
import { toast } from '@/lib/toast';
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
import { ErrorState } from '@/components/common/error-state';
import { FormErrorSummary } from '@/components/common/form-error-summary';
import { LoadingState } from '@/components/common/loading-state';
import { SchemaField } from './plugin-config-fields';
import {
  buildSubmitValues,
  fieldErrorsOf,
  initialDraft,
  type ConfigDraft,
} from './plugin-config-model';
import { errorLabel } from './plugin-ui-model';

interface ConfigQueryView {
  isPending: boolean;
  isError: boolean;
  error: unknown;
}

interface SaveView {
  isPending: boolean;
  isError: boolean;
  variables?: boolean;
  error: unknown;
  mutate: (restart: boolean) => void;
}

function useConfigDialog(open: boolean, pluginId: string, onOpenChange: (open: boolean) => void) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['extensions', 'plugin', pluginId, 'config'],
    queryFn: ({ signal }) => api.pluginHostConfig(pluginId, signal),
    enabled: open,
  });
  const [draft, setDraft] = useState<ConfigDraft | null>(null);
  useEffect(() => {
    if (query.data?.data) setDraft(initialDraft(query.data.data));
  }, [query.data]);
  // useMutation 的 options 在 passive effect 中才更新；渲染期同步最新值，避免字段已渲染但立即点击时 mutationFn/onSuccess 读到旧闭包
  const latest = useRef({
    config: query.data?.data,
    draft,
    pluginId,
    onOpenChange,
  });
  latest.current = { config: query.data?.data, draft, pluginId, onOpenChange };
  const save = useMutation({
    mutationFn: async (restart: boolean) => {
      const current = latest.current;
      if (!current.config || !current.draft) throw new Error('配置未就绪');
      return api.savePluginHostConfig(current.pluginId, {
        values: buildSubmitValues(current.config.schema, current.draft),
        ...(restart ? { restart: true } : {}),
      });
    },
    retry: false,
    onSuccess: (response, restart) => {
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      const current = latest.current;
      if (response.data.restartError) {
        toast.warn('配置已保存，但重启失败', errorLabel(response.data.restartError.code));
        setDraft(initialDraft(response.data));
        return;
      }
      toast.success(
        restart ? '配置保存成功，插件重启成功' : '配置保存成功',
        restart
          ? undefined
          : current.config?.configReload === 'live'
            ? '立即生效'
            : '重启插件后生效',
      );
      current.onOpenChange(false);
    },
    onError: (error) => toast.error('配置保存失败', errorMessage(error)),
  });
  return { query, draft, setDraft, save };
}

function focusConfigField(field: string): void {
  const root =
    typeof document === 'undefined'
      ? null
      : document.querySelector('[data-testid="dialog-plugin-config"]');
  const wrapper = root?.querySelector(`[data-config-field="${field}"]`);
  if (!wrapper) return;
  if (typeof (wrapper as HTMLElement).scrollIntoView === 'function') {
    (wrapper as HTMLElement).scrollIntoView({ block: 'center' });
  }
  const control = wrapper.querySelector<HTMLElement>(
    'input, textarea, select, button, [role="combobox"]',
  );
  control?.focus();
}

function ConfigFieldGrid({
  config,
  draft,
  errors,
  setDraft,
}: {
  config: PluginHostConfigResponse['data'];
  draft: ConfigDraft;
  errors: Record<string, string>;
  setDraft: (draft: ConfigDraft) => void;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {config.schema.map((field) => (
        <div key={field.key} data-config-field={field.key}>
          <SchemaField field={field} draft={draft} error={errors[field.key]} onChange={setDraft} />
        </div>
      ))}
    </div>
  );
}

function ConfigBody({
  query,
  config,
  draft,
  errors,
  setDraft,
  save,
  onRetry,
}: {
  query: ConfigQueryView;
  config?: PluginHostConfigResponse['data'];
  draft: ConfigDraft | null;
  errors: Record<string, string>;
  setDraft: (draft: ConfigDraft) => void;
  save: Pick<SaveView, 'isError' | 'error'>;
  onRetry: () => void;
}) {
  const errorItems = config
    ? config.schema
        .filter((field) => Boolean(errors[field.key]))
        .map((field) => ({ field: field.key, label: field.label, message: errors[field.key] }))
    : [];
  const errorSignature = Object.keys(errors).join('|');
  useEffect(() => {
    if (!save.isError || !errorItems.length) return;
    focusConfigField(errorItems[0].field);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在提交失败/字段错误集合变化时聚焦首个错误
  }, [save.isError, errorSignature]);
  return (
    <DialogBody className="space-y-4">
      {errorItems.length ? (
        <FormErrorSummary errors={errorItems} onNavigate={focusConfigField} />
      ) : null}
      {query.isPending ? (
        <div role="status" aria-label="正在读取配置">
          <LoadingState variant="form" label="正在读取配置" />
        </div>
      ) : null}
      {query.isError ? <ErrorState compact error={query.error} onRetry={onRetry} /> : null}
      {config && config.schema.length === 0 ? (
        <div className="text-body text-muted">该插件没有配置项</div>
      ) : null}
      {config && draft && config.schema.length > 0 ? (
        <ConfigFieldGrid config={config} draft={draft} errors={errors} setDraft={setDraft} />
      ) : null}
      {save.isError && !errorItems.length ? (
        <div
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft p-2 text-meta text-danger"
        >
          {errorLabel((save.error as ApiError)?.code || '')}：{errorMessage(save.error)}
        </div>
      ) : null}
    </DialogBody>
  );
}

function ConfigFooter({
  config,
  draft,
  enabled,
  save,
  onClose,
}: {
  config?: PluginHostConfigResponse['data'];
  draft: ConfigDraft | null;
  enabled: boolean;
  save: SaveView;
  onClose: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
        取消
      </Button>
      <Button
        variant={config?.configReload === 'restart' && enabled ? 'secondary' : 'primary'}
        data-testid="plugin-config-save"
        loading={save.isPending && save.variables === false}
        loadingLabel="保存中"
        disabled={!config || !draft || save.isPending}
        onClick={() => save.mutate(false)}
      >
        保存
      </Button>
      {config?.configReload === 'restart' && enabled ? (
        <Button
          variant="primary"
          data-testid="plugin-config-save-restart"
          loading={save.isPending && save.variables === true}
          loadingLabel="重启中"
          disabled={!draft || save.isPending}
          onClick={() => save.mutate(true)}
        >
          保存并重启
        </Button>
      ) : null}
    </DialogFooter>
  );
}

export interface PluginConfigDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pluginId: string;
  pluginName: string;
  enabled: boolean;
}

export function PluginConfigDialog({
  open,
  onOpenChange,
  pluginId,
  pluginName,
  enabled,
}: PluginConfigDialogProps) {
  const { query, draft, setDraft, save } = useConfigDialog(open, pluginId, onOpenChange);
  const config = query.data?.data;
  const errors = fieldErrorsOf(save.error);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!save.isPending) onOpenChange(next);
      }}
    >
      <DialogContent size="md" data-testid="dialog-plugin-config" hideClose={save.isPending}>
        <DialogHeader>
          <DialogTitle>配置 {pluginName}</DialogTitle>
          <DialogDescription>
            {config?.configReload === 'live'
              ? '保存后立即生效。'
              : '修改需要重启插件后生效，可使用「保存并重启」。'}
          </DialogDescription>
        </DialogHeader>
        <ConfigBody
          query={query}
          config={config}
          draft={draft}
          errors={errors}
          setDraft={setDraft}
          save={save}
          onRetry={() => void query.refetch()}
        />
        <ConfigFooter
          config={config}
          draft={draft}
          enabled={enabled}
          save={save}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
