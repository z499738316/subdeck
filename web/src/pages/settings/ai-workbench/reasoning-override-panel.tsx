/**
 * 网关推理全局覆盖面板（批次 5，01 §4.3 / §5-19 补回）：紧急覆盖、模式、阈值三字段。
 * 读取走 GET /api/v1/settings（三键已移出，推理字段保留）；保存走 PUT /api/v1/settings
 * 专用字段（settings 专用路径——网关推理三键本就是网关配置，不经工作台配置端点）。
 * 覆盖是上游兼容问题时的止血开关，无环境变量回落，界面为唯一入口（除直接改库）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { settingsApi } from '@/lib/api/settings';

type ThinkingOverride = 'none' | 'always' | 'never';
type ThinkingMode = '' | 'off' | 'passthrough';

const OVERRIDE_VALUES: ReadonlyArray<ThinkingOverride> = ['none', 'always', 'never'];
const MODE_VALUES: ReadonlyArray<ThinkingMode> = ['', 'off', 'passthrough'];

const OVERRIDE_LABELS: Readonly<Record<ThinkingOverride, string>> = Object.freeze({
  none: '跟随全局阈值',
  always: '始终注入',
  never: '从不注入',
});

const MODE_LABELS: Readonly<Record<ThinkingMode, string>> = Object.freeze({
  '': '跟随上游（留空）',
  off: '关闭思考',
  passthrough: '透传思考',
});

const THRESHOLD_PATTERN = /^$|^\d+$/;

interface LoadedThinking {
  override: ThinkingOverride;
  mode: ThinkingMode;
  minMaxTokens: string;
}

/** 归一化读取值：枚举外回落默认、阈值仅接受非负整数字符串（与后端口径一致）。 */
function normalizeLoaded(raw: {
  aiThinkingOverride?: unknown;
  aiThinkingMode?: unknown;
  aiThinkingMinMaxTokens?: unknown;
}): LoadedThinking {
  const override = OVERRIDE_VALUES.includes(raw.aiThinkingOverride as ThinkingOverride)
    ? (raw.aiThinkingOverride as ThinkingOverride)
    : 'none';
  const rawMode = raw.aiThinkingMode;
  const mode =
    rawMode === '' || MODE_VALUES.includes(rawMode as ThinkingMode)
      ? (rawMode as ThinkingMode)
      : '';
  const tokens = raw.aiThinkingMinMaxTokens;
  const minMaxTokens =
    typeof tokens === 'string' && (tokens === '' || /^\d+$/.test(tokens)) ? tokens : '';
  return { override, mode, minMaxTokens };
}

/** 读取当前推理覆盖三字段；加载失败置 loadFailed（不把默认值当作已加载基线）。 */
function useLoadedThinking(): {
  value: LoadedThinking;
  loaded: boolean;
  loadFailed: boolean;
  reload(): void;
} {
  const [value, setValue] = React.useState<LoadedThinking>({
    override: 'none',
    mode: '',
    minMaxTokens: '',
  });
  const [loaded, setLoaded] = React.useState(false);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    void settingsApi
      .settings()
      .then((response) => {
        setValue(normalizeLoaded(response.data.settings as unknown as Record<string, unknown>));
        setLoadFailed(false);
        setLoaded(true);
      })
      .catch(() => {
        setLoadFailed(true);
        setLoaded(true);
      });
  }, [attempt]);
  return { value, loaded, loadFailed, reload: () => setAttempt((n) => n + 1) };
}

/** 单字段 label 包装（select/input 由调用方给）。 */
function ReasoningField({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <label className="grid gap-1 text-sm">
      <span className="text-muted">{label}</span>
      {children}
      {hint ? <span className="text-meta text-muted">{hint}</span> : null}
    </label>
  );
}

/** 枚举下拉（受控；白名单外值忽略——后端同口径兜底）。 */
function ReasoningSelect({
  label,
  value,
  values,
  labels,
  testId,
  onPick,
}: {
  label: string;
  value: string;
  values: ReadonlyArray<string>;
  labels: Readonly<Record<string, string>>;
  testId: string;
  onPick(value: string): void;
}): React.ReactElement {
  return (
    <ReasoningField label={label}>
      <select
        value={value}
        onChange={(event) => {
          if (!values.includes(event.target.value)) return;
          onPick(event.target.value);
        }}
        data-testid={testId}
      >
        {values.map((item) => (
          <option key={item} value={item}>
            {labels[item]}
          </option>
        ))}
      </select>
    </ReasoningField>
  );
}

/** 三字段编辑区：枚举下拉 × 2 + 阈值文本；非法枚举/阈值由客户端拦截（后端同口径兜底）。 */
function ReasoningEditor({
  value,
  error,
  result,
  saving,
  onChange,
  onSave,
}: {
  value: LoadedThinking;
  error: string | null;
  result: string | null;
  saving: boolean;
  onChange(next: LoadedThinking): void;
  onSave(): void;
}): React.ReactElement {
  return (
    <div className="mt-3 grid max-w-sm gap-2">
      <ReasoningSelect
        label="紧急覆盖"
        value={value.override}
        values={OVERRIDE_VALUES}
        labels={OVERRIDE_LABELS}
        testId="reasoning-override"
        onPick={(item) => onChange({ ...value, override: item as ThinkingOverride })}
      />
      <ReasoningSelect
        label="思考模式"
        value={value.mode}
        values={MODE_VALUES}
        labels={MODE_LABELS}
        testId="reasoning-mode"
        onPick={(item) => onChange({ ...value, mode: item as ThinkingMode })}
      />
      <ReasoningField label="思考阈值（tokens）" hint="非负整数字符串；留空清除（回落 env/默认）">
        <input
          value={value.minMaxTokens}
          onChange={(event) => onChange({ ...value, minMaxTokens: event.target.value })}
          placeholder="留空跟随 env"
          data-testid="reasoning-min-max"
        />
      </ReasoningField>
      {error !== null ? (
        <p role="alert" className="text-meta text-danger" data-testid="reasoning-error">
          {error}
        </p>
      ) : null}
      <div>
        <Button onClick={onSave} disabled={saving} data-testid="reasoning-save">
          保存
        </Button>
      </div>
      {result !== null ? (
        <p className="text-meta text-muted" role="status" data-testid="reasoning-result">
          {result}
        </p>
      ) : null}
    </div>
  );
}

interface ReasoningFormState {
  current: LoadedThinking;
  error: string | null;
  result: string | null;
  saving: boolean;
  loaded: boolean;
  loadFailed: boolean;
  reload(): void;
  onChange(next: LoadedThinking): void;
  save(): void;
}

/** 表单状态与保存链（抽自面板组件满足函数行数上限）：草稿以服务端加载值为基线。 */
function useReasoningForm(): ReasoningFormState {
  const { value, loaded, loadFailed, reload } = useLoadedThinking();
  const [draft, setDraft] = React.useState<LoadedThinking | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const current = draft ?? value;

  React.useEffect(() => {
    // 重新加载后丢弃未保存草稿（以服务端为准）。
    setDraft(null);
  }, [value]);

  const onChange = (next: LoadedThinking) => setDraft(next);
  const save = () => {
    if (!THRESHOLD_PATTERN.test(current.minMaxTokens)) {
      setError('思考阈值需要非负整数字符串，或留空清除');
      return;
    }
    setSaving(true);
    setError(null);
    void settingsApi
      .saveSettings({
        aiThinkingOverride: current.override,
        aiThinkingMode: current.mode,
        aiThinkingMinMaxTokens: current.minMaxTokens,
      })
      .then(() => {
        setSaving(false);
        setResult('已保存，立即生效');
        setDraft(null);
        reload();
      })
      .catch(() => {
        setSaving(false);
        setError('保存失败，请稍后重试');
      });
  };
  return { current, error, result, saving, loaded, loadFailed, reload, onChange, save };
}

export function ReasoningOverridePanel(): React.ReactElement {
  const form = useReasoningForm();
  return (
    <section
      className="rounded-md border border-border bg-surface p-4"
      data-panel="reasoning"
      data-testid="settings-reasoning"
    >
      <h3
        tabIndex={-1}
        className="text-base font-semibold focus-visible:outline-2 focus-visible:outline-focus-ring"
      >
        网关推理全局覆盖
      </h3>
      <p className="mt-0.5 text-meta text-muted">
        上游兼容问题时的止血开关；优先于 env，保存后立即生效（无需重启）
      </p>
      {form.loaded && !form.loadFailed ? (
        <ReasoningEditor
          value={form.current}
          error={form.error}
          result={form.result}
          saving={form.saving}
          onChange={form.onChange}
          onSave={form.save}
        />
      ) : null}
      {form.loadFailed ? (
        <p role="alert" className="mt-2 text-meta text-danger" data-testid="reasoning-load-failed">
          读取失败，当前值未知；保存可能覆盖既有配置
          <button
            className="ml-2 text-foreground underline"
            data-testid="reasoning-reload"
            onClick={form.reload}
          >
            重试
          </button>
        </p>
      ) : null}
    </section>
  );
}
