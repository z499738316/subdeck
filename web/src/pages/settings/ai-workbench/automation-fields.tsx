/**
 * 自动运行面板的日上限编辑区（批次 3，02-ui §9.4）：整数输入 + 恢复默认 + 保存；
 * 前端拦非法与越界（零请求），保存走同一端点；错误就近 role=alert。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const MIN_DAILY_LIMIT = 1;
const MAX_DAILY_LIMIT = 200;
const DEFAULT_DAILY_LIMIT = 10;

export interface AutomationFieldsProps {
  dailyLimit: number;
  saving: boolean;
  onSaved(value: number): void;
  /** m11：服务端 422 行内错误（role=alert 就近展示；null 不显示）。 */
  error?: string | null;
}

/** 日上限草稿校验：非法 / 越界 / 无变化 → 错误文案；通过 → { value }。 */
function validateDraft(draft: string, current: number): { value: number } | { error: string } {
  const text = draft.trim();
  const value = /^\d{1,3}$/.test(text) ? Number(text) : null;
  if (
    value === null ||
    !Number.isInteger(value) ||
    value < MIN_DAILY_LIMIT ||
    value > MAX_DAILY_LIMIT
  ) {
    return { error: '请输入 1–200 的整数' };
  }
  if (value === current) return { error: '日上限没有变化' };
  return { value };
}

function LimitActions({
  draft,
  saving,
  onDraftChange,
  onReset,
  onSave,
}: {
  draft: string;
  saving: boolean;
  onDraftChange(value: string): void;
  onReset(): void;
  onSave(): void;
}): React.ReactElement {
  return (
    <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
      <Input
        id="automation-daily-limit"
        type="number"
        inputMode="numeric"
        min={MIN_DAILY_LIMIT}
        max={MAX_DAILY_LIMIT}
        step={1}
        value={draft}
        aria-label="单触发器 / 单产出日上限"
        onChange={(event) => onDraftChange(event.target.value)}
        className="lg:w-24"
        data-testid="automation-daily-limit"
      />
      <Button variant="ghost" onClick={onReset} data-testid="automation-reset">
        恢复默认
      </Button>
      <Button onClick={onSave} disabled={saving} data-testid="automation-save">
        保存
      </Button>
    </div>
  );
}

export function AutomationFields({
  dailyLimit,
  saving,
  onSaved,
  error: serverError,
}: AutomationFieldsProps): React.ReactElement {
  const [draft, setDraft] = React.useState(String(dailyLimit));
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  React.useEffect(() => {
    setDraft(String(dailyLimit));
  }, [dailyLimit]);
  const onSave = React.useCallback(() => {
    setError(null);
    setStatus(null);
    const result = validateDraft(draft, dailyLimit);
    if ('error' in result) {
      setError(result.error);
      return;
    }
    onSaved(result.value);
    setStatus('日上限保存成功');
  }, [dailyLimit, draft, onSaved]);
  return (
    <div className="flex flex-col gap-3 pt-4 lg:flex-row lg:items-end lg:justify-between">
      <div className="lg:flex-1">
        <label htmlFor="automation-daily-limit" className="text-body text-text">
          单触发器 / 单产出日上限
        </label>
        <p className="mt-0.5 text-hint text-dim">
          1–200 的整数，默认
          10；达到后当天不再触发并提醒一次。同一个数值也是单个产出每日生成次数的上限
        </p>
        {(error ?? serverError) ? (
          <p role="alert" className="mt-1 text-meta text-danger" data-testid="automation-error">
            {error ?? serverError}
          </p>
        ) : null}
        {status ? (
          <p role="status" className="mt-1 text-meta text-success">
            {status}
          </p>
        ) : null}
      </div>
      <LimitActions
        draft={draft}
        saving={saving}
        onDraftChange={setDraft}
        onReset={() => {
          setDraft(String(DEFAULT_DAILY_LIMIT));
          setError(null);
          setStatus(null);
        }}
        onSave={onSave}
      />
    </div>
  );
}
