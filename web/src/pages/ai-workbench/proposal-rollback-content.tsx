/**
 * 回滚提案内容区（Phase 4 批 1，02-ui §4.4 / §4.5）：差异段 + 影响段。
 * 全部经 React 文本节点渲染：不解析 Markdown/HTML、不生成链接、不把占位符当链接；
 * 长行用 ProposalFoldText 折叠；差异行默认 8 行、引用方默认 5 个，分批追加 20。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { TruncationNote } from '@/components/common/truncation-note';
import { typeLabelOf } from '@/components/common/type-badge';
import { formatBytes, formatDateTime } from '@/lib/format';
import { ProposalFoldText } from './proposal-fold-text';
import type {
  RollbackField,
  RollbackImpactAggregate,
  RollbackLine,
  RollbackView,
} from './proposal-rollback-model';

const LINE_PAGE = 8;
const IMPACT_PAGE = 5;
const PAGE_STEP = 20;

function directionText(view: RollbackView): string {
  const base = `当前 v${view.fromVersionNo} → 回滚到 v${view.toVersionNo} · 执行后记录为新的恢复版本`;
  if (view.targetSavedAt > 0) {
    const iso = new Date(view.targetSavedAt).toISOString();
    return `${base} · 目标版本保存于 ${formatDateTime(iso)}`;
  }
  return base;
}

function countsText(view: RollbackView): string {
  const parts: string[] = [];
  const { counts } = view;
  if (view.objectType === 'resource' && (counts.added > 0 || counts.removed > 0)) {
    if (counts.added > 0) parts.push(`+${counts.added} 行`);
    if (counts.removed > 0) parts.push(`−${counts.removed} 行`);
  }
  if (counts.changedFields > 0) parts.push(`${counts.changedFields} 个字段`);
  if (counts.fromBytes > 0 || counts.toBytes > 0) {
    parts.push(`${formatBytes(counts.fromBytes)} → ${formatBytes(counts.toBytes)}`);
  }
  return parts.join(' · ');
}

function LineRow({ line }: { line: RollbackLine }): React.ReactElement {
  const isAdd = line.type === 'add';
  return (
    <div
      className={`flex min-w-0 items-start gap-1 rounded-sm px-1 py-0.5 ${isAdd ? 'bg-success-soft' : 'bg-danger-soft'}`}
      data-testid="proposal-rollback-line"
    >
      <span aria-hidden className={`mt-0.5 shrink-0 ${isAdd ? 'text-success' : 'text-danger'}`}>
        {isAdd ? '+' : '−'}
      </span>
      <span className="sr-only">{isAdd ? '新增' : '移除'}</span>
      <div className="min-w-0 flex-1">
        <ProposalFoldText text={line.text} />
      </div>
    </div>
  );
}

function RollbackLines({ lines }: { lines: RollbackLine[] }): React.ReactElement | null {
  const [visible, setVisible] = React.useState(LINE_PAGE);
  const listId = React.useId();
  if (lines.length === 0) return null;
  const shown = lines.slice(0, visible);
  const remaining = lines.length - shown.length;
  return (
    <div className="space-y-0.5">
      <div id={listId} className="space-y-0.5">
        {shown.map((line, index) => (
          <LineRow key={index} line={line} />
        ))}
      </div>
      {remaining > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={false}
          aria-controls={listId}
          data-testid="proposal-rollback-more"
          onClick={() => setVisible((value) => value + PAGE_STEP)}
        >
          显示其余 {remaining} 行
        </Button>
      ) : null}
    </div>
  );
}

function RollbackFields({ fields }: { fields: RollbackField[] }): React.ReactElement | null {
  if (fields.length === 0) return null;
  return (
    <div className="space-y-0.5">
      {fields.map((field) => (
        <div key={field.field} className="break-words" data-testid="proposal-rollback-field">
          {field.label}：{formatBytes(field.fromBytes)} → {formatBytes(field.toBytes)}
        </div>
      ))}
    </div>
  );
}

function impactUnscanned(view: RollbackView): boolean {
  return view.impactCounts.truncated && view.impactCounts.aggregates === 0;
}

function impactCountParts(view: RollbackView): string {
  if (impactUnscanned(view)) return '影响面未统计（聚合数量超过扫描上限）';
  const c = view.impactCounts;
  const parts = [
    `引用聚合 ${c.aggregates} 个`,
    c.hiddenLinks > 0
      ? `公开链接 ${c.publicLinks} 条（隐藏 ${c.hiddenLinks} 条）`
      : `公开链接 ${c.publicLinks} 条`,
    `缓存 ${c.cacheEntries} 条`,
    `绑定 Token ${c.boundTokens} 个`,
    `AI 映射 ${c.aiMappings} 项`,
  ];
  if (view.objectType === 'aggregate') parts.push(`订阅 ${c.subscriptions} 个`);
  return parts.join(' · ');
}

function impactItemText(item: RollbackImpactAggregate): string {
  const parts = [`#${item.id} ${item.name} · ${typeLabelOf(item.kind)}`];
  if (item.hidden) parts.push('隐藏');
  const head = parts.join(' · ');
  return item.note ? `${head}（${item.note}）` : head;
}

function RollbackImpactList({ items }: { items: RollbackImpactAggregate[] }): React.ReactElement {
  const [visible, setVisible] = React.useState(IMPACT_PAGE);
  const listId = React.useId();
  const shown = items.slice(0, visible);
  const remaining = items.length - shown.length;
  return (
    <div>
      {shown.length > 0 ? (
        <ul id={listId} className="space-y-0.5">
          {shown.map((item) => (
            <li key={item.id} className="break-words" data-testid="proposal-rollback-impact-item">
              {impactItemText(item)}
            </li>
          ))}
        </ul>
      ) : null}
      {remaining > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={false}
          aria-controls={listId}
          data-testid="proposal-rollback-impact-more"
          onClick={() => setVisible((value) => value + PAGE_STEP)}
        >
          显示其余 {remaining} 个
        </Button>
      ) : null}
    </div>
  );
}

function countBlock(view: RollbackView): React.ReactElement {
  const text = countsText(view);
  const legend =
    view.objectType === 'resource' ? '执行后新增的行带 +，移除的行带 −' : '左为当前，右为回滚后';
  return (
    <>
      <p className="text-code-gutter" data-testid="proposal-rollback-counts">
        {text || legend}
      </p>
      <p className="text-code-gutter">{legend}</p>
      {view.counts.redacted ? <TruncationNote>敏感字段不显示原值</TruncationNote> : null}
    </>
  );
}

function diffHint(view: RollbackView): string {
  return view.objectType === 'resource'
    ? '完整差异请到资源页面的版本对比查看'
    : '完整差异请到聚合页面的版本对比查看';
}

function diffNotes(view: RollbackView): React.ReactElement {
  return (
    <>
      {view.counts.truncated ? <TruncationNote>差异过大，仅显示部分行</TruncationNote> : null}
      <p className="text-code-gutter">{diffHint(view)}</p>
    </>
  );
}

export function ProposalRollbackContent({ view }: { view: RollbackView }): React.ReactElement {
  const empty = view.lines.length === 0 && view.fields.length === 0;
  return (
    <div className="space-y-2 break-words">
      <div className="space-y-0.5">
        <p className="text-code-text">{directionText(view)}</p>
        {countBlock(view)}
        {empty ? (
          <p className="text-meta text-muted">
            {view.currentRecorded === false ? '当前内容无版本记录，无法显示差异' : '没有内容差异'}
          </p>
        ) : null}
        <RollbackLines lines={view.lines} />
        <RollbackFields fields={view.fields} />
        {diffNotes(view)}
      </div>
      <div className="space-y-1">
        <h4 className="text-meta font-medium text-muted">影响</h4>
        <p className="break-words text-code-gutter">{impactCountParts(view)}</p>
        <RollbackImpactList items={view.impactAggregates} />
        {view.impactCounts.truncated ? (
          <TruncationNote>
            {impactUnscanned(view)
              ? '未执行全量引用扫描'
              : `引用聚合较多，仅列出前 ${view.impactAggregates.length} 个`}
          </TruncationNote>
        ) : null}
        {view.notes.map((note, index) => (
          <p key={index} className="break-words text-code-gutter">
            {note}
          </p>
        ))}
        <p className="text-code-gutter">影响为提案生成时的快照</p>
        {view.currentRecorded === false ? (
          <TruncationNote testId="proposal-rollback-warn">
            回滚前内容未留版本记录，执行后无法回到当前内容
          </TruncationNote>
        ) : null}
        {view.objectType === 'aggregate' ? (
          <p className="text-code-gutter">访问密钥、AI 预算与规则引用保持当前值</p>
        ) : null}
      </div>
    </div>
  );
}
