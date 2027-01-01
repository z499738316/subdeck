import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { LazyCodeEditor } from '@/components/common/lazy-code-editor';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import {
  HOLIDAY_MAX_BYTES,
  holidayByteText,
  type HolidayCalendar,
  type HolidayErrorItem,
} from './holiday-model';
import { useHolidayJsonActions } from './use-holiday-json-actions';
import { useHolidayJsonDraft } from './use-holiday-json-draft';

type Draft = ReturnType<typeof useHolidayJsonDraft>;

function JsonErrors({ title, errors }: { title: string; errors: HolidayErrorItem[] }) {
  if (!errors.length) return null;
  return (
    <div role="alert" className="mt-2 rounded-sm border border-danger/40 bg-danger-soft px-3 py-2">
      <p className="text-meta font-semibold text-danger">{title}</p>
      <ul className="mt-1 flex list-disc flex-col gap-1 pl-4 text-meta text-danger">
        {errors.slice(0, 12).map((item, index) => (
          <li key={`${item.message}-${index}`}>{item.message}</li>
        ))}
      </ul>
      {errors.length > 12 ? (
        <p className="mt-1 text-meta text-danger">另有 {errors.length - 12} 条错误…</p>
      ) : null}
    </div>
  );
}

function HolidayJsonControls({
  draft,
  save,
  hasOverrides,
}: {
  draft: Draft;
  save: () => Promise<void>;
  hasOverrides: boolean;
}) {
  const { note, errors, bytes, dirty } = draft;
  return (
    <>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-meta">
        <span className={bytes > HOLIDAY_MAX_BYTES ? 'text-danger' : 'text-muted'}>
          已用 {holidayByteText(bytes)} / 64 KB
        </span>
        {dirty ? <span className="text-warning">有未保存的修改</span> : null}
      </div>
      <JsonErrors title={note?.tone === 'error' ? note.text : 'JSON 校验失败'} errors={errors} />
      {note && !errors.length ? (
        <p
          role={note.tone === 'error' ? 'alert' : 'status'}
          className={
            note.tone === 'error' ? 'mt-2 text-meta text-danger' : 'mt-2 text-meta text-success'
          }
        >
          {note.text}
        </p>
      ) : null}
      <p className="mt-2 text-meta text-muted">
        年份 2000–2100，每年最多 400 个日期；保存后按年份替换内置表，只影响表达式计费判定。
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-danger"
          disabled={draft.busy || !hasOverrides}
          title={hasOverrides ? '删除自定义覆盖表并恢复内置数据' : '当前已是内置数据'}
          onClick={() => draft.setConfirmReset(true)}
          data-testid="action-reset-holidays"
        >
          恢复内置
        </Button>
        <Button
          type="button"
          variant="primary"
          size="lg"
          loading={draft.saving}
          disabled={draft.busy}
          onClick={() => void save()}
          data-testid="action-save-holidays"
        >
          校验并保存
        </Button>
      </div>
    </>
  );
}

export function HolidayJsonPanel({
  calendar,
  onChanged,
}: {
  calendar: HolidayCalendar;
  onChanged: (next: HolidayCalendar) => void;
}) {
  const draft = useHolidayJsonDraft(calendar);
  const { save, reset } = useHolidayJsonActions(draft, onChanged);

  return (
    <SectionPanel title="覆盖数据（JSON）" meta="留空使用内置表" data-testid="panel-holiday-json">
      <div data-testid="field-holiday-json">
        <LazyCodeEditor
          language="json"
          value={draft.text}
          onChange={draft.update}
          readOnly={draft.busy}
          height={280}
          ariaLabel="节假日覆盖 JSON"
        />
      </div>
      <HolidayJsonControls draft={draft} save={save} hasOverrides={Boolean(calendar.overrides)} />
      <ConfirmDialog
        open={draft.confirmReset}
        onOpenChange={draft.setConfirmReset}
        title="恢复内置节假日？"
        description="将删除自定义覆盖表并恢复内置数据，保存后立即生效；远程缓存不受影响。"
        confirmLabel="恢复内置"
        tone="danger"
        loading={draft.resetting}
        onConfirm={async () => {
          await reset();
          draft.setConfirmReset(false);
        }}
      />
    </SectionPanel>
  );
}
