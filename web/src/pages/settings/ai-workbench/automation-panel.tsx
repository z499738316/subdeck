/**
 * 自动运行面板（批次 3，N1 / 02-ui §9 / T-S-01~04）：总开关即时保存 + 单触发器日上限
 * 表单保存；写入走 Cookie-only 独立端点 settingsAutomationUpdate（读写 PAT 403）；
 * 越界 422 映射行内错误；两项变更各写一条审计（后端 SETTINGS_FIELDS 白名单）。
 */
import * as React from 'react';
import { InlineError } from '@/components/common/inline-error';
import type { ApiError } from '@/lib/errors';
import { settingsApi } from '@/lib/api/settings';
import { AutomationFields } from './automation-fields';
import { AutomationSwitchRow } from './automation-switch';

const DEFAULT_DAILY_LIMIT = 10;
const MIN_DAILY_LIMIT = 1;
const MAX_DAILY_LIMIT = 200;

interface AutomationState {
  enabled: boolean;
  dailyLimit: number;
}

function readAutomation(settings: Record<string, unknown> | undefined): AutomationState {
  return {
    enabled: settings?.aiTriggerSchedulerEnabled === true,
    dailyLimit:
      typeof settings?.aiTriggerDailyRunLimit === 'number' &&
      Number.isInteger(settings.aiTriggerDailyRunLimit) &&
      (settings.aiTriggerDailyRunLimit as number) >= MIN_DAILY_LIMIT &&
      (settings.aiTriggerDailyRunLimit as number) <= MAX_DAILY_LIMIT
        ? (settings.aiTriggerDailyRunLimit as number)
        : DEFAULT_DAILY_LIMIT,
  };
}

/** 读取（M-3 口径：失败不得把默认值当已加载基线——失败时禁止保存、可重试）。 */
function useLoadedAutomation(): {
  state: AutomationState;
  setState: React.Dispatch<React.SetStateAction<AutomationState>>;
  loaded: boolean;
  loadFailed: boolean;
  reload(): void;
} {
  const [state, setState] = React.useState<AutomationState>({
    enabled: false,
    dailyLimit: DEFAULT_DAILY_LIMIT,
  });
  const [loaded, setLoaded] = React.useState(false);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    void settingsApi
      .settings()
      .then((response) => {
        setState(readAutomation(response.data.settings as unknown as Record<string, unknown>));
        setLoadFailed(false);
        setLoaded(true);
      })
      .catch(() => {
        setLoadFailed(true);
        setLoaded(true);
      });
  }, [attempt]);
  return {
    state,
    setState,
    loaded,
    loadFailed,
    reload: () => setAttempt((n) => n + 1),
  };
}

/** 保存（共用一条请求路径：总开关与日上限同一端点；审计由后端写）。 */
async function saveAutomation(patch: {
  aiTriggerSchedulerEnabled?: boolean;
  aiTriggerDailyRunLimit?: number;
}): Promise<AutomationState> {
  const response = await settingsApi.saveAutomation(patch);
  return readAutomation(response.data.settings as unknown as Record<string, unknown>);
}

/** 面板主体（规模拆分）：开关行 + 日上限行 + 行内错误（m11）。 */
function AutomationBody(): React.ReactElement {
  const { state, setState, loaded, loadFailed, reload } = useLoadedAutomation();
  const [savingLimit, setSavingLimit] = React.useState(false);
  const [savingSwitch, setSavingSwitch] = React.useState(false);
  // m11 终审修复：422 fieldErrors 映射为行内错误（role=alert，就近展示），不再只 toast。
  const [limitError, setLimitError] = React.useState<string | null>(null);
  const [switchError, setSwitchError] = React.useState<string | null>(null);

  const onSaveLimit = React.useCallback(
    (value: number) => {
      setSavingLimit(true);
      setLimitError(null);
      saveAutomation({ aiTriggerDailyRunLimit: value })
        .then((saved) => setState(saved))
        .catch((error: ApiError) => {
          const fieldMessage = error.fieldErrors?.[0]?.message;
          setLimitError(fieldMessage ? `保存失败：${fieldMessage}` : '保存失败：请稍后重试');
        })
        .finally(() => setSavingLimit(false));
    },
    [setState],
  );

  return loadFailed ? (
    <div className="mt-3">
      <InlineError message="设置读取失败" onRetry={reload} />
    </div>
  ) : !loaded ? (
    <div className="mt-3" role="status" aria-busy="true">
      <div className="sd-skeleton h-9 w-full" data-testid="automation-skeleton" />
    </div>
  ) : (
    <div className="mt-3">
      <AutomationSwitchRow
        enabled={state.enabled}
        saving={savingSwitch}
        onSavingChange={setSavingSwitch}
        onSaved={(enabled) => setState((previous) => ({ ...previous, enabled }))}
        onError={setSwitchError}
      />
      {switchError !== null ? (
        <p
          role="alert"
          className="mt-2 text-meta text-danger"
          data-testid="automation-switch-error"
        >
          {switchError}
        </p>
      ) : null}
      <AutomationFields
        dailyLimit={state.dailyLimit}
        saving={savingLimit}
        onSaved={onSaveLimit}
        error={limitError}
      />
    </div>
  );
}

export function AutomationPanel(): React.ReactElement {
  return (
    <section
      aria-labelledby="automation-panel-title"
      data-panel="automation"
      data-testid="automation-panel"
      className="rounded-md border border-border bg-surface-raised p-4"
    >
      <h3
        id="automation-panel-title"
        tabIndex={-1}
        className="text-base font-semibold focus:outline-none"
      >
        自动运行
      </h3>
      <p className="mt-1 text-meta text-muted">
        触发器到点或事件发生时自动发起运行；报表按计划生成并投递，关联事件恢复后自动生成复盘草稿
      </p>
      <AutomationBody />
    </section>
  );
}
