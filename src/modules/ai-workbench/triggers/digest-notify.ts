/*
 * 值班总结通知（Phase 2 批次 3，N3 / T-D-06 / 02-ui §10.3）：
 * - 四段结构：①标题与周期段（代码按库内聚合确定性渲染，不经模型）；②计数段（代码）；
 *   ③要点段（模型输出、限额 ≤3 条 × 80 码点、含数字的行剔除并记结构化日志——裁决 4）；
 *   ④深链段（数字由代码拼接，末置不截断）；与批 2 通用通知互斥（预设运行只发一次）；
 * - 转义顺序修正（F12 缺陷）：全量 Cc+Cf 剥离 → 脱敏 → 转义 → 预算按转义后长度计算；
 * - payload 不新增 objectName（保持批 2 定向投递封闭形状）；邮件渠道同一文本作为正文。
 */

import { NOTIFY_BODY_MAX_CHARS, escapeLarkMd, sanitizeNotifySegment } from './notify.js';
import { normalizePublicBaseUrl } from '../../../infra/public-url.js';
import { stripControlChars } from '../../../shared/version-redaction.js';
import type { PlatformDatabase } from '../../../types/db.js';

export interface DigestNotifyInput {
  period: 'daily' | 'weekly';
  triggerId: number;
  runId: number;
  /** 模型要点原文（按不可信处理；由发起方传入最终回答文本）。 */
  summary: string;
  /** 代码渲染的①②段（标题 / 周期 / 计数，来自 digest.ts 的确定性渲染）。 */
  deterministicHead: string;
  deepLink: boolean;
}

export interface DigestNotifyBody {
  title: string;
  body: string;
  links: string;
}

/** 中文数字形态（M-5：模型改写计数可用中文数字表达，剔除「数字+量词」与纯数字串，
 * 不剔「要点一」这类序号用字——避免要点全灭）。 */
const CJK_NUMERAL_PATTERN =
  /(?:[〇零一二两三四五六七八九十百千万亿兆]+\s*(?:次|条|个|回|起|项|张|遍|倍)|[〇零一二两三四五六七八九十百千万亿兆]{2,})/;

/**
 * 模型要点行限额与数字剔除（裁决 4；M-3 终审修复：先按行切分、再对每行做共享
 * stripControlChars（单一不可见字符表，消除第三份表漂移）；行内换行不再被剥掉导致
 * 整段压成一行）。剔除规则（M-5 扩口）：行内出现任何 Unicode 数字类（\p{N}）或中文
 * 数字 → 剔除并记日志（模型不改写计数；数字只由代码渲染）；截断按码点（不切断代理对）。
 */
export function digestHeadlineLines(
  rawSummary: string,
  warn?: (message: string, fields?: Record<string, unknown>) => void,
): string[] {
  const candidates = rawSummary
    .split(/\r?\n/)
    .map((line) => stripControlChars(line).trim())
    .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith('【'));
  const lines: string[] = [];
  for (const raw of candidates) {
    if (lines.length >= 3) break;
    const stripped = raw.replace(/^[-·•*]\s*/, '');
    const capped = Array.from(stripped).slice(0, 80).join('');
    // 行内出现任何 Unicode 数字类或中文数字 → 剔除（模型不改写计数；数字只由代码渲染）。
    if (/[\p{N}]/u.test(capped) || CJK_NUMERAL_PATTERN.test(capped)) {
      warn?.('值班总结要点含数字（剔除）', { length: capped.length });
      continue;
    }
    lines.push(capped);
  }
  return lines;
}

/** 值班总结通知正文组装（T-D-06(a)~(d)；总长 ≤1000，链接末置完整保留）。 */
export function buildDigestNotifyBody(
  db: PlatformDatabase,
  input: DigestNotifyInput,
  warn?: (message: string, fields?: Record<string, unknown>) => void,
): DigestNotifyBody {
  const title = input.period === 'daily' ? '值班总结 · 每日（昨日）' : '值班总结 · 每周（上周）';
  // 深链段（数字由代码拼接；末置；与通用通知互斥后专用标题仍带 deepLink 开关口径）。
  const row = db.prepare("SELECT value FROM settings WHERE key = 'public_base_url'").get() as
    { value: string } | undefined;
  const normalized = row?.value ? normalizePublicBaseUrl(row.value) : null;
  // M-4 终审修复：先判基址、再判开关——基址未配置时无论开关状态都给文字指引
  // （AC-06-4：不静默丢链接）；基址已配置且开关开 → 真实链接；开关关 → 无链接段
  // （不出现「基址未配置」的误导文案）。
  const links = !normalized
    ? '\n（站点基址未配置，无法生成详情链接）'
    : input.deepLink
      ? `\n[查看详情](${normalized.replace(/\/+$/, '')}/#/ai?trigger=${input.triggerId})`
      : '';
  const headlines = digestHeadlineLines(input.summary, warn);
  const headSanitized = sanitizeDigestSegment(input.deterministicHead);
  const bullets = headlines.map((line) => `· ${escapeDigestMd(line)}`).join('\n');
  const bulletsBlock = bullets !== '' ? `\n要点\n${bullets}` : '';
  // 预算按转义后长度（修正 F12：先转义再量长；链接段超总限前置替代正文）。
  const linksLength = links.length;
  // m10 终审修复：链接段超「总限 − 200」即置空正文（正文全部让位，杜绝投递层尾部
  // 硬截切到链接——此前下限 200 与 links>800 并存时总长仍可能 >1000）。
  if (linksLength >= NOTIFY_BODY_MAX_CHARS - 200) {
    return { title, body: '', links };
  }
  const bodyBudget = NOTIFY_BODY_MAX_CHARS - linksLength;
  const head = headSanitized.slice(0, Math.max(bodyBudget - bulletsBlock.length, 0));
  return { title, body: `${head}${bulletsBlock}`, links };
}

/** 与通用链同一转义（复用 notify.ts 导出的 escapeLarkMd——单一实现）。 */
function escapeDigestMd(text: string): string {
  return escapeLarkMd(text);
}

/** 脱敏链（复用 notify.ts 的 sanitizeNotifySegment 同一语义）。 */
function sanitizeDigestSegment(raw: string): string {
  return sanitizeNotifySegment(raw);
}

// ---- 值班总结专用投递（批次 3，T-D-06(f) 互斥；导入方向单向：本文件 → notify）----

import {
  TRIGGER_NOTIFY_EVENT_TYPE,
  deliverWithRetry,
  markDigestDeliverSeamInjected,
  setDigestDeliverSeam,
  type TriggerNotifyDeps,
} from './notify.js';
import { aggregateDigest, digestRangeTextOf } from './digest.js';

/** 值班总结①②段（代码确定性渲染，T-D-06(a)：数字不经模型转写）。 */
function digestDeterministicHead(
  period: 'daily' | 'weekly',
  db: PlatformDatabase,
  now: number,
): string {
  const aggregate = aggregateDigest(db, period, now);
  const range = digestRangeTextOf(period, now);
  if (aggregate.total === 0) {
    // m12 终审修复：标题已在通知标题栏（digestTitleOf 进 title），正文不重复首行。
    return `${range}\n周期内没有触发器运行`;
  }
  return [
    range,
    `触发器运行 ${aggregate.total} 次 · 完成 ${aggregate.completed} · 失败 ${aggregate.failed} · 预算超限 ${aggregate.budgetExceeded}`,
    `投递 ${aggregate.deliveryTotal} 条 · 成功 ${aggregate.deliverySuccess} · 失败 ${aggregate.deliveryFailed} · 跳过 ${aggregate.deliverySkipped}`,
    `产出提案 ${aggregate.proposals} 张 · 待审批 ${aggregate.proposalsPending}`,
    `达到日上限 ${aggregate.limitNotices} 次`,
  ].join('\n');
}

function digestChannelsOf(db: PlatformDatabase, deliveryText: string): number[] {
  let parsed: { channelIds?: unknown };
  try {
    parsed = JSON.parse(deliveryText || '{}') as { channelIds?: unknown };
  } catch {
    return [];
  }
  const ids = Array.isArray(parsed.channelIds)
    ? parsed.channelIds.filter((id): id is number => Number.isInteger(id) && Number(id) >= 1)
    : [];
  return ids;
}

interface DigestRecordWriter {
  insertRecord(db: PlatformDatabase, record: Record<string, unknown>): void;
}

/**
 * 专用投递实现（注入 notify 的 deliverTriggerNotification 分流缝——模块加载时执行一次）：
 * 与通用「AI 自动值班」路径互斥（T-D-06(f)），四段结构 + 专用标题；投递记录与重试
 * 经 notify 导出的缝（records / retry 由 deps 提供）。
 */
setDigestDeliverSeam(async (deps, input, period, now) => {
  const { title, body, links } = buildDigestNotifyBody(
    deps.db,
    {
      period,
      triggerId: input.triggerId,
      runId: input.runId,
      summary: input.summary,
      deterministicHead: digestDeterministicHead(period, deps.db, now),
      deepLink: input.deepLink,
    },
    deps.warn,
  );
  const channels = digestChannelsOf(deps.db, input.deliveryText);
  // 复用 notify 的 deliverWithRetry（同一重试口径：NOTIFY_MAX_ATTEMPTS=3、attempts 真实计数）；
  // 投递记录写入经 deps.records 缝（notify 的 insertRecord 单一实现注入）。
  const writer = (deps as TriggerNotifyDeps & DigestRecordWriter).records;
  for (const channelId of channels) {
    const result = await deliverWithRetry(deps, {
      channelId,
      title: title.slice(0, 200),
      body: `${body}${links}`,
      eventType: TRIGGER_NOTIFY_EVENT_TYPE,
      dedupeKey: `trigger-run:${input.runId}:${channelId}`,
    });
    if (writer) {
      writer.insertRecord(deps.db, {
        runId: input.runId,
        triggerId: input.triggerId,
        channelId,
        status: result.ok ? 'success' : 'failed',
        attempts: result.attempts,
        errorKind: result.ok ? '' : result.errorKind.slice(0, 60),
        now,
      });
    }
    if (!result.ok) {
      deps.warn('值班总结通知投递失败（已记录）', {
        runId: input.runId,
        channelId,
        errorKind: result.errorKind,
        attempts: result.attempts,
      });
    }
  }
});

// B-3：模块加载即注入完成（生产装配点 side-effect import 本文件后生效；装配级
// 断言经 notify.digestDeliverSeamInjected 查询）。
markDigestDeliverSeamInjected();
