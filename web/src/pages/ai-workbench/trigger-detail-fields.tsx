/**
 * 触发器详情的只读定义列表（批次 3，02-ui §6.2）：八项固定顺序；提示词纯文本
 * （码点截断 200 可展开，T-F-01 不经 Markdown）；渠道名 / 过滤 / 去重可读格式。
 */
import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatRelative } from '@/lib/format';
import type { TriggerDetail } from './use-triggers';

const PROMPT_PREVIEW_CHARS = 200;

function filterText(filter: unknown): string {
  const spec = filter as { field?: string; op?: string; value?: string } | null;
  if (!spec || typeof spec.field !== 'string' || typeof spec.op !== 'string') return '不过滤';
  const opText =
    spec.op === 'eq'
      ? '等于'
      : spec.op === 'ne'
        ? '不等于'
        : spec.op === 'gt'
          ? '大于'
          : spec.op === 'lt'
            ? '小于'
            : '存在';
  return `${spec.field} · ${opText} · ${String(spec.value ?? '')}`;
}

function deliveryText(detail: TriggerDetail): string {
  const names = detail.channelNames ?? [];
  if (names.length === 0) return '不投递';
  const suffix = detail.delivery?.deepLink === true ? ' · 附深链' : ' · 不附深链';
  return `${names.join('、')}${suffix}`;
}

function dedupeText(detail: TriggerDetail): string {
  const dedupe = detail.dedupe ?? {};
  const cooldown = typeof dedupe.cooldownSeconds === 'number' ? dedupe.cooldownSeconds : 300;
  const suppress = dedupe.suppressDuplicate !== false;
  return `冷却 ${cooldown} 秒 · 重复抑制${suppress ? '开' : '关'}`;
}

function formatDateTimeShort(ms: number): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const date = new Date(ms);
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 提示词纯文本块（T-F-01：只经文本节点 + whitespace-pre-wrap；码点截断）。 */
function PromptBlock({ template }: { template: string }): React.ReactElement {
  const [expanded, setExpanded] = React.useState(false);
  const chars = Array.from(template);
  const truncated = chars.length > PROMPT_PREVIEW_CHARS;
  const head = chars.slice(0, PROMPT_PREVIEW_CHARS).join('');
  const excerptId = React.useId();
  return (
    <div>
      <p
        id={excerptId}
        className="whitespace-pre-wrap break-words text-body text-text"
        data-testid="trigger-prompt-text"
      >
        {expanded || !truncated ? template : `${head}…`}
      </p>
      {truncated ? (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1"
          aria-expanded={expanded}
          aria-controls={excerptId}
          data-testid="trigger-prompt-expand"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? '收起全文' : '展开全文'}
        </Button>
      ) : null}
    </div>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <>
      <dt className="text-meta text-muted lg:w-24 lg:shrink-0">{label}</dt>
      <dd className="min-w-0 break-words text-body text-text">{children}</dd>
    </>
  );
}

export function TriggerDetailFields({ detail }: { detail: TriggerDetail }): React.ReactElement {
  return (
    <dl className="grid grid-cols-1 gap-y-2 lg:grid-cols-[auto_1fr] lg:gap-x-4">
      <Row label="触发">
        {detail.type === 'cron' ? (
          <>
            <span>{detail.scheduleDescription ?? detail.schedule}</span>
            <span className="ml-2 text-meta text-muted">{detail.schedule}</span>
          </>
        ) : (
          <>
            <span>{detail.scheduleDescription ?? detail.eventKey}</span>
            <span className="ml-2 text-meta text-muted">{detail.eventKey}</span>
          </>
        )}
      </Row>
      <Row label="角色">
        {detail.agentName === '' ? (
          <span className="text-warn">角色不可用</span>
        ) : (
          (detail.agentName ?? '自动')
        )}
      </Row>
      <Row label="内容">
        {detail.presetKey ? (
          <span className="mb-1 flex items-center gap-1.5">
            <Badge outlined tone="accent" className="text-[11px]">
              内置总结模板
            </Badge>
            <span className="text-hint text-dim">不可修改</span>
          </span>
        ) : null}
        <PromptBlock template={detail.promptTemplate} />
      </Row>
      <Row label="过滤条件">{filterText(detail.filter)}</Row>
      <Row label="投递">{deliveryText(detail)}</Row>
      <Row label="去重">{dedupeText(detail)}</Row>
      <Row label="最近触发">
        {detail.lastFiredAt === null
          ? '尚未触发'
          : formatRelative(new Date(detail.lastFiredAt).toISOString())}
      </Row>
      <Row label="创建时间">{formatDateTimeShort(detail.createdAt)}</Row>
    </dl>
  );
}
