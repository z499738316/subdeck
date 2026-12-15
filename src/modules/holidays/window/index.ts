/* S4-23 C2：window 域组合点；fetch/状态依赖由根门面冻结注入，不反引根、不引用 parse/fetch。 */
import { autoRefreshTick, refreshHolidayWindow } from './refresh.js';
import type {
  HolidayLogger,
  HolidayRefreshOptions,
  HolidayRefreshResult,
  HolidayWindowDeps,
} from './refresh.js';
import { readHolidayCacheSnapshot } from './snapshot.js';
import type { HolidayCacheSnapshot } from './snapshot.js';

export interface HolidayWindowDomain {
  refreshHolidayWindow: (options: HolidayRefreshOptions) => Promise<HolidayRefreshResult>;
  readHolidayCacheSnapshot: (options?: { now?: number }) => HolidayCacheSnapshot;
  autoRefreshTick: (now?: number, logger?: HolidayLogger, signal?: AbortSignal) => Promise<void>;
}

export function createHolidayWindowDomain(deps: HolidayWindowDeps): HolidayWindowDomain {
  return {
    refreshHolidayWindow: (options = {}) => refreshHolidayWindow(deps, options),
    readHolidayCacheSnapshot: (options = {}) => readHolidayCacheSnapshot(deps, options),
    autoRefreshTick: (now = Date.now(), logger = deps.holidayLogger, signal?: AbortSignal) =>
      autoRefreshTick(deps, now, logger, signal),
  };
}
