/*
 * 节点地区识别（4.9.0）：只读节点名称，旗帜 emoji 优先，其次内置关键词/别名；
 * 识别不出归「未知」。不做 GeoIP、不访问网络、不提供自定义规则。
 */

const UNKNOWN = '未知';

// 旗帜 emoji 的两位区域指示符 → 中文地区名（内置 40+ 常见地区）。
const FLAG_REGIONS: Readonly<Record<string, string>> = Object.freeze({
  HK: '香港',
  TW: '台湾',
  MO: '澳门',
  CN: '中国大陆',
  JP: '日本',
  KR: '韩国',
  SG: '新加坡',
  MY: '马来西亚',
  TH: '泰国',
  VN: '越南',
  PH: '菲律宾',
  ID: '印度尼西亚',
  IN: '印度',
  AE: '阿联酋',
  TR: '土耳其',
  IL: '以色列',
  US: '美国',
  CA: '加拿大',
  MX: '墨西哥',
  BR: '巴西',
  AR: '阿根廷',
  CL: '智利',
  GB: '英国',
  IE: '爱尔兰',
  FR: '法国',
  DE: '德国',
  NL: '荷兰',
  BE: '比利时',
  CH: '瑞士',
  AT: '奥地利',
  IT: '意大利',
  ES: '西班牙',
  PT: '葡萄牙',
  PL: '波兰',
  CZ: '捷克',
  HU: '匈牙利',
  RO: '罗马尼亚',
  GR: '希腊',
  SE: '瑞典',
  NO: '挪威',
  FI: '芬兰',
  DK: '丹麦',
  UA: '乌克兰',
  RU: '俄罗斯',
  ZA: '南非',
  AU: '澳大利亚',
  NZ: '新西兰',
});

// 关键词/别名：同一地区内按「长词优先」匹配；ASCII 代码要求两侧不是字母。
const REGION_ALIASES: ReadonlyArray<readonly [string, readonly string[]]> = Object.freeze([
  ['香港', ['香港', 'Hong Kong', 'HongKong', 'HKG', 'HK']],
  ['台湾', ['台湾', '台灣', 'Taiwan', 'Taipei', 'TPE', 'TW']],
  ['澳门', ['澳门', '澳門', 'Macau', 'Macao', 'MO']],
  ['中国大陆', ['中国大陆', '中国', '回国', 'China', 'Beijing', 'Shanghai', 'CN']],
  ['日本', ['日本', '东京', '東京', '大阪', 'Tokyo', 'Osaka', 'JP']],
  ['韩国', ['韩国', '韓國', '首尔', '首爾', 'Korea', 'Seoul', 'KR']],
  ['新加坡', ['新加坡', '狮城', '獅城', 'Singapore', 'SG']],
  ['马来西亚', ['马来西亚', '馬來西亞', '吉隆坡', 'Malaysia', 'Kuala Lumpur', 'MY']],
  ['泰国', ['泰国', '泰國', '曼谷', 'Thailand', 'Bangkok', 'TH']],
  ['越南', ['越南', '胡志明', 'Vietnam', 'VN']],
  ['菲律宾', ['菲律宾', '菲律賓', '马尼拉', 'Philippines', 'Manila', 'PH']],
  ['印度尼西亚', ['印度尼西亚', '印尼', '雅加达', 'Indonesia', 'Jakarta', 'ID']],
  ['印度', ['印度', '孟买', 'Mumbai', 'India', 'IN']],
  ['阿联酋', ['阿联酋', '迪拜', 'Dubai', 'UAE', 'AE']],
  ['土耳其', ['土耳其', '伊斯坦布尔', 'Turkey', 'Istanbul', 'TR']],
  ['以色列', ['以色列', 'Israel', 'IL']],
  [
    '美国',
    [
      '美国',
      '美國',
      '洛杉矶',
      '洛杉磯',
      '圣何塞',
      '硅谷',
      'United States',
      'America',
      'Los Angeles',
      'San Jose',
      'Seattle',
      'US',
    ],
  ],
  ['加拿大', ['加拿大', '多伦多', '温哥华', 'Canada', 'Toronto', 'Vancouver', 'CA']],
  ['墨西哥', ['墨西哥', 'Mexico', 'MX']],
  ['巴西', ['巴西', '圣保罗', 'Brazil', 'Sao Paulo', 'BR']],
  ['阿根廷', ['阿根廷', 'Argentina', 'AR']],
  ['智利', ['智利', 'Chile', 'CL']],
  ['英国', ['英国', '英國', '伦敦', '倫敦', 'United Kingdom', 'Britain', 'London', 'GB', 'UK']],
  ['爱尔兰', ['爱尔兰', '愛爾蘭', 'Ireland', 'Dublin', 'IE']],
  ['法国', ['法国', '法國', '巴黎', 'France', 'Paris', 'FR']],
  ['德国', ['德国', '德國', '法兰克福', '法蘭克福', 'Germany', 'Frankfurt', 'DE']],
  ['荷兰', ['荷兰', '荷蘭', '阿姆斯特丹', 'Netherlands', 'Amsterdam', 'NL']],
  ['比利时', ['比利时', 'Belgium', 'Brussels', 'BE']],
  ['瑞士', ['瑞士', '苏黎世', 'Switzerland', 'Zurich', 'CH']],
  ['奥地利', ['奥地利', '维也纳', 'Austria', 'Vienna', 'AT']],
  ['意大利', ['意大利', '米兰', 'Italy', 'Milan', 'IT']],
  ['西班牙', ['西班牙', '马德里', 'Spain', 'Madrid', 'ES']],
  ['葡萄牙', ['葡萄牙', '里斯本', 'Portugal', 'Lisbon', 'PT']],
  ['波兰', ['波兰', '华沙', 'Poland', 'Warsaw', 'PL']],
  ['捷克', ['捷克', '布拉格', 'Czech', 'Prague', 'CZ']],
  ['匈牙利', ['匈牙利', '布达佩斯', 'Hungary', 'Budapest', 'HU']],
  ['罗马尼亚', ['罗马尼亚', 'Romania', 'Bucharest', 'RO']],
  ['希腊', ['希腊', '雅典', 'Greece', 'Athens', 'GR']],
  ['瑞典', ['瑞典', '斯德哥尔摩', 'Sweden', 'Stockholm', 'SE']],
  ['挪威', ['挪威', '奥斯陆', 'Norway', 'Oslo', 'NO']],
  ['芬兰', ['芬兰', '赫尔辛基', 'Finland', 'Helsinki', 'FI']],
  ['丹麦', ['丹麦', '哥本哈根', 'Denmark', 'Copenhagen', 'DK']],
  ['乌克兰', ['乌克兰', '基辅', 'Ukraine', 'Kyiv', 'UA']],
  ['俄罗斯', ['俄罗斯', '俄羅斯', '莫斯科', 'Russia', 'Moscow', 'RU']],
  ['南非', ['南非', '约翰内斯堡', 'South Africa', 'Johannesburg', 'ZA']],
  ['澳大利亚', ['澳大利亚', '澳洲', '悉尼', 'Australia', 'Sydney', 'AU']],
  ['新西兰', ['新西兰', '奧克蘭', '奥克兰', 'New Zealand', 'Auckland', 'NZ']],
]);

const FLAG_START = 0x1f1e6;
const FLAG_END = 0x1f1ff;

function flagCodeOf(points: Array<number | undefined>): string {
  let code = '';
  let count = 0;
  for (const point of points) {
    const codePoint = point ?? NaN;
    if (codePoint < FLAG_START || codePoint > FLAG_END) continue;
    code += String.fromCharCode(codePoint - FLAG_START + 65);
    count += 1;
  }
  return count === 2 ? code : '';
}

const ASCII_ALIAS = /^[A-Za-z0-9]+$/;

interface RegionMatcher {
  lower: string;
  boundary: RegExp | null;
}

// 模块加载时预排序/预编译，避免每个节点重复排序与小写/正则构造（最坏输入性能）。
const REGION_MATCHERS: ReadonlyArray<readonly [string, RegionMatcher[]]> = Object.freeze(
  REGION_ALIASES.map(([label, aliases]): readonly [string, RegionMatcher[]] => [
    label,
    [...aliases]
      .sort((left, right) => right.length - left.length)
      .map((alias): RegionMatcher => ({
        lower: alias.toLowerCase(),
        boundary: ASCII_ALIAS.test(alias)
          ? new RegExp(`(?<![A-Za-z])${alias}(?![A-Za-z])`, 'i')
          : null,
      })),
  ]),
);

/** 名称 → 地区中文名；无法识别返回「未知」。 */
export function detectRegion(name: unknown): string {
  const text = String(name ?? '');
  const flag = FLAG_REGIONS[flagCodeOf(Array.from(text).map((char) => char.codePointAt(0)))];
  if (flag) return flag;
  const lower = text.toLowerCase();
  for (const [label, aliases] of REGION_MATCHERS) {
    for (const alias of aliases) {
      if (!lower.includes(alias.lower)) continue;
      if (!alias.boundary || alias.boundary.test(text)) return label;
    }
  }
  return UNKNOWN;
}

export { FLAG_REGIONS, REGION_ALIASES, UNKNOWN as UNKNOWN_REGION };
