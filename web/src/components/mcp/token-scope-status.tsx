import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/common/error-state';
import type { TokenCreateValues } from './token-model';

interface ScopeModeChoicesProps {
  values: TokenCreateValues;
  enabledCount: number;
  customDisabled: boolean;
  customReason: string;
  patch: (next: Partial<TokenCreateValues>) => void;
}

export function ScopeModeChoices(props: ScopeModeChoicesProps) {
  const { values, enabledCount, customDisabled, customReason, patch } = props;
  const card =
    'flex min-h-10 cursor-pointer items-start gap-2 rounded-sm border border-border bg-surface-sunken p-2.5 has-[:checked]:border-accent has-[:checked]:bg-accent-soft';
  return (
    <div role="radiogroup" aria-label="工具范围" className="grid gap-2 sm:grid-cols-2">
      <label className={card}>
        <input
          type="radio"
          name="mcp-token-scope"
          aria-labelledby="mcp-token-scope-label-all"
          className="mt-1"
          value="all"
          checked={values.scopeMode === 'all'}
          onChange={() => patch({ scopeMode: 'all' })}
        />
        <span className="min-w-0" id="mcp-token-scope-label-all">
          <span className="block text-label font-medium text-text">全部已启用工具</span>
          <span className="block text-meta text-muted">
            包含当前已启用的 {enabledCount} 个工具，以及之后新启用的工具
          </span>
        </span>
      </label>
      <label className={`${card} ${customDisabled ? 'cursor-not-allowed opacity-70' : ''}`}>
        <input
          type="radio"
          name="mcp-token-scope"
          className="mt-1"
          value="custom"
          disabled={customDisabled}
          checked={values.scopeMode === 'custom'}
          onChange={() => patch({ scopeMode: 'custom' })}
        />
        <span className="min-w-0">
          <span className="block text-label font-medium text-text">自定义工具</span>
          <span className="block text-meta text-muted">仅包含勾选的工具；至少选择 1 个</span>
          {customReason ? <span className="block text-meta text-warn">{customReason}</span> : null}
        </span>
      </label>
    </div>
  );
}

interface ScopeNoticesProps {
  values: TokenCreateValues;
  error: unknown;
  enabledCount: number;
  staleCount: number;
  loading: boolean;
  onRetry: () => void;
  onCleanup: () => void;
}

export function ScopeNotices(props: ScopeNoticesProps) {
  const { values, error, enabledCount, staleCount, loading } = props;
  const warn = 'rounded-sm bg-warn-soft px-2.5 py-2 text-meta text-warn';
  return (
    <>
      {values.scopeMode === 'all' && !loading && !error && enabledCount === 0 ? (
        <p className={warn}>
          当前没有已启用工具，「全部已启用」范围目前为空；后续启用的工具会自动纳入此 Token。
        </p>
      ) : null}
      {error && values.scopeMode === 'custom' && (values.selectedTools ?? []).length ? (
        <p className={warn}>工具列表读取失败，无法校验所选范围；请重试。</p>
      ) : null}
      {error && values.scopeMode === 'all' ? (
        <div className="flex flex-col gap-2">
          <ErrorState compact error={error} onRetry={props.onRetry} />
          <p className="text-meta text-warn">
            工具列表读取失败，无法校验所选范围；请重试。“全部已启用工具”仍可提交。
          </p>
        </div>
      ) : null}
      {!error && staleCount > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-meta text-warn">所选工具有 {staleCount} 个已不再启用。</span>
          <Button size="sm" variant="secondary" onClick={props.onCleanup}>
            清理失效选择
          </Button>
        </div>
      ) : null}
    </>
  );
}
