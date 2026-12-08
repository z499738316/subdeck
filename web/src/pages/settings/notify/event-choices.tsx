import { useId } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import {
  NOTIFICATION_EVENT_GROUPS,
  NOTIFICATION_EVENT_LABELS,
  NOTIFICATION_EVENTS,
  type NotificationEvent,
} from './notify-model';

/*
 * 通知渠道「触发事件」分组选择（4.10.0）：20 项按 4 组展示，
 * 原有 10 项顺序与文案不变，主机/证书/聚合/备份/节点骤降事件追加在后。
 * 使用 fieldset/legend 建立组关系；事件卡可整块点击，选中态不只靠颜色。
 */
const HINT_TEXT =
  '新增的订阅节点骤降、资源内容变更、主机、证书、聚合与备份事件需手动勾选；主机资源告警按主机配置。';

function EventCard({
  event,
  checked,
  onToggle,
}: {
  event: NotificationEvent;
  checked: boolean;
  onToggle: (checked: boolean) => void;
}) {
  return (
    <label
      className={cn(
        'flex min-h-10 cursor-pointer items-center gap-2 rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2.5 text-meta text-text',
        checked && 'border-accent bg-accent-soft',
      )}
    >
      <Checkbox checked={checked} onCheckedChange={(next) => onToggle(next === true)} />
      {NOTIFICATION_EVENT_LABELS[event]}
    </label>
  );
}

function EventGroup({
  title,
  events,
  selected,
  onToggle,
}: {
  title: string;
  events: ReadonlyArray<NotificationEvent>;
  selected: string[];
  onToggle: (event: NotificationEvent, checked: boolean) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-hint font-medium text-dim">{title}</legend>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        {events.map((event) => (
          <EventCard
            key={event}
            event={event}
            checked={selected.includes(event)}
            onToggle={(checked) => onToggle(event, checked)}
          />
        ))}
      </div>
    </fieldset>
  );
}

export function EventChoices({
  value,
  error,
  onChange,
}: {
  value: string[];
  error: string | null;
  onChange: (next: string[]) => void;
}) {
  const hintId = useId();
  const errorId = useId();
  const toggle = (event: NotificationEvent, checked: boolean) => {
    onChange(checked ? [...value, event] : value.filter((item) => item !== event));
  };
  return (
    <fieldset
      data-testid="field-channel-events"
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? `${hintId} ${errorId}` : hintId}
      className="flex flex-col gap-3"
    >
      <legend className="text-label font-medium text-text-soft">触发事件</legend>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-meta text-dim">至少选择一个事件。</p>
        <span data-testid="notify-events-count" className="font-mono text-meta text-dim num">
          选中 {value.length} / {NOTIFICATION_EVENTS.length}
        </span>
      </div>
      {NOTIFICATION_EVENT_GROUPS.map((group) => (
        <EventGroup
          key={group.title}
          title={group.title}
          events={group.events}
          selected={value}
          onToggle={toggle}
        />
      ))}
      <p id={hintId} className="text-meta text-dim" data-testid="notify-events-hint">
        {HINT_TEXT}
      </p>
      {error ? (
        <p id={errorId} role="alert" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
