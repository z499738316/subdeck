/**
 * 产出详情只读定义列表（Phase 3 批 3，02-ui §4.2.2）：三类字段顺序固定；
 * definition / delivery / channelNames 全部按不可信输入逐键校验类型后消费，
 * 未知键不渲染；只显示服务端派生 channelNames（不显示地址 / 凭据）。
 */
import * as React from 'react';
import {
  chartLabel,
  formatDateTimeShort,
  metricLabel,
  periodLabel,
  rangeLabel,
  reportKindLabel,
} from './workbench-model';
import type { OutputDetail } from './use-outputs';

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item !== '');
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

function metricsText(definition: Record<string, unknown>): string {
  const labels = readStringArray(definition.metrics).map(metricLabel);
  return labels.length === 0 ? '—' : labels.join('、');
}

function displayRow(definition: Record<string, unknown>): { chart: string; unit: string } {
  const raw = definition.display;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { chart: '—', unit: '无' };
  }
  const display = raw as Record<string, unknown>;
  const chart = typeof display.chart === 'string' ? chartLabel(display.chart) : '—';
  const unit = typeof display.unit === 'string' && display.unit !== '' ? display.unit : '无';
  return { chart, unit };
}

function scheduleContent(detail: OutputDetail): React.ReactNode {
  const schedule = typeof detail.schedule === 'string' ? detail.schedule : '';
  if (schedule === '') return '—';
  const description =
    typeof detail.scheduleDescription === 'string' ? detail.scheduleDescription : '';
  if (description === '') return <span className="font-mono">{schedule}</span>;
  return (
    <>
      <span>{description}</span>
      <span className="ml-2 font-mono text-meta text-muted">{schedule}</span>
    </>
  );
}

function deliveryText(detail: OutputDetail): string {
  const names = readStringArray(detail.channelNames);
  if (names.length === 0) return '只保存，不推送';
  const deepLink = readRecord(detail.delivery).deepLink === true;
  return `${names.join('、')}${deepLink ? ' · 附深链' : ' · 不附深链'}`;
}

/** 与后端契约 {id} / 引擎同口径：安全整数、≥ 1、≤ 12 位（不含前导零；m7/R-17）。 */
function isValidEventId(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= 999_999_999_999
  );
}

function EventRow({
  definition,
  detail,
}: {
  definition: Record<string, unknown>;
  detail: OutputDetail;
}): React.ReactElement {
  const sourceEventId = definition.sourceEventId;
  if (!isValidEventId(sourceEventId)) {
    return <Row label="关联事件">未关联事件</Row>;
  }
  const label = typeof detail.sourceEventLabel === 'string' ? detail.sourceEventLabel : null;
  const dangling = label === '关联事件不存在';
  const exists = label === '关联事件存在';
  return (
    <Row label="关联事件">
      {exists ? (
        <a
          href={`#/monitor/services?event=${sourceEventId}`}
          aria-label={`查看状态页事件 #${sourceEventId}`}
          data-testid="output-event-link"
          className="text-text underline decoration-border underline-offset-2 max-lg:inline-flex max-lg:min-h-[var(--tap-min)] max-lg:items-center max-lg:-my-2"
        >
          事件 #{sourceEventId}
        </a>
      ) : (
        <span>事件 #{sourceEventId}</span>
      )}
      {label === null ? null : dangling ? (
        <>
          <span className="text-warn"> · {label}</span>
          <span className="text-warn"> · 可能超出保留期或被清理</span>
        </>
      ) : (
        <span> · {label}</span>
      )}
    </Row>
  );
}

export function OutputDetailFields({ detail }: { detail: OutputDetail }): React.ReactElement {
  const definition = readRecord(detail.definition);
  return (
    <dl
      className="grid grid-cols-1 gap-y-2 lg:grid-cols-[auto_1fr] lg:gap-x-4"
      data-testid="output-detail-fields"
    >
      {detail.type === 'widget' ? (
        <>
          <Row label="指标">{metricsText(definition)}</Row>
          <Row label="时间窗口">
            {rangeLabel(typeof definition.range === 'string' ? definition.range : undefined)}
          </Row>
          <Row label="展示方式">{displayRow(definition).chart}</Row>
          <Row label="单位">{displayRow(definition).unit}</Row>
        </>
      ) : null}
      {detail.type === 'report' ? (
        <>
          <Row label="报表种类">
            {typeof definition.reportKind === 'string'
              ? reportKindLabel(definition.reportKind)
              : '—'}
          </Row>
          <Row label="周期">
            {typeof definition.period === 'string' ? periodLabel(definition.period) : '—'}
          </Row>
          <Row label="生成计划">{scheduleContent(detail)}</Row>
          <Row label="投递">{deliveryText(detail)}</Row>
        </>
      ) : null}
      {detail.type === 'postmortem' ? <EventRow definition={definition} detail={detail} /> : null}
      <Row label="创建时间">{formatDateTimeShort(detail.createdAt)}</Row>
    </dl>
  );
}
