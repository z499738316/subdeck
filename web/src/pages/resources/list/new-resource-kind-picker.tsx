import { handleRadioKeyDown } from '@/lib/radio-group-keys';
import type { ResourceKind } from '@/lib/types';

export type CreateKind = ResourceKind;

/** 规则子类型选择（保留）：不是资源类型选择，用于区分代理规则 / 书源净化 / 书源目录。 */
export function RuleTypePicker({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
}) {
  const options = [
    { key: 'proxy', label: '代理规则', hint: 'mihomo / Clash' },
    { key: 'replace', label: '书源净化', hint: '替换规则 JSON' },
    { key: 'toc', label: '书源目录', hint: '目录规则 JSON' },
  ];
  const keys = options.map((item) => item.key);
  return (
    <div data-testid="field-ruleType">
      <div className="mb-1 text-label font-medium text-text-soft">规则子类型</div>
      <div role="radiogroup" aria-label="规则子类型" className="grid grid-cols-3 gap-1.5">
        {options.map((item) => (
          <button
            key={item.key}
            type="button"
            role="radio"
            aria-checked={value === item.key}
            tabIndex={value === item.key ? 0 : -1}
            data-testid={`field-ruleType-${item.key}`}
            onClick={() => onChange(item.key)}
            onKeyDown={(event) => handleRadioKeyDown(event, keys, value, onChange)}
            className={
              value === item.key
                ? 'flex min-h-10 flex-col items-start rounded-sm border border-accent-border bg-accent-soft px-2 py-1 text-left'
                : 'flex min-h-10 flex-col items-start rounded-sm border border-border bg-surface px-2 py-1 text-left hover:border-border-control'
            }
          >
            <span className="text-label text-text">{item.label}</span>
            <span className="text-meta text-muted">{item.hint}</span>
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert" className="mt-1 text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
