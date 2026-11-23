/* S4-23 C2：window 域组合点；fetch/状态依赖由根门面冻结注入，不反引根、不引用 parse/fetch。 */
import { autoRefreshTick, refreshHolidayWindow } from './refresh.js';
import { readHolidayCacheSnapshot } from './snapshot.js';

export function createHolidayWindowDomain(deps) {
  return {
    refreshHolidayWindow: (options = {}) => refreshHolidayWindow(deps, options),
    readHolidayCacheSnapshot: (options = {}) => readHolidayCacheSnapshot(deps, options),
    autoRefreshTick: (now = Date.now(), logger = deps.holidayLogger) =>
      autoRefreshTick(deps, now, logger),
  };
}
