/*
 * 资源级 Thinking 策略受控字段：AI 模型新建弹窗与编辑器基础信息共用。
 * 使用原生下拉，沿用既有 44px 触控高度与 16px 移动端字号。
 */
import { FormField } from '@/components/common/form-field';
import { NativeSelect } from '@/components/ui/input';
import {
  AI_THINKING_POLICY_HINT,
  AI_THINKING_POLICY_LABELS,
  AI_THINKING_POLICY_VALUES,
  type AiThinkingPolicy,
} from '../ai-model/thinking-policy';

export interface ThinkingPolicyFieldProps {
  id: string;
  value: AiThinkingPolicy;
  onChange: (value: AiThinkingPolicy) => void;
  onBlur?: () => void;
  error?: string | null;
  testId?: string;
  /** 编辑器错误摘要跳转目标：外层容器带 data-connection-field 与 tabIndex。 */
  dataField?: string;
}

export function ThinkingPolicyField({
  id,
  value,
  onChange,
  onBlur,
  error,
  testId,
  dataField,
}: ThinkingPolicyFieldProps) {
  const field = (
    <FormField label="Thinking 策略" htmlFor={id} hint={AI_THINKING_POLICY_HINT} error={error}>
      <NativeSelect
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value as AiThinkingPolicy)}
        onBlur={onBlur}
        data-testid={dataField ? undefined : testId}
      >
        {AI_THINKING_POLICY_VALUES.map((option) => (
          <option key={option} value={option}>
            {AI_THINKING_POLICY_LABELS[option]}
          </option>
        ))}
      </NativeSelect>
    </FormField>
  );
  if (!dataField) return field;
  return (
    <div data-connection-field={dataField} data-testid={testId} tabIndex={-1} className="min-w-0">
      {field}
    </div>
  );
}
