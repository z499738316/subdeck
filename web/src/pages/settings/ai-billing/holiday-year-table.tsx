import { SectionPanel } from '@/components/common/section-panel';
import { StatusLamp } from '@/components/common/status-lamp';
import { formatDateTime } from '@/lib/format';
import {
  holidayStatusMeta,
  holidayYearRange,
  type HolidayCalendar,
  type HolidayYearRow,
} from './holiday-model';

function HolidayFacts({ calendar }: { calendar: HolidayCalendar }) {
  const overrides = calendar.overrides;
  const source = overrides
    ? `${calendar.builtin.source || '国务院办公厅'} · 自定义 · ${overrides.source || '未标注来源'}`
    : calendar.builtin.source || '国务院办公厅';
  return (
    <>
      <div className="grid grid-cols-2 gap-2 text-meta sm:grid-cols-4">
        <div>
          <span className="text-muted">内置年份</span>
          <p className="text-text">
            {calendar.builtin.yearsText || holidayYearRange(calendar.builtin.years)}
          </p>
        </div>
        <div>
          <span className="text-muted">内置版本</span>
          <p className="truncate font-mono text-text">{calendar.builtin.version || '—'}</p>
        </div>
        <div>
          <span className="text-muted">覆盖年份</span>
          <p className="text-text">
            {overrides ? overrides.yearsText || holidayYearRange(overrides.years) : '未覆盖'}
          </p>
        </div>
        <div>
          <span className="text-muted">数据来源</span>
          <p className="truncate text-text" title={source}>
            {source}
          </p>
        </div>
      </div>
      {calendar.warnings.length ? (
        <p className="mt-2 text-meta text-warning">{calendar.warnings.join('；')}</p>
      ) : null}
      <p className="mt-2 text-meta text-muted">
        表达式与统计按 Asia/Shanghai（UTC+8）判定；未知年份按非节假日、周一至周五处理。
      </p>
    </>
  );
}

function YearRow({ row }: { row: HolidayYearRow }) {
  const meta = holidayStatusMeta(row.status);
  return (
    <tr data-testid={`holiday-year-${row.year}`}>
      <td className="px-2 py-2 font-semibold text-text">{row.year}</td>
      <td className="px-2 py-2 text-text">
        {row.sourceLabel}
        {row.remoteCovered ? (
          <span className="block text-meta text-muted">远程缓存已保留（被覆盖）</span>
        ) : null}
      </td>
      <td className="px-2 py-2 text-right tabular-nums text-text">{row.holidays}</td>
      <td className="px-2 py-2 text-right tabular-nums text-text">{row.workdays}</td>
      <td className="px-2 py-2 text-meta text-muted">
        {row.fetchedAt ? formatDateTime(row.fetchedAt) : '—'}
        {row.lastError ? (
          <span className="block text-danger">{row.lastError.code || 'error'}</span>
        ) : null}
      </td>
      <td className="px-2 py-2">
        <StatusLamp status={meta.tone} label={meta.label} />
      </td>
    </tr>
  );
}

export function HolidayYearTable({ calendar }: { calendar: HolidayCalendar }) {
  const rows = calendar.remote.rows;
  return (
    <SectionPanel title="年度数据" meta={`${rows.length} 年`} data-testid="panel-holiday-years">
      <HolidayFacts calendar={calendar} />
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[620px] border-collapse text-meta">
          <thead>
            <tr className="border-b border-border-soft text-left text-muted">
              <th className="px-2 py-1.5 font-medium">年份</th>
              <th className="px-2 py-1.5 font-medium">生效来源</th>
              <th className="px-2 py-1.5 text-right font-medium">放假</th>
              <th className="px-2 py-1.5 text-right font-medium">补班</th>
              <th className="px-2 py-1.5 font-medium">最近更新</th>
              <th className="px-2 py-1.5 font-medium">状态</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-soft">
            {rows.length ? (
              rows.map((row) => <YearRow key={row.year} row={row} />)
            ) : (
              <tr>
                <td colSpan={6} className="px-2 py-4 text-center text-muted">
                  尚无远程数据，当前使用内置表。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </SectionPanel>
  );
}
