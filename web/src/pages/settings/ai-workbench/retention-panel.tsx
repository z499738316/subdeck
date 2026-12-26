/**
 * 对话保留期面板（批次 4，02-ui §8.5）：7–365 整数；调小二次确认（正文按实际
 * 清理范围：对话、运行记录、事件与未决提案——T21-02 定稿口径）。
 * 确认框拆分在 retention-confirm-dialog.tsx（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { settingsApi } from '@/lib/api/settings';
import { RetentionConfirmDialog } from './retention-confirm-dialog';

const DEFAULT_DAYS = 90;
const MIN_DAYS = 7;
const MAX_DAYS = 365;

function readRetentionDays(settings: Record<string, unknown> | undefined): number {
  const value = settings?.aiWorkbenchRetentionDays;
  if (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_DAYS &&
    value <= MAX_DAYS
  ) {
    return value;
  }
  return DEFAULT_DAYS;
}

/**
 * 读取当前保留天数。返工 M-3：读取失败不得把默认值当作已加载基线（否则从更大值调小
 * 也不弹缩短确认），失败时置 loadFailed 并由面板显示错误、禁止保存、可重试。
 */
function useLoadedRetention(): {
  days: number;
  setDays(value: number): void;
  loadedDays: number;
  setLoadedDays(value: number): void;
  loaded: boolean;
  loadFailed: boolean;
  reload(): void;
} {
  const [days, setDays] = React.useState<number>(DEFAULT_DAYS);
  const [loadedDays, setLoadedDays] = React.useState<number>(DEFAULT_DAYS);
  const [loaded, setLoaded] = React.useState(false);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    void settingsApi
      .settings()
      .then((response) => {
        const value = readRetentionDays(
          response.data.settings as unknown as Record<string, unknown>,
        );
        setDays(value);
        setLoadedDays(value);
        setLoadFailed(false);
        setLoaded(true);
      })
      .catch(() => {
        setLoadFailed(true);
        setLoaded(true);
      });
  }, [attempt]);
  return {
    days,
    setDays,
    loadedDays,
    setLoadedDays,
    loaded,
    loadFailed,
    reload: () => setAttempt((n) => n + 1),
  };
}

/** 已加载编辑区：天数输入、错误行、操作行、结果行。 */
function RetentionEditor({
  days,
  error,
  result,
  onDaysChange,
  onRestoreDefault,
  onSave,
}: {
  days: number;
  error: string | null;
  result: string | null;
  onDaysChange(value: number): void;
  onRestoreDefault(): void;
  onSave(): void;
}): React.ReactElement {
  return (
    <div className="mt-3 max-w-xs">
      <label className="grid gap-1 text-sm">
        <span className="text-muted">保留天数</span>
        <Input
          type="number"
          min={MIN_DAYS}
          max={MAX_DAYS}
          value={days}
          onChange={(event) => onDaysChange(Number(event.target.value))}
          data-testid="retention-days"
        />
        <span className="text-meta text-muted">
          {MIN_DAYS}–{MAX_DAYS} 的整数，默认 90
        </span>
      </label>
      {error !== null ? (
        <p role="alert" className="mt-1 text-meta text-danger" data-testid="retention-error">
          {error}
        </p>
      ) : null}
      <div className="mt-2 flex gap-2" data-testid="retention-actions">
        <Button variant="ghost" size="sm" onClick={onRestoreDefault}>
          恢复默认
        </Button>
        <Button onClick={onSave} disabled={Number.isNaN(days)} data-testid="retention-save">
          保存
        </Button>
      </div>
      {result !== null ? (
        <p className="mt-1 text-meta text-muted" role="status">
          {result}
        </p>
      ) : null}
    </div>
  );
}

/** 面板头（静态）：标题与说明。 */
function RetentionHead(): React.ReactElement {
  return (
    <>
      <h3
        tabIndex={-1}
        className="text-base font-semibold focus-visible:outline-2 focus-visible:outline-focus-ring"
      >
        对话保留期
      </h3>
      <p className="mt-0.5 text-meta text-muted">到期自动清理</p>
    </>
  );
}

/**
 * 保存闸门 hook（返工 M-3）：输入保存与「恢复默认」共用——目标值小于当前已加载值
 * 必须经「缩短保留期？」二次确认；等于当前值提示没有变化；否则直接保存。
 */
function useRetentionSave(retention: ReturnType<typeof useLoadedRetention>) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [pendingTarget, setPendingTarget] = React.useState<number>(DEFAULT_DAYS);
  const [result, setResult] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const save = async (target: number): Promise<void> => {
    if (!Number.isInteger(target) || target < MIN_DAYS || target > MAX_DAYS) {
      setError(`保留天数须为 ${MIN_DAYS} 到 ${MAX_DAYS} 的整数`);
      return;
    }
    setError(null);
    try {
      await settingsApi.saveSettings({ aiWorkbenchRetentionDays: target } as never);
      retention.setLoadedDays(target);
      retention.setDays(target);
      setResult('对话保留期保存成功');
    } catch {
      setError('保存失败，稍后再试');
    }
  };
  const requestSave = (target: number): void => {
    if (!Number.isInteger(target) || target < MIN_DAYS || target > MAX_DAYS) {
      setError(`保留天数须为 ${MIN_DAYS} 到 ${MAX_DAYS} 的整数`);
      return;
    }
    if (target === retention.loadedDays) {
      setResult('保留期没有变化');
      return;
    }
    if (target < retention.loadedDays) {
      setPendingTarget(target);
      setConfirmOpen(true);
      return;
    }
    void save(target);
  };
  return { confirmOpen, setConfirmOpen, pendingTarget, result, error, save, requestSave };
}

export function RetentionPanel(): React.ReactElement {
  const retention = useLoadedRetention();
  const gate = useRetentionSave(retention);
  return (
    <section
      className="rounded-md border border-border bg-surface-raised p-4"
      data-panel="retention"
      data-testid="retention-panel"
    >
      <RetentionHead />
      {retention.loaded ? (
        retention.loadFailed ? (
          <p
            role="alert"
            className="mt-3 text-meta text-danger"
            data-testid="retention-load-failed"
          >
            保留期读取失败，暂时无法修改。{' '}
            <Button variant="link" size="sm" className="px-0" onClick={retention.reload}>
              重试
            </Button>
          </p>
        ) : (
          <RetentionEditor
            days={retention.days}
            error={gate.error}
            result={gate.result}
            onDaysChange={retention.setDays}
            onRestoreDefault={() => gate.requestSave(DEFAULT_DAYS)}
            onSave={() => gate.requestSave(retention.days)}
          />
        )
      ) : (
        <div className="mt-3 sd-skeleton h-9 w-40" role="status" aria-busy="true" />
      )}
      <RetentionConfirmDialog
        open={gate.confirmOpen}
        onOpenChange={gate.setConfirmOpen}
        days={gate.pendingTarget}
        onSave={(target) => void gate.save(target)}
      />
    </section>
  );
}
