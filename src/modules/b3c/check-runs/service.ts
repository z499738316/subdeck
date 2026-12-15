/* check-runs 统一作业编排：创建/查询/列表/取消/导出。 */
import { HttpError } from '../../../infra/errors.js';
import { CHECK_RUN_TYPES, typeFromCheckRunId } from '../ids.js';
import {
  bookSourceRunView,
  runView,
  runViewForList,
  sortRunViews,
  subscriptionRunView,
  tvboxRunView,
} from '../check-run-view.js';
import { paginationOf, readPagination } from '../../b3b/service.js';
import type { CheckRunView, RunRowLike, RunStateBase, RunStateLike } from '../check-run-view.js';

export interface CheckRunCreateInput {
  type?: unknown;
  scope?: unknown;
}

export interface CheckRunListQuery {
  type?: unknown;
  status?: unknown;
  page?: unknown;
  pageSize?: unknown;
}

export interface CheckRunExportQuery {
  status?: string;
}

type DisposeOptions = { budgetMs?: number } | number;
type DisposableDomain = { dispose?: (options?: DisposeOptions) => unknown };

interface SubscriptionDomain extends DisposableDomain {
  startRun(input: { scope: unknown }): Promise<RunStateLike>;
  getRun(id: unknown): CheckRunView | null;
  listRuns(): RunStateLike[];
  cancelRun(id: unknown): { state: RunStateLike; firstTime: boolean };
}

interface BookSourceDomain extends DisposableDomain {
  startRun(input: { scope: unknown }): {
    state: RunStateBase;
    remaining: number;
    truncatedTargets?: number;
  };
  getRun(id: unknown): CheckRunView | null;
  getRunRow(id: unknown): RunRowLike | null;
  getRunState(id: unknown): RunStateBase | null;
  listRuns(): Array<{ row: RunRowLike; state?: RunStateBase | null }>;
  cancelRun(id: unknown): { view: CheckRunView | null; firstTime: boolean };
  exportRun(
    row: RunRowLike | null,
    options: { status: string; state: RunStateBase | null },
  ): unknown;
}

interface TvboxDomain extends DisposableDomain {
  startRun(input: { scope: unknown }): {
    state: RunStateBase;
    remaining: number;
    truncatedTargets: number;
  };
  getRun(id: unknown): CheckRunView | null;
  getRunRow(id: unknown): RunRowLike | null;
  listRuns(): Array<{ row: RunRowLike; state: RunStateBase | null }>;
  cancelRun(id: unknown): { view: CheckRunView | null; firstTime: boolean };
}

export interface CheckRunDomains {
  subscription: SubscriptionDomain;
  bookSource: BookSourceDomain;
  tvbox: TvboxDomain;
}

/** domains 允许部分注入（测试可只给一域）；访问缺失域与 base 一样是编程错误。 */
function requireDomain<T>(domain: T | undefined, name: string): T {
  if (!domain) throw new TypeError(`b3c ${name} domain 未注入`);
  return domain;
}

function typeError(): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: 'body.type', message: 'type 必须是 subscription/book-source/tvbox' }],
  });
}

function unknownRun(): HttpError {
  return new HttpError(404, '体检作业不存在', { code: 'check_run_not_found' });
}

function validateStatus(status: unknown): string {
  if (status === undefined) return 'all';
  const value = String(status);
  if (!['all', 'queued', 'running', 'finished', 'failed', 'cancelled'].includes(value)) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'query.status', message: '状态枚举不合法' }],
    });
  }
  return value;
}

function createViewFor(
  domains: Partial<CheckRunDomains>,
  type: string,
  state: RunStateBase,
): CheckRunView | null {
  if (type === 'subscription') return runView('subscription', null, state);
  const row =
    type === 'book-source'
      ? requireDomain(domains.bookSource, 'bookSource').getRunRow(state.id)
      : requireDomain(domains.tvbox, 'tvbox').getRunRow(state.id);
  return runView(type, row, state);
}

async function createRun(domains: Partial<CheckRunDomains>, input: CheckRunCreateInput = {}) {
  const type = String(input.type || '');
  if (!CHECK_RUN_TYPES.includes(type)) throw typeError();
  const scope = input.scope && typeof input.scope === 'object' ? input.scope : { mode: 'all' };
  if (type === 'subscription') {
    const subscription = requireDomain(domains.subscription, 'subscription');
    const state = await subscription.startRun({ scope });
    return { view: subscriptionRunView(state), type };
  }
  if (type === 'book-source') {
    const bookSource = requireDomain(domains.bookSource, 'bookSource');
    const result = await bookSource.startRun({ scope });
    return { view: createViewFor(domains, 'book-source', result.state), type };
  }
  const tvbox = requireDomain(domains.tvbox, 'tvbox');
  const result = await tvbox.startRun({ scope });
  return {
    view: createViewFor(domains, 'tvbox', result.state),
    type,
    // 范围截断/请求上限信息只进创建审计与内部结果，CheckRunView 契约不变。
    truncatedResources: result.remaining,
    truncatedTargets: result.truncatedTargets,
  };
}

function detectType(domains: Partial<CheckRunDomains>, id: unknown): string | null {
  const prefixed = typeFromCheckRunId(id);
  if (prefixed) return prefixed;
  if (requireDomain(domains.bookSource, 'bookSource').getRunRow(id)) return 'book-source';
  if (requireDomain(domains.tvbox, 'tvbox').getRunRow(id)) return 'tvbox';
  return null;
}

function getRun(domains: Partial<CheckRunDomains>, id: unknown): CheckRunView | null {
  const type = detectType(domains, id);
  if (!type) throw unknownRun();
  if (type === 'subscription')
    return requireDomain(domains.subscription, 'subscription').getRun(id);
  if (type === 'book-source') return requireDomain(domains.bookSource, 'bookSource').getRun(id);
  return requireDomain(domains.tvbox, 'tvbox').getRun(id);
}

function getRow(domains: Partial<CheckRunDomains>, id: unknown): RunRowLike | null {
  const type = detectType(domains, id);
  if (!type) throw unknownRun();
  if (type === 'subscription') return null;
  return type === 'book-source'
    ? requireDomain(domains.bookSource, 'bookSource').getRunRow(id)
    : requireDomain(domains.tvbox, 'tvbox').getRunRow(id);
}

function collectViews(domains: Partial<CheckRunDomains>, typeFilter: string): CheckRunView[] {
  const views: CheckRunView[] = [];
  if (!typeFilter || typeFilter === 'subscription') {
    const subscription = requireDomain(domains.subscription, 'subscription');
    for (const state of subscription.listRuns()) {
      views.push(subscriptionRunView(state, { includeItems: false }));
    }
  }
  if (!typeFilter || typeFilter === 'book-source') {
    const bookSource = requireDomain(domains.bookSource, 'bookSource');
    for (const entry of bookSource.listRuns()) {
      views.push(bookSourceRunView(entry.row, entry.state, { includeItems: false }));
    }
  }
  if (!typeFilter || typeFilter === 'tvbox') {
    const tvbox = requireDomain(domains.tvbox, 'tvbox');
    for (const entry of tvbox.listRuns()) {
      views.push(tvboxRunView(entry.row, entry.state, { includeItems: false }));
    }
  }
  return views;
}

function listRuns(domains: Partial<CheckRunDomains>, query: CheckRunListQuery = {}) {
  const typeFilter = query.type === undefined ? '' : String(query.type);
  if (typeFilter && !CHECK_RUN_TYPES.includes(typeFilter)) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'query.type', message: '类型枚举不合法' }],
    });
  }
  const status = validateStatus(query.status);
  const views = collectViews(domains, typeFilter);
  const filtered = status === 'all' ? views : views.filter((view) => view.status === status);
  const sorted = sortRunViews(filtered);
  const { page, pageSize, offset } = readPagination(query);
  return {
    data: sorted.slice(offset, offset + pageSize),
    pagination: paginationOf({ page, pageSize, total: sorted.length }),
  };
}

function cancelRun(domains: Partial<CheckRunDomains>, id: unknown) {
  const type = detectType(domains, id);
  if (!type) throw unknownRun();
  if (type === 'subscription') {
    const result = requireDomain(domains.subscription, 'subscription').cancelRun(id);
    return { view: subscriptionRunView(result.state), firstTime: result.firstTime, type };
  }
  const result =
    type === 'book-source'
      ? requireDomain(domains.bookSource, 'bookSource').cancelRun(id)
      : requireDomain(domains.tvbox, 'tvbox').cancelRun(id);
  return { view: result.view, firstTime: result.firstTime, type };
}

function exportRun(
  domains: Partial<CheckRunDomains>,
  id: unknown,
  query: CheckRunExportQuery = {},
) {
  const type = detectType(domains, id);
  if (!type) throw unknownRun();
  if (type === 'subscription') {
    requireDomain(domains.subscription, 'subscription').getRun(id);
  } else if (!getRow(domains, id)) {
    throw unknownRun();
  }
  if (type !== 'book-source') {
    throw new HttpError(422, '该作业类型不支持导出', {
      code: 'unsupported_export_type',
      details: { type },
    });
  }
  const bookSource = requireDomain(domains.bookSource, 'bookSource');
  const row = bookSource.getRunRow(id);
  return bookSource.exportRun(row, {
    status: query.status || 'all',
    state: bookSource.getRunState(id),
  });
}

export function createCheckRunService(domains: Partial<CheckRunDomains> = {}) {
  async function dispose(options?: DisposeOptions): Promise<void> {
    const candidates = [domains.subscription, domains.bookSource, domains.tvbox];
    await Promise.all(
      candidates.map(async (domain) => {
        const stop = (domain as DisposableDomain | undefined)?.dispose;
        if (typeof stop !== 'function') return;
        try {
          await stop.call(domain, options);
        } catch {
          /* 单个域停止失败不阻断其他域 */
        }
      }),
    );
  }
  return {
    create: (input?: CheckRunCreateInput) => createRun(domains, input),
    get: (id: unknown) => getRun(domains, id),
    getRow: (id: unknown) => getRow(domains, id),
    list: (query?: CheckRunListQuery) => listRuns(domains, query),
    cancel: (id: unknown) => cancelRun(domains, id),
    exportRun: (id: unknown, query?: CheckRunExportQuery) => exportRun(domains, id, query),
    dispose,
    statusOf: (id: unknown) => {
      const view = getRun(domains, id);
      // base 直接读 view.status；null 时由 V8 抛同型 TypeError（该路径未被路由使用）。
      if (!view) throw new TypeError("Cannot read properties of null (reading 'status')");
      return view.status;
    },
    detectType: (id: unknown) => detectType(domains, id),
    runViewForList,
  };
}
