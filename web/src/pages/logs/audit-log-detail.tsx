import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatBytes, formatDateTime } from '@/lib/format';
import {
  auditActionLabel,
  FIELD_LABELS,
  fieldLabel,
  outputDetailFieldLabel,
  secretMaskText,
  targetTypeLabel,
} from './logs-labels';
import type { AuditChange, AuditContent, AuditLog } from './log-model';

function auditValueText(entry: AuditChange, value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (value === '') return '（空）';
  if (entry.type === 'bool') {
    const key = entry.field || '';
    if (key === 'enabled' || key.endsWith('.enabled')) return value ? '启用' : '停用';
    return value ? '是' : '否';
  }
  if (entry.type === 'length') return `${Number(value) || 0} 字`;
  if (Array.isArray(value)) return `${value.length} 项`;
  if (typeof value === 'object') return '（结构化内容）';
  return String(value);
}

function AuditChips({ values, kind }: { values: unknown[]; kind: 'add' | 'remove' | 'plain' }) {
  if (!values.length) return <span className="text-meta text-dim">（空）</span>;
  const visible = values.slice(0, 6);
  const rest = values.slice(6);
  const renderChip = (value: unknown, index: number) => (
    <span
      key={`${String(value)}-${index}`}
      className="inline-flex items-center rounded-xs border border-border-strong bg-surface-sunken px-1.5 py-0.5 font-mono text-meta text-text-soft"
    >
      {kind === 'add' ? '+' : kind === 'remove' ? '−' : ''}
      {String(value)}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-1">
      {visible.map(renderChip)}
      {rest.length ? (
        <details className="text-meta text-muted">
          <summary>展开其余 {rest.length} 项</summary>
          <div className="mt-1 flex flex-wrap gap-1">{rest.map(renderChip)}</div>
        </details>
      ) : null}
    </div>
  );
}

function ChangeValues({ entry }: { entry: AuditChange }) {
  if (entry.type === 'members') {
    return (
      <div className="flex flex-col gap-1 text-meta">
        <span>
          成员数 {Number(entry.from) || 0} → {Number(entry.to) || 0}
        </span>
        {entry.added?.length ? (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-muted">新增</span>
            <AuditChips values={entry.added} kind="add" />
          </div>
        ) : null}
        {entry.removed?.length ? (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-muted">移除</span>
            <AuditChips values={entry.removed} kind="remove" />
          </div>
        ) : null}
      </div>
    );
  }
  if (Array.isArray(entry.to) || Array.isArray(entry.from)) {
    return (
      <div className="flex flex-col gap-1">
        {Array.isArray(entry.from) ? <AuditChips values={entry.from} kind="plain" /> : null}
        {Array.isArray(entry.to) ? <AuditChips values={entry.to} kind="plain" /> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-meta">
      <span className="text-text-soft">{auditValueText(entry, entry.from)}</span>
      <span aria-hidden className="text-dim">
        →
      </span>
      <span className="text-text">{auditValueText(entry, entry.to)}</span>
    </div>
  );
}

function AuditChangeItem({ entry }: { entry: AuditChange }) {
  const secret = Boolean(entry.secret) || entry.type === 'secret';
  return (
    <li className="flex flex-col gap-1 border-b border-border-soft py-2 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-label font-medium text-text">{fieldLabel(entry)}</span>
        <code className="font-mono text-meta text-dim">{entry.field}</code>
        {entry.truncated ? <Badge tone="warn">已截断</Badge> : null}
      </div>
      {secret ? (
        <span
          className="inline-flex w-fit rounded-xs border border-border-strong bg-surface-sunken px-1.5 py-0.5 text-meta text-text-soft"
          data-secret-mask="true"
        >
          {secretMaskText(entry.change, entry.field)}
        </span>
      ) : (
        <ChangeValues entry={entry} />
      )}
    </li>
  );
}

function AuditContentBlock({ content }: { content: AuditContent }) {
  const rows: [string, string][] = [];
  if (content.bytes) rows.push(['大小', formatBytes(content.bytes)]);
  if (content.bytesDelta) {
    const sign = content.bytesDelta > 0 ? '+' : '−';
    rows.push(['变化量', `${sign}${formatBytes(Math.abs(content.bytesDelta))}`]);
  }
  if (content.versionNo) {
    rows.push([
      '版本',
      content.previousVersionNo
        ? `v${content.previousVersionNo} → v${content.versionNo}`
        : `v${content.versionNo}`,
    ]);
  }
  if (content.hash) rows.push(['哈希', `${content.hash.slice(0, 12)}…`]);
  if (content.sourceHost) rows.push(['来源主机', content.sourceHost]);
  if (content.changedFields.length) {
    rows.push([
      '变更字段',
      content.changedFields.map((field) => FIELD_LABELS[field] || field).join('、'),
    ]);
  }
  if (content.added) rows.push(['新增', `${content.added} 项`]);
  if (content.removed) rows.push(['移除', `${content.removed} 项`]);
  if (content.modified) rows.push(['修改', `${content.modified} 项`]);
  if (!rows.length) return null;
  return (
    <section className="mt-3">
      <h3 className="mb-1 text-title-sm font-semibold text-text">内容摘要</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-meta">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="break-words font-mono text-text-soft">{value}</dd>
          </div>
        ))}
      </dl>
      {content.truncated ? <p className="mt-1 text-meta text-warn">内容摘要已截断。</p> : null}
    </section>
  );
}

const DENIED_REASON_LABELS: Record<string, string> = {
  readonly: '只读令牌不能写入',
  cookie_only: '仅浏览器登录可用',
};

function auditSourceLabel(log: AuditLog): string {
  return log.tokenName || (log.tokenId ? `#${log.tokenId}` : '—');
}

function AuditBasic({ log }: { log: AuditLog }) {
  const rows: [string, React.ReactNode][] = [
    ['时间', formatDateTime(log.createdAt)],
    [
      '操作',
      <span key="action">
        {auditActionLabel(log.action)} <code className="text-meta text-dim">{log.action}</code>
      </span>,
    ],
    [
      '对象',
      <span key="target">
        {log.targetName || '—'}
        <span className="text-dim"> · {targetTypeLabel(log.targetType)}</span>
      </span>,
    ],
    ['账号', log.username || '—'],
    ...(log.via === 'pat' && !log.action.startsWith('pat.')
      ? ([
          [
            '来源',
            <span key="source" className="inline-flex flex-wrap items-center gap-2">
              <Badge tone="info">经访问令牌</Badge>
              <span>{auditSourceLabel(log)}</span>
            </span>,
          ],
        ] as [string, React.ReactNode][])
      : []),
    ['来源 IP', log.ip || '—'],
    ['User-Agent', log.userAgent || '—'],
    ['日志 ID', `#${log.id}`],
  ];
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-meta">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 break-words font-mono text-text-soft">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function AuditChanges({ log }: { log: AuditLog }) {
  if (!log.changes.length) {
    return <p className="text-meta text-muted">本次操作没有字段级变化。</p>;
  }
  return (
    <section className="mt-3">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h3 className="text-title-sm font-semibold text-text">字段变更</h3>
        <span className="text-meta text-muted">{log.changes.length} 项</span>
        {log.snapshot ? <Badge tone="info">操作快照</Badge> : null}
      </div>
      {log.snapshot ? (
        <p className="mb-1 text-meta text-muted">以下为操作时的安全字段快照，不是逐字段差异。</p>
      ) : null}
      <ol className="border-t border-border-soft">
        {log.changes.map((entry, index) => (
          <AuditChangeItem key={`${entry.field}-${index}`} entry={entry} />
        ))}
      </ol>
    </section>
  );
}

function AuditDenied({ log }: { log: AuditLog }) {
  if (log.action !== 'pat.write_denied') return null;
  const rows: [string, React.ReactNode][] = [];
  if (log.reason) rows.push(['原因', DENIED_REASON_LABELS[log.reason] || log.reason]);
  if (log.method) rows.push(['方法', log.method]);
  if (log.path)
    rows.push([
      '路径',
      <code key="path" className="break-all font-mono">
        {log.path}
      </code>,
    ]);
  if (!rows.length) return null;
  return (
    <section className="mt-3" data-testid="audit-pat-denied">
      <h3 className="mb-1 text-title-sm font-semibold text-text">拒绝详情</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-meta">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="min-w-0 break-words font-mono text-text-soft">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function AuditLegacy({ log }: { log: AuditLog }) {
  return (
    <section className="mt-3">
      <h3 className="mb-1 text-title-sm font-semibold text-text">操作详情</h3>
      <p className="text-meta text-muted">{log.summary || '旧版日志未记录结构化明细。'}</p>
    </section>
  );
}

/** 产出审计 detail 字段（Phase 3 批 3；纯文本原值，键名中文标签、无标签显示原键名）。 */
function AuditOutputDetail({ log }: { log: AuditLog }) {
  const rows = Object.entries(log.detail ?? {}).filter(
    ([, value]) => value === null || typeof value !== 'object',
  );
  if (rows.length === 0) return null;
  return (
    <section className="mt-3" data-testid="audit-output-detail">
      <h3 className="mb-1 text-title-sm font-semibold text-text">操作详情</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-meta">
        {rows.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-muted">{outputDetailFieldLabel(key)}</dt>
            <dd className="min-w-0 break-words font-mono text-text-soft">
              {value === null || value === undefined || value === '' ? '—' : String(value)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function AuditLogDetail({
  log,
  onOpenChange,
}: {
  log: AuditLog | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={Boolean(log)} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        data-testid="sheet-audit-log"
        className="lg:left-auto lg:right-0 lg:top-0 lg:h-dvh lg:max-h-dvh lg:w-[640px] lg:max-w-[640px] lg:translate-x-0 lg:translate-y-0 lg:rounded-none lg:rounded-l-lg"
      >
        <DialogHeader>
          <DialogTitle>操作日志详情</DialogTitle>
          {log ? (
            <p className="text-meta text-muted">
              {auditActionLabel(log.action)} · {formatDateTime(log.createdAt)}
            </p>
          ) : null}
        </DialogHeader>
        <DialogBody>
          {log ? (
            <>
              <AuditBasic log={log} />
              <AuditDenied log={log} />
              {log.structured ? (
                <AuditChanges log={log} />
              ) : log.action.startsWith('ai.output.') ? (
                <AuditOutputDetail log={log} />
              ) : log.action.startsWith('pat.') ? null : (
                <AuditLegacy log={log} />
              )}
              {log.content ? <AuditContentBlock content={log.content} /> : null}
              {!log.changes.length && !log.content && log.structured ? (
                <p className="mt-2 text-meta text-muted">本次操作没有字段级变化。</p>
              ) : null}
              {log.truncated ? (
                <p className="mt-2 text-meta text-warn">
                  {log.omitted
                    ? `明细较长，已省略 ${log.omitted} 项。`
                    : '部分字段值过长，已截断显示。'}
                </p>
              ) : null}
              <p className="mt-3 text-meta text-muted">
                密钥、密码、完整 URL 和正文只记录状态，不显示原文。
              </p>
            </>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
