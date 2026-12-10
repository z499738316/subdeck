/*
 * 流量统计的时间窗口与分桶（S4-1 自 src/logs.js 原样移出）。
 *
 * normalizeRange / normalizeTzMinutes / windowStart / buildBuckets / bucketExpression
 * 只有这一份实现：流量统计与 src/logs.js 的可用性、访问日志、操作日志共用。
 */

export const TRAFFIC_RANGES = ['24h', '7d', '30d'];

interface Bucket {
  key: string;
  label: string;
}

export function normalizeRange(
  value: unknown,
  allowed: ReadonlyArray<string>,
  fallback: string,
): string {
  const range = String(value || '');
  return allowed.includes(range) ? range : fallback;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/*
 * 图表分桶使用客户端上报的时区偏移（分钟，东八区 = 480），不再依赖容器
 * TZ / Node 进程本地时间：生产容器 TZ=UTC 时，旧实现按 UTC 分桶，而日志
 * 列表由前端按浏览器本地时间显示，两者相差 8 小时；7d/30d 的「天」边界
 * 也会把北京时间 0-8 点的请求归进前一天。
 * 校验：只接受 [-1439, 1439] 的整数；缺省、'abc'、越界等一律回落 0（UTC，
 * 向后兼容不带 tz 参数的老客户端）。
 */
export function normalizeTzMinutes(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < -1439 || n > 1439) return 0;
  return n;
}

/** 把真实时间点平移 tz 分钟后用 UTC getter 读出的「UTC+tz 墙钟」日期键。 */
function tzDateKey(wall: Date): string {
  return `${wall.getUTCFullYear()}-${pad2(wall.getUTCMonth() + 1)}-${pad2(wall.getUTCDate())}`;
}

function tzHourKey(wall: Date): string {
  return `${tzDateKey(wall)}T${pad2(wall.getUTCHours())}`;
}

/**
 * 统计窗口起点（返回真实 UTC 时刻）。先把 now 平移进「UTC+tz」墙钟空间做
 * 小时/天截断，再平移回来，保证窗口边界对齐用户本地的整点/午夜。
 */
export function windowStart(range: unknown, now: number, tzMinutes: unknown = 0): Date {
  const tz = normalizeTzMinutes(tzMinutes);
  const wall = new Date(now + tz * 60000);
  if (range === '24h') {
    wall.setUTCHours(wall.getUTCHours() - 23, 0, 0, 0);
  } else {
    wall.setUTCHours(0, 0, 0, 0);
    wall.setUTCDate(wall.getUTCDate() - ((range === '7d' ? 7 : 30) - 1));
  }
  return new Date(wall.getTime() - tz * 60000);
}

/**
 * 生成完整的桶列表，保证图表在无请求的时间段也有基线。
 * key/label 都是「UTC+tz」墙钟时间，与 bucketExpression 的显式偏移修饰符
 * 必须在同一偏移下对齐——这是引用桶 Map 匹配的键，错位一格图表就全空。
 * 偏移是客户端上报的当前固定值，对实行夏令时的时区，历史日期的墙钟可能
 * 偏差 1 小时（中国不实行夏令时，主用户群不受影响）。
 */
export function buildBuckets(
  range: unknown,
  now: number = Date.now(),
  tzMinutes: unknown = 0,
): Bucket[] {
  const tz = normalizeTzMinutes(tzMinutes);
  const start = windowStart(range, now, tz);
  const wallStart = start.getTime() + tz * 60000;
  const buckets: Bucket[] = [];
  if (range === '24h') {
    for (let i = 0; i < 24; i += 1) {
      const d = new Date(wallStart + i * 60 * 60 * 1000);
      buckets.push({
        key: tzHourKey(d),
        label: `${pad2(d.getUTCHours())}:00`,
      });
    }
    return buckets;
  }

  const days = range === '7d' ? 7 : 30;
  for (let i = 0; i < days; i += 1) {
    const d = new Date(wallStart + i * 24 * 60 * 60 * 1000);
    buckets.push({
      key: tzDateKey(d),
      label: `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
    });
  }
  return buckets;
}

/**
 * SQLite 分桶表达式：用显式 '±HH:MM' 偏移修饰符替换 'localtime'，
 * 与容器 TZ / tzdata 彻底解耦。修饰符只由 clamp 过的整数拼出（数字、
 * 符号、冒号），不存在注入面。
 */
export function bucketExpression(range: unknown, tzMinutes: unknown = 0): string {
  const tz = normalizeTzMinutes(tzMinutes);
  const sign = tz < 0 ? '-' : '+';
  const abs = Math.abs(tz);
  const modifier = `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
  return range === '24h'
    ? `strftime('%Y-%m-%dT%H', created_at, '${modifier}')`
    : `strftime('%Y-%m-%d', created_at, '${modifier}')`;
}
