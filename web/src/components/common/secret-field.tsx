import * as React from 'react';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { FormField } from './form-field';
import { OneTimeSecret } from './one-time-secret';
import { StoredSecret } from './secret-field-stored';

export type SecretFieldMode = 'new' | 'stored' | 'oneTime' | 'unset';

export interface SecretFieldProps {
  mode: SecretFieldMode;
  value?: string;
  onChange?: (value: string) => void;
  hasValue?: boolean;
  onRotate?: () => void;
  onClear?: () => void;
  onCopyLink?: () => void;
  oneTimeValue?: string;
  onDismiss?: () => void;
  minLength?: number;
  disabledReason?: string;
  copyDisabledReason?: string;
  onCopyRetry?: () => void;
  label?: string;
  hint?: React.ReactNode;
  id?: string;
  autoComplete?: string;
  /** 关闭「保存后仅显示掩码，请先复制保存。」前缀（AI 工作台模型密钥：永不回显语义）。默认显示不变。 */
  hideStoredPrefixHint?: boolean;
}

function renderOneTimeBranch({
  oneTimeValue,
  label,
  hint,
  onDismiss,
}: {
  oneTimeValue: string;
  label: string;
  hint?: React.ReactNode;
  onDismiss?: () => void;
}) {
  return (
    <OneTimeSecret
      title={`${label}（新值）`}
      items={[{ label: `${label}（新值）`, value: oneTimeValue }]}
      description={hint}
      onClose={() => onDismiss?.()}
    />
  );
}

function renderStoredBranch({
  label,
  hint,
  disabledReason,
  copyDisabledReason,
  onCopyRetry,
  onCopyLink,
  onRotate,
  onClear,
}: {
  label: string;
  hint?: React.ReactNode;
  disabledReason?: string;
  copyDisabledReason?: string;
  onCopyRetry?: () => void;
  onCopyLink?: () => void;
  onRotate?: () => void;
  onClear?: () => void;
}) {
  return (
    <StoredSecret
      label={label}
      hint={hint}
      disabledReason={disabledReason}
      copyDisabledReason={copyDisabledReason}
      onCopyRetry={onCopyRetry}
      onCopyLink={onCopyLink}
      onRotate={onRotate}
      onClear={onClear}
    />
  );
}

export function SecretField({
  mode,
  value = '',
  onChange,
  hasValue,
  onRotate,
  onClear,
  onCopyLink,
  oneTimeValue,
  onDismiss,
  minLength,
  disabledReason,
  copyDisabledReason,
  onCopyRetry,
  label = '访问密钥',
  hint,
  id,
  autoComplete,
}: SecretFieldProps) {
  const [visible, setVisible] = React.useState(false);
  const autoId = React.useId();

  if (mode === 'oneTime' && oneTimeValue) {
    return renderOneTimeBranch({ oneTimeValue, label, hint, onDismiss });
  }
  if (mode === 'stored' || (mode === 'unset' && hasValue)) {
    return renderStoredBranch({
      label,
      hint,
      disabledReason,
      copyDisabledReason,
      onCopyRetry,
      onCopyLink,
      onRotate,
      onClear,
    });
  }
  return renderSecretInputField({
    id,
    autoId,
    label,
    hint,
    minLength,
    disabledReason,
    autoComplete,
    value,
    onChange,
    visible,
    onToggle: () => setVisible((current) => !current),
    onHide: () => setVisible(false),
  });
}

interface SecretInputFieldProps {
  hideStoredPrefixHint?: boolean;
  id?: string;
  /** 未显式传 id 时的组件级生成 id：FormField htmlFor 与 Input 用同一值，保证 label 关联。 */
  autoId?: string;
  label: string;
  hint?: React.ReactNode;
  minLength?: number;
  disabledReason?: string;
  autoComplete?: string;
  value: string;
  onChange?: (value: string) => void;
  visible: boolean;
  onToggle: () => void;
  onHide: () => void;
}

function renderSecretInputField(props: SecretInputFieldProps) {
  const disabled = Boolean(props.disabledReason);
  // 显式传 id 的调用方保持既有 DOM（容器与控件同 id，兼容既有测试选择器）；
  // 未传 id 时容器用 autoId、控件用 autoId-control，label 指向控件（修复 axe label 违规且无重复 id）。
  const containerId = props.id || props.autoId;
  const controlId = props.id || `${props.autoId}-control`;
  return (
    <FormField
      label={props.label}
      htmlFor={containerId}
      labelFor={controlId}
      hint={
        props.disabledReason ? undefined : (
          <>
            {props.hideStoredPrefixHint ? null : '保存后仅显示掩码，请先复制保存。'}
            {props.minLength ? `至少 ${props.minLength} 个字符。` : ''} {props.hint}
          </>
        )
      }
      disabledReason={props.disabledReason}
    >
      <SecretInputRow
        controlId={controlId}
        visible={props.visible}
        value={props.value}
        autoComplete={props.autoComplete || 'new-password'}
        disabled={disabled}
        onChange={(value) => props.onChange?.(value)}
        onToggle={props.onToggle}
        onHide={props.onHide}
      />
    </FormField>
  );
}

interface SecretInputRowProps {
  /** FormField cloneElement 注入（id/aria-invalid/aria-describedby）；id 落到外层容器。 */
  id?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
  /** 控件（Input）的 id：与 label 的 htmlFor 对应。 */
  controlId?: string;
  visible: boolean;
  value: string;
  autoComplete: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onToggle: () => void;
  onHide: () => void;
}

function SecretInputRow(props: SecretInputRowProps) {
  return (
    <div id={props.id} className="flex gap-1.5">
      <div className="relative flex-1">
        <Input
          id={props.controlId}
          aria-invalid={props['aria-invalid']}
          aria-describedby={props['aria-describedby']}
          type={props.visible ? 'text' : 'password'}
          value={props.value}
          onChange={(event) => props.onChange(event.target.value)}
          onBlur={props.onHide}
          autoComplete={props.autoComplete}
          spellCheck={false}
          disabled={props.disabled}
          className="pr-9 max-lg:pr-11 font-mono"
        />
        <button
          type="button"
          aria-label={props.visible ? '隐藏密钥输入' : '显示密钥输入'}
          aria-pressed={props.visible}
          onClick={props.onToggle}
          disabled={props.disabled}
          className="absolute right-0.5 top-1/2 inline-flex size-8 max-lg:size-10 -translate-y-1/2 items-center justify-center rounded-xs text-muted hover:bg-surface-hover hover:text-text disabled:text-dim"
        >
          {props.visible ? (
            <EyeOff aria-hidden className="size-4" />
          ) : (
            <Eye aria-hidden className="size-4" />
          )}
        </button>
      </div>
      <span className="inline-flex items-center gap-1 rounded-sm border border-border-soft bg-surface px-2 text-meta text-muted">
        <KeyRound aria-hidden className="size-3.5" />
        仅保存后生效
      </span>
    </div>
  );
}
