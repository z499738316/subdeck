/*
 * 节假日求值/覆盖服务工厂（3.0-B3a 参数化）。
 *
 * 优先级：手动覆盖 → 远程缓存（fresh/stale）→ 内置 → 工作日回退；只读本地
 * 快照，绝不发起网络请求。memo/版本按实例持有，避免跨库串值。
 * 本文件不 import 旧 db/holiday-fetch。
 */
import {
  HOLIDAY_OVERRIDE_MAX_BYTES,
  HOLIDAY_OVERRIDES_SETTING,
  parseBeijingTime,
  resolveHolidayDay,
  validateHolidayOverrides,
} from '../../shared/ai/holidays/index.js';
import type { AiHolidayCalendar, AiHolidayDay, AiHolidayParts } from '../../types/ai.js';
import type {
  HolidayCalendar,
  HolidayCalendarAccess,
  HolidayOverridesReadResult,
} from './calendar.js';
import type { HolidayCalendarDescription, HolidayDescriber } from './describe.js';

type HolidayOverrideErrors = Extract<
  ReturnType<typeof validateHolidayOverrides>,
  { ok: false }
>['errors'];

interface MemoState {
  memo: HolidayCalendar | null;
  memoKey: string;
  localVersion: number;
  getHolidayCacheVersion: () => number;
}

interface HolidayCalendarServiceContext {
  setSetting: (key: string, value: string) => void;
  maxOverrideBytes?: number;
  describe: () => HolidayCalendarDescription;
  invalidate: () => void;
}

/** 覆盖保存结果：成功时带完整日历描述；失败时带校验错误或 tooLarge。 */
export type HolidayOverrideSaveResult = Partial<HolidayCalendarDescription> & {
  ok: boolean;
  tooLarge?: boolean;
  errors?: HolidayOverrideErrors;
  warnings?: string[];
};

/** 按北京时间求值结果：请求时间 parts 与判定结果。 */
export interface ResolvedRequestDay extends AiHolidayDay {
  parts: AiHolidayParts;
}

export interface HolidayCalendarServiceDeps {
  calendarAccess: HolidayCalendarAccess;
  describer: HolidayDescriber;
  getHolidayCacheVersion: () => number;
  maxOverrideBytes?: number;
  setSetting: (key: string, value: string) => void;
}

export interface HolidayCalendarService {
  describeHolidayCalendar: HolidayDescriber;
  loadHolidayCalendar: () => HolidayCalendar;
  resolveRequestDay: (createdAt: unknown, calendar?: AiHolidayCalendar) => ResolvedRequestDay;
  saveHolidayOverrides: (rawText: unknown) => HolidayOverrideSaveResult;
  resetHolidayOverrides: () => HolidayCalendarDescription;
  invalidateHolidayCalendarCache: () => void;
  readHolidayOverrides: () => HolidayOverridesReadResult;
  buildHolidayCalendar: (now?: number) => HolidayCalendar;
}

function loadMemo(
  state: MemoState,
  buildHolidayCalendar: (now?: number) => HolidayCalendar,
): HolidayCalendar {
  const key = `${state.getHolidayCacheVersion()}:${state.localVersion}`;
  if (state.memo && state.memoKey === key) return state.memo;
  state.memo = buildHolidayCalendar();
  state.memoKey = key;
  return state.memo;
}

function saveOverrides(
  ctx: HolidayCalendarServiceContext,
  rawText: unknown,
): HolidayOverrideSaveResult {
  const text = String(rawText == null ? '' : rawText).trim();
  if (!text) {
    ctx.setSetting(HOLIDAY_OVERRIDES_SETTING, '');
    ctx.invalidate();
    return { ok: true, ...ctx.describe() };
  }
  const maxBytes =
    ctx.maxOverrideBytes === undefined ? HOLIDAY_OVERRIDE_MAX_BYTES : ctx.maxOverrideBytes;
  const result = validateHolidayOverrides(text, { maxBytes });
  if (result.ok === false) return { ok: false, errors: result.errors, warnings: result.warnings };
  /*
   * 读取路径按同一 maxBytes 校验数据库里的文本；归一化（2 空格缩进）通常比输入大，
   * 必须在写库前检查存储文本，否则会出现 PUT 200 但 GET/试算回退内置的半生效状态。
   */
  const stored = JSON.stringify(result.value, null, 2);
  const storedBytes = Buffer.byteLength(stored, 'utf8');
  // 仅 3.0 实例（显式注入 maxOverrideBytes）做归一化后校验；旧门面保持原行为。
  if (ctx.maxOverrideBytes !== undefined && storedBytes > maxBytes) {
    return {
      ok: false,
      tooLarge: true,
      errors: [
        {
          message: `覆盖数据规范化后不能超过 ${Math.round(maxBytes / 1024)} KB（当前 ${(storedBytes / 1024).toFixed(1)} KB）`,
          index: maxBytes,
          length: 1,
        },
      ],
    };
  }
  ctx.setSetting(HOLIDAY_OVERRIDES_SETTING, stored);
  ctx.invalidate();
  return { ok: true, ...ctx.describe(), warnings: result.warnings };
}

function resetOverrides(ctx: HolidayCalendarServiceContext): HolidayCalendarDescription {
  ctx.setSetting(HOLIDAY_OVERRIDES_SETTING, '');
  ctx.invalidate();
  return ctx.describe();
}

export function createHolidayCalendarService(
  deps: HolidayCalendarServiceDeps,
): HolidayCalendarService {
  const { calendarAccess, describer, getHolidayCacheVersion, maxOverrideBytes, setSetting } = deps;
  const { buildHolidayCalendar } = calendarAccess;
  const state: MemoState = { memo: null, memoKey: '', localVersion: 0, getHolidayCacheVersion };
  const ctx: HolidayCalendarServiceContext = {
    setSetting,
    maxOverrideBytes,
    describe: () => describer(),
    invalidate: () => {
      state.localVersion += 1;
    },
  };
  const loadHolidayCalendar = () => loadMemo(state, buildHolidayCalendar);

  return {
    describeHolidayCalendar: describer,
    loadHolidayCalendar,
    resolveRequestDay(createdAt, calendar = loadHolidayCalendar()) {
      const parts = parseBeijingTime(createdAt);
      return { parts, ...resolveHolidayDay(calendar, parts) };
    },
    saveHolidayOverrides: (rawText) => saveOverrides(ctx, rawText),
    resetHolidayOverrides: () => resetOverrides(ctx),
    invalidateHolidayCalendarCache: ctx.invalidate,
    readHolidayOverrides: calendarAccess.readHolidayOverrides,
    buildHolidayCalendar,
  };
}
