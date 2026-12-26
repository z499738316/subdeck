/**
 * 模型配置表单部件（批次 4 收尾拆分，02-ui §8.3）：地址/模型输入、API Key 区
 * （密钥永不回显）、保存/测试/撤销按钮行。拆分自 model-config-panel.tsx
 * （只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SecretField } from '@/components/common/secret-field';
import type { AiWorkbenchConfigResponse } from '@/lib/contracts/generated';

/** 服务端配置视图：直接取契约生成物类型（批次 4 返工 M-1：键名与后端一致 aiBaseUrl/aiModel/aiApiKeySet/aiApiKeyMask）。 */
export type ConfigView = AiWorkbenchConfigResponse['data'];

/** 接口地址与模型输入。 */
export function ConfigUrlModelFields({
  baseUrl,
  model,
  onBaseUrlChange,
  onModelChange,
}: {
  baseUrl: string;
  model: string;
  onBaseUrlChange(value: string): void;
  onModelChange(value: string): void;
}): React.ReactElement {
  return (
    <>
      <label className="grid gap-1 text-sm" htmlFor="config-base-url">
        <span className="text-muted">接口地址</span>
        <Input
          id="config-base-url"
          value={baseUrl}
          onChange={(event) => onBaseUrlChange(event.target.value)}
          placeholder="以 /v1 结尾"
          data-testid="config-base-url"
        />
      </label>
      <label className="grid gap-1 text-sm" htmlFor="config-model">
        <span className="text-muted">模型</span>
        <Input
          id="config-model"
          value={model}
          onChange={(event) => onModelChange(event.target.value)}
          data-testid="config-model"
        />
      </label>
    </>
  );
}

export interface ConfigKeySectionProps {
  saved: ConfigView | null;
  apiKey: string;
  onApiKeyChange(value: string): void;
  clearArmed: boolean;
  /** 「更换」：置空格值触发表单重填（原文为 setApiKey(' ')）。 */
  onRotate(): void;
  /** 「清除」：打开清除确认弹窗。 */
  onClearOpen(): void;
  fieldError: string | null;
}

/** 新钥输入（原文两处 SecretField 配置一致，抽为同一部件）。 */
function NewKeyField({
  apiKey,
  onApiKeyChange,
}: {
  apiKey: string;
  onApiKeyChange(value: string): void;
}): React.ReactElement {
  return (
    <SecretField
      mode="new"
      label="API Key"
      autoComplete="new-password"
      hideStoredPrefixHint
      value={apiKey.trim()}
      onChange={onApiKeyChange}
    />
  );
}

/** API Key 区：已配置显示掩码与更换/清除；未配置直接填新钥；错误行在下方。 */
export function ConfigKeySection({
  saved,
  apiKey,
  onApiKeyChange,
  clearArmed,
  onRotate,
  onClearOpen,
  fieldError,
}: ConfigKeySectionProps): React.ReactElement {
  return (
    <div className="md:col-span-2">
      {saved?.aiApiKeySet ? (
        <div className="grid gap-1 text-sm" data-testid="config-key-masked">
          <span className="text-muted">API Key</span>
          <div className="flex items-center gap-2">
            <code className="rounded-sm bg-code-bg px-2 py-1 font-mono text-code">
              {saved.aiApiKeyMask ?? '已配置'}
            </code>
            <Button
              variant="ghost"
              size="sm"
              onClick={onRotate}
              aria-label="更换 API Key"
              data-testid="config-key-rotate"
            >
              更换
            </Button>
            <Button variant="ghost" size="sm" onClick={onClearOpen} data-testid="config-key-clear">
              清除
            </Button>
            {clearArmed ? <span className="text-meta text-warn">保存后清除</span> : null}
          </div>
          {apiKey !== '' ? <NewKeyField apiKey={apiKey} onApiKeyChange={onApiKeyChange} /> : null}
        </div>
      ) : (
        <NewKeyField apiKey={apiKey} onApiKeyChange={onApiKeyChange} />
      )}
      {fieldError !== null ? (
        <p role="alert" className="mt-1 text-meta text-danger" data-testid="config-key-error">
          {fieldError}
        </p>
      ) : null}
    </div>
  );
}

/** 操作行：保存、保存并测试连接、撤销修改（有改动时）。 */
export function ConfigActionsRow({
  dirty,
  savePending,
  onSave,
  onUndo,
}: {
  dirty: boolean;
  savePending: boolean;
  onSave(thenTest: boolean): void;
  onUndo(): void;
}): React.ReactElement {
  return (
    <div
      className="flex flex-wrap items-center gap-2 md:col-span-2"
      data-testid="model-config-actions"
    >
      <Button onClick={() => onSave(false)} disabled={savePending} data-testid="config-save">
        保存
      </Button>
      <Button
        variant="secondary"
        onClick={() => onSave(true)}
        disabled={savePending}
        data-testid="config-save-test"
      >
        保存并测试连接
      </Button>
      {dirty ? (
        <Button variant="ghost" size="sm" onClick={onUndo}>
          撤销修改
        </Button>
      ) : null}
    </div>
  );
}
