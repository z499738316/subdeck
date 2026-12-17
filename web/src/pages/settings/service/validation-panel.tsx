import { useRef, useState } from 'react';
import { CircleAlert, ShieldCheck, TriangleAlert } from 'lucide-react';
import { EmptyState } from '@/components/common/empty-state';
import { ListPagination } from '@/components/common/list-pagination';
import { LoadingState } from '@/components/common/loading-state';
import { SearchInput } from '@/components/common/search-input';
import { SectionPanel } from '@/components/common/section-panel';
import { StatusLamp } from '@/components/common/status-lamp';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import {
  VALIDATION_STATUS_META,
  readValidationView,
  validatedStatus,
  validationIssuePrefix,
  validationResultText,
  type ValidationPanelState,
  type ValidationResourceIssue,
  type ValidationResourceResult,
  type ValidationView,
} from './validation-model';

const VALIDATION_PAGE_SIZE = 50;

function ValidationIssueLine({ issue }: { issue: ValidationResourceIssue }) {
  const level = issue.level === 'warning' ? 'warning' : 'error';
  const Icon = level === 'error' ? CircleAlert : TriangleAlert;
  const tone = level === 'error' ? 'text-danger' : 'text-warn';
  return (
    <li className={`flex min-w-0 items-start gap-1 break-all text-meta ${tone}`}>
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-all">
        <span className="font-medium">{validationIssuePrefix(issue.level)}</span>
        <span>{issue.message ?? '未知问题'}</span>
      </span>
    </li>
  );
}

function ValidationIssueCounts({ item }: { item: ValidationResourceResult }) {
  return (
    <span className="flex flex-wrap items-center gap-2 text-meta">
      {item.errors > 0 ? (
        <span className="inline-flex items-center gap-1 text-danger">
          <CircleAlert aria-hidden className="size-3.5 shrink-0" />
          {item.errors} 错误
        </span>
      ) : null}
      {item.warnings > 0 ? (
        <span className="inline-flex items-center gap-1 text-warn">
          <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
          {item.warnings} 警告
        </span>
      ) : null}
    </span>
  );
}

function ValidationIssues({ view }: { view: ValidationView }) {
  return (
    <ul className="sd-scroll-x mt-3 max-h-[280px] divide-y divide-border-soft overflow-y-auto rounded-sm border border-border-soft">
      {view.items.map((item, index) => (
        <li
          key={`${String(item.id)}:${index}`}
          className="min-w-0 px-3 py-2"
          data-testid="validation-item"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-words text-body text-text">{item.name}</span>
            <span className="font-mono text-meta text-dim">{item.kind}</span>
            <ValidationIssueCounts item={item} />
          </div>
          <ul className="mt-1 flex flex-col gap-0.5">
            {item.issues.map((issue, issueIndex) => (
              <ValidationIssueLine
                key={`${issue.message ?? 'issue'}-${issueIndex}`}
                issue={issue}
              />
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function ValidationRunBar({
  checking,
  view,
  query,
  onQueryChange,
  onRun,
}: {
  checking: boolean;
  view: ValidationView | undefined;
  query: string;
  onQueryChange: (value: string) => void;
  onRun: () => void;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        size="sm"
        onClick={onRun}
        loading={checking}
        data-testid="action-run-validation"
      >
        <ShieldCheck aria-hidden className="size-3.5" />
        校验全部资源
      </Button>
      <SearchInput
        id="settings-validation-search"
        value={query}
        onChange={onQueryChange}
        placeholder="搜索问题资源"
        label="搜索问题资源"
        debounceMs={250}
        className="w-full max-w-[320px] max-md:max-w-none max-md:basis-full"
      />
      {view ? (
        <span className="text-meta text-muted" data-testid="validation-summary">
          {validationResultText(view)}
        </span>
      ) : null}
    </div>
  );
}

interface ValidationPanelController {
  state: ValidationPanelState;
  pageLoading: boolean;
  query: string;
  setQuery: (value: string) => void;
  load: (targetPage: number, mode: 'run' | 'page') => Promise<void>;
}

function useValidationPanel(): ValidationPanelController {
  const [state, setState] = useState<ValidationPanelState>({ status: 'unchecked' });
  const [pageLoading, setPageLoading] = useState(false);
  const [query, setQuery] = useState('');
  const queryRef = useRef('');

  const load = async (targetPage: number, mode: 'run' | 'page') => {
    const q = queryRef.current.trim();
    if (mode === 'run') {
      setState({ status: 'checking', page: targetPage });
      setPageLoading(false);
    } else {
      setPageLoading(true);
    }
    try {
      const response = await api.validateResources({
        page: targetPage,
        pageSize: VALIDATION_PAGE_SIZE,
        ...(q ? { q } : {}),
      });
      const view = readValidationView(response);
      setState({ status: validatedStatus(view), view, page: view.pagination.page });
    } catch (error) {
      setState({ status: 'error', error: errorMessage(error), page: targetPage });
    } finally {
      setPageLoading(false);
    }
  };

  const changeQuery = (value: string) => {
    queryRef.current = value;
    setQuery(value);
    if (state.status === 'passed' || state.status === 'problems') {
      void load(1, 'page');
    }
  };

  return { state, pageLoading, query, setQuery: changeQuery, load };
}

function ValidationErrorAlert({ error, onRetry }: { error?: string; onRetry: () => void }) {
  return (
    <div role="alert" className="mt-3 rounded-sm border border-danger/40 bg-danger-soft px-3 py-2">
      <p className="text-meta text-danger">校验失败：{error}</p>
      <Button variant="ghost" size="sm" className="mt-1" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}

function ValidationResults({
  view,
  query,
  onPageChange,
}: {
  view: ValidationView;
  query: string;
  onPageChange: (page: number) => void;
}) {
  if (view.pagination.total === 0) {
    return (
      <EmptyState
        compact
        className="mt-3"
        title="没有问题资源。"
        description={query.trim() ? '换个关键词或清空搜索。' : undefined}
      />
    );
  }
  return (
    <>
      <ValidationIssues view={view} />
      <ListPagination
        className="mt-3"
        total={view.pagination.total}
        page={view.pagination.page}
        pageSize={view.pagination.pageSize}
        pageCount={view.pagination.totalPages}
        unit="个"
        onPageChange={onPageChange}
      />
    </>
  );
}

export function ValidationPanel() {
  const { state, pageLoading, query, setQuery, load } = useValidationPanel();
  const meta = VALIDATION_STATUS_META[state.status];
  const view = state.status === 'checking' || state.status === 'error' ? undefined : state.view;
  const loading = state.status === 'checking' || pageLoading;
  return (
    <SectionPanel
      title="资源格式校验"
      meta={<StatusLamp status={meta.lamp} label={meta.label} />}
      data-testid="panel-validation"
    >
      <p className="text-meta text-muted">
        按当前保存规则重新扫描全部资源；只读，不修改任何内容。结果只显示资源名称与问题，不包含内容、来源链接或密钥。
      </p>
      <ValidationRunBar
        checking={state.status === 'checking'}
        view={view}
        query={query}
        onQueryChange={setQuery}
        onRun={() => void load(1, 'run')}
      />
      {state.status === 'error' ? (
        <ValidationErrorAlert
          error={state.error}
          onRetry={() => void load(state.page ?? 1, 'run')}
        />
      ) : null}
      {loading ? (
        <LoadingState
          variant="table"
          rows={4}
          className="mt-3"
          label={state.status === 'checking' ? '正在校验全部资源…' : '正在加载校验结果'}
        />
      ) : null}
      {view && !pageLoading ? (
        <ValidationResults
          view={view}
          query={query}
          onPageChange={(next) => void load(next, 'page')}
        />
      ) : null}
    </SectionPanel>
  );
}
