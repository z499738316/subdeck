/*
 * 订阅输出格式与格式选项表单：订阅公开链接弹窗与密钥链接弹窗共用。
 */
import { useId } from 'react';
import type { RuleFormat } from '@/pages/aggregates/aggregate-types';
import { NativeSelect } from '@/components/ui/input';

const OPTIONS = [
  { key: 'includeUnsupportedProxy', label: '含不支持的协议' },
  { key: 'prettyYaml', label: '更易读的 YAML' },
  { key: 'noFlow', label: '不查询订阅流量' },
] as const;

export function LinkOptions({
  target,
  options,
  formats,
  disabled,
  onTarget,
  onOptions,
}: {
  target: string;
  options: Record<string, boolean>;
  formats: RuleFormat[];
  disabled: boolean;
  onTarget: (value: string) => void;
  onOptions: (value: Record<string, boolean>) => void;
}) {
  const formatDescId = useId();
  const current = formats.find((format) => format.id === target);
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="flex flex-col gap-1">
        <label className="flex flex-col gap-1 text-label">
          输出格式
          <NativeSelect
            value={target}
            disabled={disabled}
            aria-describedby={formatDescId}
            onChange={(event) => onTarget(event.target.value)}
          >
            {formats.map((format) => (
              <option key={format.id} value={format.id}>
                {format.label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <p id={formatDescId} className="text-meta text-muted">
          {current?.description}
        </p>
      </div>
      <div
        role="group"
        aria-label="格式选项"
        className="flex flex-wrap items-center gap-3 text-meta text-text-soft"
      >
        {OPTIONS.map((option) => (
          <label key={option.key} className="flex min-h-10 items-center gap-1.5">
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-accent-fill)]"
              checked={Boolean(options[option.key])}
              disabled={disabled}
              onChange={(event) => onOptions({ ...options, [option.key]: event.target.checked })}
            />
            {option.label}
          </label>
        ))}
      </div>
    </div>
  );
}
