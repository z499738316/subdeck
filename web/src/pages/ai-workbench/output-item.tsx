/**
 * 产出条目（Phase 3 批 3，02-ui §4.1.1）：两个并列控件（主体按钮 + 开关不翻转）；
 * 类型徽标（看板 / 报表 / 复盘）；第二行按类型（计划 · 最近 / 取证草稿 / 按需读数）；
 * 完整模式停用标记「· 停用」。
 */
import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { formatRelative } from '@/lib/format';
import { outputTypeBadge } from './workbench-model';
import type { OutputListItem } from './use-outputs';

function relativeTime(ms: number): string {
  return formatRelative(new Date(ms).toISOString());
}

function ReportSecondLine({
  item,
  stopMark,
}: {
  item: OutputListItem;
  stopMark: string;
}): React.ReactElement {
  const schedule = item.schedule ?? '';
  const description = item.scheduleDescription ?? '';
  const readable = description !== '' ? description : schedule !== '' ? schedule : '—';
  const fallback = description === '' && schedule !== '';
  const last =
    item.lastGeneratedAt === null ? '尚未生成' : `最近 ${relativeTime(item.lastGeneratedAt)}`;
  return (
    <>
      <span className={fallback ? 'font-mono' : undefined}>{readable}</span>
      <span>
        {' '}
        · {last}
        {stopMark}
      </span>
    </>
  );
}

function secondLineParts(
  item: OutputListItem,
  full: boolean,
): { text: string; node: React.ReactNode } {
  const stopMark = full && !item.enabled ? ' · 停用' : '';
  if (item.type === 'report') {
    const schedule = item.schedule ?? '';
    const description = item.scheduleDescription ?? '';
    const readable = description !== '' ? description : schedule !== '' ? schedule : '—';
    const fallback = description === '' && schedule !== '';
    const last =
      item.lastGeneratedAt === null ? '尚未生成' : `最近 ${relativeTime(item.lastGeneratedAt)}`;
    const text = `${readable} · ${last}${stopMark}${fallback ? '（按服务器时间）' : ''}`;
    return { text, node: <ReportSecondLine item={item} stopMark={stopMark} /> };
  }
  if (item.type === 'postmortem') {
    const base =
      item.lastGeneratedAt === null
        ? '尚未生成取证草稿'
        : `取证草稿 · ${relativeTime(item.lastGeneratedAt)}`;
    const text = `${base}${stopMark}`;
    return { text, node: <>{text}</> };
  }
  const text = `按需读数${stopMark}`;
  return { text, node: <>{text}</> };
}

export interface OutputRowProps {
  item: OutputListItem;
  full: boolean;
  onOpenDetail(item: OutputListItem, entry: HTMLElement | null): void;
  onToggleRequest(item: OutputListItem, next: boolean): void;
}

export function OutputRow({
  item,
  full,
  onOpenDetail,
  onToggleRequest,
}: OutputRowProps): React.ReactElement {
  const { text, node } = secondLineParts(item, full);
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        data-testid="output-item"
        data-output-id={item.id}
        aria-label={`查看产出「${item.title}」`}
        className="min-h-[44px] flex-1 truncate rounded-sm px-2 py-1.5 text-left hover:bg-surface-hover lg:min-h-[40px]"
        onClick={(event) => onOpenDetail(item, event.currentTarget)}
      >
        <span className="flex items-center gap-1.5">
          <span className="truncate text-body text-text" title={item.title}>
            {item.title}
          </span>
          <Badge outlined className="shrink-0 text-[11px]">
            {outputTypeBadge(item.type)}
          </Badge>
        </span>
        <span className="mt-0.5 block truncate text-hint text-dim" title={text}>
          {node}
        </span>
      </button>
      <Switch
        checked={item.enabled}
        aria-label={`${item.enabled ? '停用' : '启用'}产出「${item.title}」`}
        data-testid="output-switch"
        onCheckedChange={(next) => onToggleRequest(item, next)}
      />
    </div>
  );
}
