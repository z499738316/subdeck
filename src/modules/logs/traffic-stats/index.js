/*
 * 流量统计旧门面（B3a 参数化后）：SQL/汇总规则由 service.js 唯一实现；
 * 旧 HTTP 继续使用旧 db、旧节假日描述与进程内缓存，导出名与返回结构不变。
 */
import { db } from '../../../db.js';
import { describeHolidayCalendar } from '../../holidays/service.js';
import { createTrafficStatsService } from './service.js';

function cacheEnabled() {
  return String(process.env.SUB_DECK_STATS_CACHE) !== '0';
}

const cached = createTrafficStatsService({
  db,
  describeHolidayCalendar: () => describeHolidayCalendar(),
  cacheEnabled: true,
});
const uncached = createTrafficStatsService({
  db,
  describeHolidayCalendar: () => describeHolidayCalendar(),
  cacheEnabled: false,
});

export function trafficStatsCacheInfo() {
  return { ...cached.cacheInfo(), enabled: cacheEnabled() };
}

export function clearTrafficStatsCache() {
  cached.clearCache();
}

/** 调用方需先 flushAccessLogs()（见 src/logs.js getTrafficStats）。 */
export function computeTrafficStats(options = {}) {
  return (cacheEnabled() ? cached : uncached).computeTrafficStats(options);
}
