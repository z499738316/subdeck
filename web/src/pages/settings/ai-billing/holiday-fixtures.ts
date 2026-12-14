import type { HolidayCalendar } from './holiday-model';

export function makeHolidayCalendar(overrides: Partial<HolidayCalendar> = {}): HolidayCalendar {
  return {
    builtin: {
      version: 'builtin-test.1',
      source: '国务院办公厅',
      years: [2024, 2025, 2026],
      yearsText: '2024–2026',
    },
    overrides: null,
    remote: {
      enabled: false,
      refreshHours: 24,
      lastManualRefreshAt: '',
      windowYears: [],
      conflictYears: [],
      lastAttempt: '',
      nextRefreshAt: '',
      lastError: null,
      rows: [],
    },
    json: '',
    warnings: [],
    ...overrides,
  };
}
