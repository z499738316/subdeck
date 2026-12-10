import {
  BUILTIN_HOLIDAY_SOURCE,
  BUILTIN_HOLIDAY_VERSION,
  BUILTIN_HOLIDAY_YEARS,
} from '../../shared/ai/holidays/index.js';
import { MAX_YEAR, MIN_YEAR } from '../../shared/ai/holidays/dates.js';
import {
  HOLIDAY_BACKUP_HOST,
  HOLIDAY_BACKUP_SOURCE,
  HOLIDAY_PRIMARY_HOSTS,
  HOLIDAY_PRIMARY_SOURCE,
} from './constants.js';
import type { HolidayCalendar, HolidayOverridesReadResult } from './calendar.js';
import type { HolidayFetchState } from './fetch/state.js';
import type { HolidayRemoteConfig } from './remote-config.js';
import type { HolidayCacheRawRow } from './window/snapshot.js';

export interface HolidayDescriberDeps {
  readHolidayOverrides: () => HolidayOverridesReadResult;
  buildHolidayCalendar: (now?: number) => HolidayCalendar;
  readHolidayRemoteConfig: () => HolidayRemoteConfig;
  listHolidayFetchStates: () => HolidayFetchState[];
  holidayWindowYears: (now: number) => number[];
}

function yearRangeText(years: number[]): string {
  if (!years.length) return '';
  return years.length === 1 ? String(years[0]) : `${years[0]}–${years[years.length - 1]}`;
}

function toTime(value: unknown): number {
  const at = Date.parse(String(value || ''));
  return Number.isFinite(at) ? at : 0;
}

function latestStateForYear(states: HolidayFetchState[], year: number): HolidayFetchState | null {
  const rows = states.filter((row) => Number(row.year) === Number(year));
  if (!rows.length) return null;
  return rows.sort((a, b) => toTime(b.lastAttemptAt) - toTime(a.lastAttemptAt))[0];
}

function latestErrorForYear(states: HolidayFetchState[], year: number) {
  const rows = states
    .filter(
      (row) =>
        Number(row.year) === Number(year) &&
        row.lastErrorAt &&
        row.lastErrorCode &&
        row.lastErrorCode !== 'not_published',
    )
    .sort((a, b) => toTime(b.lastErrorAt) - toTime(a.lastErrorAt));
  const row = rows[0];
  if (!row) return null;
  return {
    code: row.lastErrorCode,
    host: row.lastErrorHost || '',
    httpStatus: Number(row.lastHttpStatus) || 0,
    at: row.lastErrorAt || '',
    source: row.source,
  };
}

function sourceLabel(source: string, remoteSource?: string): string {
  if (source === 'manual') return '手动覆盖';
  if (source === 'remote') {
    return remoteSource === HOLIDAY_BACKUP_SOURCE ? '远程 timor' : '远程 holiday-cn';
  }
  if (source === 'builtin') return '内置';
  return '工作日回退';
}

function yearFetchStatus(
  calendar: HolidayCalendar,
  year: number,
  state: HolidayFetchState | null,
  config: HolidayRemoteConfig,
): string {
  if (calendar.sources.get(year) === 'manual') return 'manual';
  if (!config.enabled) return calendar.years.has(year) ? 'builtin' : 'weekday';
  if (calendar.conflictYears.has(year)) return 'conflict';
  if (calendar.sources.get(year) === 'remote') {
    const row = calendar.remoteYears.get(year);
    return row?.status === 'stale' ? 'stale' : 'fresh';
  }
  if (state?.lastErrorCode === 'not_published') return 'not_published';
  if (
    state?.lastErrorCode &&
    state.lastErrorCode !== 'not_published' &&
    toTime(state.lastErrorAt) > 0
  ) {
    return 'error';
  }
  return calendar.years.has(year) ? 'builtin' : 'weekday';
}

function collectDescribeYears(
  deps: HolidayDescriberDeps,
  calendar: HolidayCalendar,
  states: HolidayFetchState[],
  now: number,
): { windowYears: number[]; years: number[] } {
  const windowYears = deps.holidayWindowYears(now);
  const builtinYears = BUILTIN_HOLIDAY_YEARS;
  const overrideYears = calendar.overrides ? Object.keys(calendar.overrides.years).map(Number) : [];
  const years = [
    ...new Set([
      ...builtinYears,
      ...overrideYears,
      ...calendar.remoteSnapshot.rawRows.keys(),
      ...states.map((row) => Number(row.year)),
      ...windowYears,
    ]),
  ]
    .filter((year) => Number.isInteger(year) && year >= MIN_YEAR && year <= MAX_YEAR)
    .sort((a, b) => a - b);
  return { windowYears, years };
}

function describeYearSource(calendar: HolidayCalendar, year: number): string {
  return calendar.sources.get(year) || (calendar.years.has(year) ? 'builtin' : 'none');
}

function describeYearRemoteRow(calendar: HolidayCalendar, year: number): HolidayCacheRawRow | null {
  return calendar.remoteSnapshot.rawRows.get(year) || calendar.remoteYears.get(year) || null;
}

function describeYearRemoteStatus(
  row: HolidayCacheRawRow | null,
  config: HolidayRemoteConfig,
  now: number,
): string {
  if (!row) return '';
  if (row.status === 'conflict') return 'conflict';
  const freshBase = Math.max(
    Date.parse(row?.fetchedAt || '') || 0,
    Date.parse(row?.checkedAt || '') || 0,
  );
  return freshBase > 0 && now - freshBase <= config.refreshHours * 3600_000 ? 'fresh' : 'stale';
}

function describeYearWarnings(
  calendar: HolidayCalendar,
  year: number,
  row: HolidayCacheRawRow | null,
  source: string,
): string[] {
  const warnings = [];
  if (row?.status === 'conflict') {
    warnings.push('远程数据跨年冲突，已回退内置表');
  }
  if (row?.status === 'stale' && source !== 'manual') {
    warnings.push('使用上次成功缓存，等待刷新');
  }
  if (calendar.overrides?.years?.[String(year)] && row) {
    warnings.push('远程缓存已保留，但被手动覆盖');
  }
  return warnings;
}

function describeYearRow(
  calendar: HolidayCalendar,
  year: number,
  states: HolidayFetchState[],
  config: HolidayRemoteConfig,
  now: number,
) {
  const source = describeYearSource(calendar, year);
  const row = describeYearRemoteRow(calendar, year);
  const state = latestStateForYear(states, year);
  const lastError = latestErrorForYear(states, year);
  const sets = calendar.years.get(year);
  return {
    year,
    source,
    sourceLabel: sourceLabel(source, row?.source),
    status: yearFetchStatus(calendar, year, state, config),
    remoteStatus: describeYearRemoteStatus(row, config, now),
    remoteSource: row?.source || '',
    remoteActive: config.enabled && Boolean(row) && row.status !== 'conflict',
    remoteCovered: Boolean(calendar.overrides?.years?.[String(year)] && row),
    fetchedAt: row?.fetchedAt || '',
    checkedAt: row?.checkedAt || '',
    holidays: sets ? sets.holidays.size : 0,
    workdays: sets ? sets.workdays.size : 0,
    entries: row?.entries || 0,
    payloadBytes: row?.payloadBytes || 0,
    lastError,
    lastAttemptAt: state?.lastAttemptAt || '',
    nextRetryAt: state?.nextRetryAt || '',
    warnings: describeYearWarnings(calendar, year, row, source),
  };
}

function describeSourceState(states: HolidayFetchState[], source: string) {
  const rows = states.filter((row) => row.source === source);
  const latest = rows.sort((a, b) => toTime(b.lastAttemptAt) - toTime(a.lastAttemptAt))[0];
  const lastErrorRow = rows
    .filter((row) => row.lastErrorAt && row.lastErrorCode && row.lastErrorCode !== 'not_published')
    .sort((a, b) => toTime(b.lastErrorAt) - toTime(a.lastErrorAt))[0];
  const nextRetry = rows
    .map((row) => toTime(row.nextRetryAt))
    .filter(Boolean)
    .sort((a, b) => a - b)[0];
  return {
    source,
    label: source === HOLIDAY_PRIMARY_SOURCE ? 'holiday-cn' : 'timor.tech',
    hosts: source === HOLIDAY_PRIMARY_SOURCE ? HOLIDAY_PRIMARY_HOSTS : [HOLIDAY_BACKUP_HOST],
    lastAttempt: latest?.lastAttemptAt || '',
    lastSuccess: latest?.lastSuccessAt || '',
    lastError: lastErrorRow
      ? {
          code: lastErrorRow.lastErrorCode,
          host: lastErrorRow.lastErrorHost || '',
          httpStatus: Number(lastErrorRow.lastHttpStatus) || 0,
          at: lastErrorRow.lastErrorAt || '',
          year: Number(lastErrorRow.year),
        }
      : null,
    nextRetryAt: nextRetry ? new Date(nextRetry).toISOString() : '',
    consecutiveFailures: latest ? Number(latest.consecutiveFailures) || 0 : 0,
  };
}

function describeSourceStates(states: HolidayFetchState[]) {
  return [HOLIDAY_PRIMARY_SOURCE, HOLIDAY_BACKUP_SOURCE].map((source) =>
    describeSourceState(states, source),
  );
}

function describeLastAttempt(states: HolidayFetchState[]) {
  return states
    .map((row) => toTime(row.lastAttemptAt))
    .filter(Boolean)
    .sort((a, b) => b - a)[0];
}

function describeLastErrorState(states: HolidayFetchState[]) {
  return states
    .filter((row) => row.lastErrorAt && row.lastErrorCode && row.lastErrorCode !== 'not_published')
    .sort((a, b) => toTime(b.lastErrorAt) - toTime(a.lastErrorAt))[0];
}

function nextRefreshAt(
  calendar: HolidayCalendar,
  states: HolidayFetchState[],
  config: HolidayRemoteConfig,
  now: number,
  windowYears: number[],
): string {
  const nextCandidates = [];
  if (config.enabled) {
    for (const year of windowYears) {
      const row = calendar.remoteSnapshot.rawRows.get(year);
      const freshBase = row ? Math.max(toTime(row.fetchedAt), toTime(row.checkedAt)) : 0;
      if (row && row.status !== 'conflict' && freshBase) {
        nextCandidates.push(freshBase + config.refreshHours * 3600_000);
      }
      const state = latestStateForYear(states, year);
      if (state?.nextRetryAt && toTime(state.nextRetryAt)) {
        nextCandidates.push(toTime(state.nextRetryAt));
      }
    }
    if (!nextCandidates.length) nextCandidates.push(now);
  }
  return nextCandidates.length ? new Date(Math.min(...nextCandidates)).toISOString() : '';
}

function describeRemoteBlock(
  deps: HolidayDescriberDeps,
  calendar: HolidayCalendar,
  states: HolidayFetchState[],
  config: HolidayRemoteConfig,
  now: number,
) {
  const { windowYears, years } = collectDescribeYears(deps, calendar, states, now);
  const yearRows = years.map((year) => describeYearRow(calendar, year, states, config, now));
  const sourceStates = describeSourceStates(states);
  const lastAttempt = describeLastAttempt(states);
  const lastErrorState = describeLastErrorState(states);

  return {
    enabled: config.enabled,
    refreshHours: config.refreshHours,
    lastManualRefreshAt: config.lastManualRefreshAt,
    primary: {
      source: HOLIDAY_PRIMARY_SOURCE,
      label: 'holiday-cn',
      description: 'jsDelivr → GitHub raw',
      hosts: HOLIDAY_PRIMARY_HOSTS,
    },
    backup: {
      source: HOLIDAY_BACKUP_SOURCE,
      label: 'timor.tech',
      description: '仅主源失败时调用',
      hosts: [HOLIDAY_BACKUP_HOST],
    },
    windowYears,
    years: yearRows,
    effectiveYears: yearRows
      .filter((row) => ['manual', 'remote', 'builtin'].includes(row.source))
      .map((row) => row.year),
    conflictYears: [...calendar.conflictYears].sort((a, b) => a - b),
    lastAttempt: lastAttempt ? new Date(lastAttempt).toISOString() : '',
    lastError: lastErrorState
      ? {
          code: lastErrorState.lastErrorCode,
          host: lastErrorState.lastErrorHost || '',
          httpStatus: Number(lastErrorState.lastHttpStatus) || 0,
          at: lastErrorState.lastErrorAt || '',
          source: lastErrorState.source,
          year: Number(lastErrorState.year),
        }
      : null,
    nextRefreshAt: nextRefreshAt(calendar, states, config, now, windowYears),
    sourceStates,
  };
}

/** 设置页/管理接口使用的完整日历描述；不含任何密钥或响应原文。 */
export function createHolidayDescriber(deps: HolidayDescriberDeps) {
  const {
    readHolidayOverrides,
    buildHolidayCalendar,
    readHolidayRemoteConfig,
    listHolidayFetchStates,
  } = deps;

  return function describeHolidayCalendar({ now = Date.now() }: { now?: number } = {}) {
    const stored = readHolidayOverrides();
    const calendar = buildHolidayCalendar(now);
    const overrideYears = stored.value
      ? Object.keys(stored.value.years)
          .map(Number)
          .sort((a, b) => a - b)
      : [];
    const config = readHolidayRemoteConfig();
    const states = listHolidayFetchStates();
    return {
      builtin: {
        version: BUILTIN_HOLIDAY_VERSION,
        source: BUILTIN_HOLIDAY_SOURCE,
        years: BUILTIN_HOLIDAY_YEARS,
        yearsText: yearRangeText(BUILTIN_HOLIDAY_YEARS),
      },
      overrides: stored.value
        ? {
            version: stored.value.version,
            source: stored.value.source,
            years: overrideYears,
            yearsText: yearRangeText(overrideYears),
          }
        : null,
      remote: describeRemoteBlock(deps, calendar, states, config, now),
      json: stored.raw,
      warnings: calendar.warnings,
    };
  };
}

/** 描述函数与返回结构由实现推导，保证与响应契约同源。 */
export type HolidayDescriber = ReturnType<typeof createHolidayDescriber>;
export type HolidayCalendarDescription = ReturnType<HolidayDescriber>;
