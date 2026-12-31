/**
 * 回滚提案卡（Phase 4 批 1，02-ui §4–§8）：
 * - 结构识别（diff.rollback 特征）与形状不符回退；不按标题模糊匹配；
 * - 差异段/影响段：方向、计数、行级 +/- 与 sr-only、字段类别、8/5 分批（每次 +20）、
 *   长行折叠、截断/脱敏提示、去路提示、可逆性警告、聚合保留项说明；
 * - 二次确认弹窗：标题、正文两句、警告行、取消初始焦点、按钮样式；
 * - 执行完成要点与警告、validation_failed 原因行、非回滚提案零变化；
 * - AC-21 既有工具调用摘要渲染（三个新工具成功/失败各一例，不显示结果正文）；
 * - 新文件无原生 HTML 注入。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import { ProposalCard, ProposalContent } from './proposal-card';
import { ProposalConfirmDialog } from './proposal-confirm-dialog';
import { ProposalFeedbackMessages } from './proposal-feedback';
import { objectNameFromTitle } from './use-composer-draft';
import { ToolCallList } from './run-card-parts';
import type { FailureCopy, ProposalView } from './workbench-model';
import { isRollback, rollbackViewOf, type RollbackView } from './proposal-rollback-model';

function rollbackView(overrides: Partial<RollbackView> = {}): RollbackView {
  return {
    objectType: 'resource',
    objectKind: 'rules',
    fromVersionNo: 4,
    toVersionNo: 2,
    targetSavedAt: Date.UTC(2026, 11, 20, 8, 30, 0),
    currentRecorded: true,
    counts: {
      added: 5,
      removed: 7,
      changedFields: 3,
      fromBytes: 4096,
      toBytes: 1229,
      truncated: false,
      redacted: false,
    },
    lines: [
      { type: 'del', text: '移除行 1', sensitive: false },
      { type: 'add', text: '新增行 1', sensitive: false },
    ],
    fields: [],
    impactCounts: {
      aggregates: 3,
      publicLinks: 2,
      hiddenLinks: 1,
      cacheEntries: 5,
      boundTokens: 1,
      aiMappings: 0,
      subscriptions: 0,
      truncated: false,
    },
    impactAggregates: [
      { id: 12, name: '家庭规则', kind: 'rules', hidden: false, note: '' },
      { id: 15, name: '主订阅', kind: 'profile', hidden: false, note: '' },
      { id: 18, name: '书源包', kind: 'book_source', hidden: true, note: '引用全部书源' },
    ],
    notes: ['MCP 服务器与 MCP 聚合不引用该对象'],
    ...overrides,
  };
}

function rollbackDiff(view: RollbackView): Record<string, unknown> {
  const { objectType, objectKind, fromVersionNo, toVersionNo, targetSavedAt, currentRecorded } =
    view;
  return {
    rollback: {
      objectType,
      objectKind,
      fromVersionNo,
      toVersionNo,
      targetSavedAt,
      currentRecorded,
    },
    counts: view.counts,
    lines: view.lines,
    fields: view.fields,
    impactCounts: view.impactCounts,
    impactAggregates: view.impactAggregates,
    notes: view.notes,
  };
}

function proposal(overrides: Partial<ProposalView> = {}): ProposalView {
  return {
    id: 901,
    number: 'PB-000901',
    toolName: 'restore_resource_version',
    kind: 'config',
    targetType: 'resource',
    targetId: '7',
    title: '提案 PB-000901 · 回滚 示例规则',
    summary: '回滚到版本 2 · 影响 3 个聚合 · 公开链接 2 条 · 缓存 5 条 · 绑定 Token 1 个',
    payload: { resourceId: 7, versionNo: 2 },
    diff: rollbackDiff(rollbackView()) as unknown as ProposalView['diff'],
    risk: 'write',
    elevated: true,
    status: 'awaiting_approval',
    statusLabel: '待审批',
    proposalRevision: 1,
    requiresConfirm: true,
    snapshotReserved: false,
    ...overrides,
  } as ProposalView;
}

const failure: FailureCopy = {
  message: '执行前校验未通过',
  actions: ['regenerate'],
  disablePrimary: false,
};

it('合法回滚结构：isRollback=true，投影字段齐全', () => {
  const view = rollbackViewOf(proposal());
  expect(view).not.toBeNull();
  expect(view?.fromVersionNo).toBe(4);
  expect(view?.toVersionNo).toBe(2);
  expect(view?.impactCounts.boundTokens).toBe(1);
  expect(isRollback(proposal())).toBe(true);
});

it('非回滚 diff / 原型键 / 形状不符：返回 null 且不抛错（回退通用渲染）', () => {
  for (const diff of [
    null,
    { before: { a: 1 }, after: { a: 2 } },
    { rollback: { objectType: 'unknown' } },
    { rollback: { objectType: 'resource', fromVersionNo: 4, toVersionNo: 2 }, counts: {} },
    { constructor: { objectType: 'resource' } },
  ]) {
    const candidate = proposal({ diff: diff as unknown as ProposalView['diff'] });
    expect(() => rollbackViewOf(candidate)).not.toThrow();
    expect(isRollback(candidate)).toBe(false);
  }
  renderWithProviders(<ProposalContent proposal={proposal({ diff: null })} />);
  expect(screen.getByText(/resourceId: 7/)).toBeInTheDocument();
});

it('结构不符时卡片不显示「回滚」标识，回退通用内容', () => {
  const broken = proposal({
    diff: { rollback: { objectType: 'resource' } } as unknown as ProposalView['diff'],
  });
  renderWithProviders(
    <ProposalCard proposal={broken}>
      <ProposalContent proposal={broken} />
    </ProposalCard>,
  );
  expect(screen.queryByTestId('proposal-rollback-badge')).toBeNull();
  expect(screen.getByTestId('proposal-content')).toBeInTheDocument();
});

it('方向行、计数、图例、去处提示与行级 +/-（sr-only 不靠颜色）', () => {
  renderWithProviders(
    <ProposalCard proposal={proposal()}>
      <ProposalContent proposal={proposal()} />
    </ProposalCard>,
  );
  expect(screen.getByTestId('proposal-rollback-badge')).toHaveTextContent('回滚');
  expect(screen.getByText(/当前 v4 → 回滚到 v2 · 执行后记录为新的恢复版本/)).toBeInTheDocument();
  expect(screen.getByText(/目标版本保存于/)).toBeInTheDocument();
  expect(screen.getByTestId('proposal-rollback-counts')).toHaveTextContent(
    '+5 行 · −7 行 · 3 个字段 · 4.0 KB → 1.2 KB',
  );
  expect(screen.getByText('执行后新增的行带 +，移除的行带 −')).toBeInTheDocument();
  expect(screen.getByText('完整差异请到资源页面的版本对比查看')).toBeInTheDocument();
  const lines = screen.getAllByTestId('proposal-rollback-line');
  expect(lines).toHaveLength(2);
  expect(lines[0]).toHaveTextContent('−');
  expect(lines[0]).toHaveTextContent('移除');
  expect(lines[1]).toHaveTextContent('+');
  expect(lines[1]).toHaveTextContent('新增');
});

it('影响段：固定顺序计数、隐藏标注、备注与 MCP 说明', () => {
  renderWithProviders(<ProposalContent proposal={proposal()} />);
  expect(
    screen.getByText(
      '引用聚合 3 个 · 公开链接 2 条（隐藏 1 条） · 缓存 5 条 · 绑定 Token 1 个 · AI 映射 0 项',
    ),
  ).toBeInTheDocument();
  const items = screen.getAllByTestId('proposal-rollback-impact-item');
  expect(items).toHaveLength(3);
  expect(items[0]).toHaveTextContent('#12 家庭规则 · 规则');
  expect(items[1]).toHaveTextContent('#15 主订阅 · 整包配置');
  expect(items[2]).toHaveTextContent('#18 书源包 · 书源 · 隐藏（引用全部书源）');
  expect(screen.getByText('MCP 服务器与 MCP 聚合不引用该对象')).toBeInTheDocument();
});

it('聚合目标：字段类别行、保留项说明、影响计数含订阅', () => {
  const view = rollbackView({
    objectType: 'aggregate',
    objectKind: 'profile',
    lines: [],
    fields: [
      { field: 'subscriptions', label: '订阅成员', fromBytes: 2048, toBytes: 1024 },
      { field: 'rules', label: '规则引用', fromBytes: 512, toBytes: 256 },
    ],
    counts: {
      added: 0,
      removed: 0,
      changedFields: 2,
      fromBytes: 4096,
      toBytes: 2048,
      truncated: false,
      redacted: true,
    },
    impactCounts: {
      aggregates: 1,
      publicLinks: 1,
      hiddenLinks: 0,
      cacheEntries: 2,
      boundTokens: 0,
      aiMappings: 0,
      subscriptions: 4,
      truncated: false,
    },
  });
  renderWithProviders(
    <ProposalContent
      proposal={proposal({
        targetType: 'aggregate',
        targetId: '3',
        toolName: 'restore_aggregate_version',
        title: '提案 PB-000901 · 回滚 主订阅',
        diff: rollbackDiff(view) as unknown as ProposalView['diff'],
      })}
    />,
  );
  expect(screen.getByText('左为当前，右为回滚后')).toBeInTheDocument();
  expect(screen.getByText('影响为提案生成时的快照')).toBeInTheDocument();
  expect(screen.getByText('订阅成员：2.0 KB → 1.0 KB')).toBeInTheDocument();
  expect(screen.getByText('规则引用：512 B → 256 B')).toBeInTheDocument();
  expect(screen.getByText('敏感字段不显示原值')).toBeInTheDocument();
  expect(screen.getByText('访问密钥、AI 预算与规则引用保持当前值')).toBeInTheDocument();
  expect(screen.getByText(/订阅 4 个/)).toBeInTheDocument();
  expect(screen.getByText('完整差异请到聚合页面的版本对比查看')).toBeInTheDocument();
});

it('长行折叠（>200 码点）、分批展开 8 行 + 每次 20 与全部显示后按钮消失', () => {
  const long = `${'甲'.repeat(205)}`;
  const lines = Array.from({ length: 30 }, (_, index) => ({
    type: (index % 2 === 0 ? 'add' : 'del') as 'add' | 'del',
    text: index === 0 ? long : `差异行 ${index}`,
    sensitive: false,
  }));
  renderWithProviders(
    <ProposalContent
      proposal={proposal({
        diff: rollbackDiff(rollbackView({ lines })) as unknown as ProposalView['diff'],
      })}
    />,
  );
  expect(screen.getAllByTestId('proposal-rollback-line')).toHaveLength(8);
  expect(screen.getByTestId('proposal-fold-text').textContent).toBe(`${'甲'.repeat(200)}…`);
  const more = screen.getByTestId('proposal-rollback-more');
  expect(more).toHaveTextContent('显示其余 22 行');
  fireEvent.click(more);
  expect(screen.getAllByTestId('proposal-rollback-line')).toHaveLength(28);
  fireEvent.click(screen.getByTestId('proposal-rollback-more'));
  expect(screen.getAllByTestId('proposal-rollback-line')).toHaveLength(30);
  expect(screen.queryByTestId('proposal-rollback-more')).toBeNull();
});

it('影响清单分批 5 个 + 每次 20、截断提示与可逆性警告', () => {
  const impactAggregates = Array.from({ length: 20 }, (_, index) => ({
    id: index + 1,
    name: `聚合 ${index + 1}`,
    kind: 'rules',
    hidden: false,
    note: '',
  }));
  const view = rollbackView({
    currentRecorded: false,
    counts: {
      added: 0,
      removed: 0,
      changedFields: 1,
      fromBytes: 1024,
      toBytes: 1024,
      truncated: true,
      redacted: false,
    },
    affected: undefined,
    impactAggregates,
    impactCounts: {
      aggregates: 27,
      publicLinks: 27,
      hiddenLinks: 0,
      cacheEntries: 0,
      boundTokens: 0,
      aiMappings: 0,
      subscriptions: 0,
      truncated: true,
    },
  } as Partial<RollbackView> & { affected?: undefined });
  renderWithProviders(
    <ProposalContent
      proposal={proposal({ diff: rollbackDiff(view) as unknown as ProposalView['diff'] })}
    />,
  );
  expect(screen.getAllByTestId('proposal-rollback-impact-item')).toHaveLength(5);
  expect(screen.getByTestId('proposal-rollback-impact-more')).toHaveTextContent('显示其余 15 个');
  fireEvent.click(screen.getByTestId('proposal-rollback-impact-more'));
  expect(screen.getAllByTestId('proposal-rollback-impact-item')).toHaveLength(20);
  expect(screen.queryByTestId('proposal-rollback-impact-more')).toBeNull();
  expect(screen.getByText('差异过大，仅显示部分行')).toBeInTheDocument();
  expect(screen.getByText('引用聚合较多，仅列出前 20 个')).toBeInTheDocument();
  expect(screen.getByTestId('proposal-rollback-warn')).toHaveTextContent(
    '回滚前内容未留版本记录，执行后无法回到当前内容',
  );
});

function renderConfirmDialog(proposalView: ProposalView) {
  return renderWithProviders(
    <ProposalConfirmDialog
      open
      onOpenChange={() => {}}
      proposal={proposalView}
      primaryLabel="批准并执行"
      style="elevated-outline"
      confirmRef={{ current: { id: 901, revision: 1 } }}
      onConfirm={vi.fn()}
    />,
  );
}

it('标题按标题文法取名，正文为摘要 + 回滚说明，取消为初始焦点且按钮为 Button 样式', async () => {
  renderConfirmDialog(proposal());
  expect(screen.getByRole('alertdialog')).toHaveAccessibleName('批准并执行「示例规则」？');
  expect(screen.getByText(proposal().summary)).toBeInTheDocument();
  expect(
    screen.getByText('执行后内容替换为该版本并记录为新的恢复版本；执行结果写入审计'),
  ).toBeInTheDocument();
  const cancel = screen.getByRole('button', { name: '取消' });
  const accept = screen.getByTestId('proposal-confirm-accept');
  expect(cancel.className).toContain('h-10');
  expect(accept.className).toContain('h-10');
  expect(accept.className).toContain('text-danger');
  await waitFor(() => expect(document.activeElement).toBe(cancel));
});

it('聚合目标正文含访问密钥与 AI 预算保持当前值；不可逆提示显示', () => {
  const view = rollbackView({
    objectType: 'aggregate',
    objectKind: 'profile',
    currentRecorded: false,
  });
  renderConfirmDialog(
    proposal({
      targetType: 'aggregate',
      title: '提案 PB-000901 · 回滚 主订阅',
      diff: rollbackDiff(view) as unknown as ProposalView['diff'],
    }),
  );
  expect(
    screen.getByText(
      '执行后内容替换为该版本并记录为新的恢复版本；访问密钥与 AI 预算保持当前值；执行结果写入审计；执行后会重建订阅链接并对账订阅',
    ),
  ).toBeInTheDocument();
  expect(screen.getByTestId('proposal-confirm-rollback-warn')).toHaveTextContent(
    '回滚前内容未留版本记录，执行后无法回到当前内容',
  );
});

it('聚合目标正文：substore 追加同步 Sub-Store 副作用提示', () => {
  const view = rollbackView({
    objectType: 'aggregate',
    objectKind: 'substore',
  });
  renderConfirmDialog(
    proposal({
      targetType: 'aggregate',
      title: '提案 PB-000901 · 回滚 订阅源',
      diff: rollbackDiff(view) as unknown as ProposalView['diff'],
    }),
  );
  expect(
    screen.getByText(
      '执行后内容替换为该版本并记录为新的恢复版本；访问密钥与 AI 预算保持当前值；执行结果写入审计；执行后同步 Sub-Store',
    ),
  ).toBeInTheDocument();
});

it('影响面扫描超限：计数与截断文案改为未统计/未执行全量扫描', () => {
  const view = rollbackView({
    lines: [],
    fields: [],
    impactAggregates: [],
    impactCounts: {
      aggregates: 0,
      publicLinks: 0,
      hiddenLinks: 0,
      cacheEntries: 0,
      boundTokens: 2,
      aiMappings: 0,
      subscriptions: 0,
      truncated: true,
    },
    notes: ['聚合数量超过扫描上限，未执行全量引用扫描'],
  });
  renderWithProviders(
    <ProposalContent
      proposal={proposal({ diff: rollbackDiff(view) as unknown as ProposalView['diff'] })}
    />,
  );
  expect(screen.getByText('影响面未统计（聚合数量超过扫描上限）')).toBeInTheDocument();
  expect(screen.getByText('未执行全量引用扫描')).toBeInTheDocument();
  expect(screen.queryByText(/仅列出前 0 个/)).toBeNull();
  expect(screen.queryByText(/引用聚合 0 个/)).toBeNull();
  expect(screen.getByText('聚合数量超过扫描上限，未执行全量引用扫描')).toBeInTheDocument();
});

it('currentRecorded=false 且无差异行：空态文案为无版本记录', () => {
  const view = rollbackView({
    currentRecorded: false,
    lines: [],
    fields: [],
    counts: {
      added: 0,
      removed: 0,
      changedFields: 0,
      fromBytes: 0,
      toBytes: 1024,
      truncated: false,
      redacted: false,
    },
  });
  renderWithProviders(
    <ProposalContent
      proposal={proposal({
        summary: '回滚到版本 2 · 影响面未统计（聚合数量超过扫描上限） · 回滚前内容未留版本记录',
        diff: rollbackDiff(view) as unknown as ProposalView['diff'],
      })}
    />,
  );
  expect(screen.getByText('当前内容无版本记录，无法显示差异')).toBeInTheDocument();
  expect(screen.queryByText('没有内容差异')).toBeNull();
});

it('非回滚提案：对象名按书名号取、通用正文与删除类正文不变', () => {
  const createProposal = proposal({
    kind: 'update',
    title: '提案 PB-000002 · 修改 触发器「旧名」',
    diff: null,
    elevated: false,
    summary: '说明',
  });
  renderConfirmDialog(createProposal);
  expect(screen.getByRole('alertdialog')).toHaveAccessibleName('批准并执行「旧名」？');
  expect(screen.getByText('确认后立即执行，执行结果写入审计')).toBeInTheDocument();
  expect(screen.queryByTestId('proposal-confirm-rollback-warn')).toBeNull();
});

it('完成态：message 主句 + warnings 警告行；无内容时兜底「执行完成」', () => {
  const completed = proposal({
    status: 'completed',
    statusLabel: '执行完成',
    execResult: {
      ok: true,
      message: '回滚到版本 2，生成新版本 5；清理订阅缓存 2 条',
      warnings: ['订阅缓存清理失败'],
    },
  });
  const { rerender } = renderWithProviders(
    <ProposalFeedbackMessages proposal={completed} feedback={null} failure={null} />,
  );
  expect(screen.getByTestId('proposal-exec-notes')).toHaveTextContent(
    '回滚到版本 2，生成新版本 5；清理订阅缓存 2 条',
  );
  expect(screen.getByTestId('proposal-exec-warning')).toHaveTextContent('订阅缓存清理失败');
  rerender(
    <ProposalFeedbackMessages
      proposal={proposal({ status: 'completed', execResult: { ok: true } })}
      feedback={null}
      failure={null}
    />,
  );
  expect(screen.getByText('执行完成')).toBeInTheDocument();
});

it('失败态 validation_failed 显示原因行；其他类别不显示', () => {
  const failed = proposal({
    status: 'failed',
    failureKind: 'validation_failed',
    execResult: {
      ok: false,
      failureKind: 'validation_failed',
      message: '该版本与当前内容一致，无需回滚',
    },
  });
  const { rerender } = renderWithProviders(
    <ProposalFeedbackMessages proposal={failed} feedback={null} failure={failure} />,
  );
  expect(screen.getByTestId('proposal-failure-reason')).toHaveTextContent(
    '原因：该版本与当前内容一致，无需回滚',
  );
  rerender(
    <ProposalFeedbackMessages
      proposal={proposal({ status: 'failed', failureKind: 'target_changed', execResult: null })}
      feedback={null}
      failure={{
        message: '对象在此期间有变更，需要重新生成提案',
        actions: ['regenerate'],
        disablePrimary: true,
      }}
    />,
  );
  expect(screen.queryByTestId('proposal-failure-reason')).toBeNull();
});

it('objectNameFromTitle：书名号优先 → 标题文法（封闭动词）→ null', () => {
  expect(objectNameFromTitle('提案 PB-000901 · 回滚 示例规则')).toBe('示例规则');
  expect(objectNameFromTitle('提案 PB-000002 · 修改 触发器「旧名」')).toBe('旧名');
  expect(objectNameFromTitle('提案 PB-000003 · 回滚 资源「示例」')).toBe('示例');
  expect(objectNameFromTitle('提案 PB-000004 · 未知动词 对象')).toBeNull();
  expect(objectNameFromTitle('')).toBeNull();
});

it('三个新工具的既有工具调用行可读：成功/失败文字、工具名原样、不显示结果正文', () => {
  const rows = [
    {
      seq: 1,
      at: 1_700_000_000_000,
      call: 1,
      tool: 'get_config_changes',
      ok: true,
      failure: null,
      hint: null,
      argSummary: '',
      resultSummary: '',
      durationMs: 12,
      source: '',
      shape: null,
    },
    {
      seq: 2,
      at: 1_700_000_000_100,
      call: 2,
      tool: 'diff_config_version',
      ok: false,
      failure: 'invalid_args',
      hint: null,
      argSummary: '',
      resultSummary: '参数不符合工具入参要求',
      durationMs: 8,
      source: '',
      shape: null,
    },
    {
      seq: 3,
      at: 1_700_000_000_200,
      call: 3,
      tool: 'analyze_config_impact',
      ok: true,
      failure: null,
      hint: null,
      argSummary: '',
      resultSummary: '',
      durationMs: 20,
      source: '',
      shape: null,
    },
  ];
  renderWithProviders(
    <ToolCallList rows={rows} loading={false} failed={false} onRetry={vi.fn()} />,
  );
  const items = screen.getAllByRole('listitem');
  expect(items).toHaveLength(3);
  expect(items[0]).toHaveTextContent('成功');
  expect(items[0]).toHaveTextContent('get_config_changes');
  expect(items[1]).toHaveTextContent('失败');
  expect(items[1]).toHaveTextContent('diff_config_version');
  expect(items[1]).toHaveTextContent('参数不符合工具入参要求');
  expect(items[2]).toHaveTextContent('成功');
  expect(items[2]).toHaveTextContent('analyze_config_impact');
  expect(screen.getByTestId('tool-call-list').textContent).not.toContain('{"');
});

it('不含原生 HTML 注入 / fetch / 浏览器持久存储 / Markdown 渲染', () => {
  for (const name of ['proposal-rollback-model.ts', 'proposal-rollback-content.tsx']) {
    const source = readFileSync(join(import.meta.dirname, name), 'utf8');
    expect(source).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB/);
    expect(source).not.toMatch(/safe-markdown/);
  }
});
