/*
 * 触发器通知的正文构造原语（批次 3 从 notify.ts 拆出守 400 行；导入方向单向：
 * notify → 本文件；digest-notify → notify 原语不变）。
 * - 脱敏链：剥控制字符 → sanitizeValue → 残留检测 → lark_md 元字符转义（T-N-02）；
 * - 深链（R1 修正）：`#/ai` + 提案数字主键；预算按转义后长度（00 裁决「顺手修」）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { TriggerNotifyInput } from './notify.js';
import { sanitizeValue, hasSensitiveResidue } from '../../../shared/version-redaction.js';
import { normalizePublicBaseUrl } from '../../../infra/public-url.js';

/** 正文上限（沿用现有通知 1000 字符；notify.ts re-export 保持常量单一出口）。 */
export const NOTIFY_BODY_MAX_CHARS = 1000;

const RESIDUE_PLACEHOLDER = '（内容含疑似敏感信息，已省略）';
const LARK_META_CHARS = /[\\[\]{}()@<>|#*`~$]/g;

export function escapeLarkMd(text: string): string {
  return text.replace(LARK_META_CHARS, (ch) => `\\${ch}`);
}
function stripControl(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const invisible =
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e);
    if (!invisible) out += ch;
  }
  return out;
}

/** 投递前脱敏链（T-N-03）：剥控制 → 脱敏 → 残留替换固定文案。 */
export function sanitizeNotifySegment(raw: string): string {
  const stripped = stripControl(raw);
  const clean = sanitizeValue(stripped);
  const text = typeof clean === 'string' ? clean : JSON.stringify(clean);
  if (hasSensitiveResidue(text)) return RESIDUE_PLACEHOLDER;
  return text;
}
/**
 * 深链拼接（批次 3 R1 修正）：路由段 = 工作台真实路由 `#/ai`（批 2 的 `#/ai-workbench`
 * 不在路由表——点开重定向首页丢参数）；提案参数 = 提案数字主键（可直接取提案详情，
 * 任意状态可达；批 2 的人类可读编号勘误）。基址取 settings public_base_url。
 */
export function buildDeepLinks(
  db: PlatformDatabase,
  triggerId: number,
  runId: number,
  proposalIds: number[],
  deepLink: boolean,
): string {
  if (!deepLink) return '';
  const row = db.prepare("SELECT value FROM settings WHERE key = 'public_base_url'").get() as
    { value: string } | undefined;
  const normalized = row?.value ? normalizePublicBaseUrl(row.value) : null;
  if (!normalized) {
    return '\n（站点基址未配置，请在部署配置中设置后查看诊断详情）';
  }
  const base = normalized.replace(/\/+$/, '');
  const lines = [
    `[查看诊断](${base}/#/ai?trigger=${triggerId}&run=${runId})`,
    ...proposalIds.map((id) => `[审批提案](${base}/#/ai?proposal=${id})`),
  ];
  return `\n${lines.join(' · ')}`;
}
/** 本运行的未决提案主键列表（批次 3：提案深链真实生成——数字主键，AC-06）。 */
export function pendingProposalIdsOf(db: PlatformDatabase, runId: number): number[] {
  const rows = db
    .prepare(
      "SELECT id FROM ai_workbench_proposals WHERE run_id = ? AND status IN ('pending','awaiting_approval','executing') ORDER BY id LIMIT 3",
    )
    .all(runId) as Array<{ id: number }>;
  return rows.map((row) => Number(row.id));
}
export function buildNotifyBody(
  db: PlatformDatabase,
  input: TriggerNotifyInput,
): { title: string; body: string; links: string } {
  const title = sanitizeNotifySegment(
    `AI 自动值班：${input.triggerName}（${input.status === 'completed' ? '完成' : input.status === 'budget_exceeded' ? '预算超限' : input.status === 'aborted' ? '中止' : '失败'}）`,
  ).slice(0, 200);
  const segments: string[] = [];
  if (input.status !== 'completed') {
    segments.push(
      `运行${input.status === 'budget_exceeded' ? '到达预算上限' : '失败'}（原因类别见运行详情）`,
    );
  } else {
    segments.push(sanitizeNotifySegment(input.summary));
  }
  if (input.pendingProposalCount > 0) segments.push(`待审批提案 ${input.pendingProposalCount} 项`);
  // 深链段恒完整保留（M-3b 终审收尾）：摘要段预算 = 总限 − 链接段长度（下限 200），
  // 链接最长时摘要自动压缩；链接段自身超总限时前置（替代摘要），保证 URL 永不被截。
  // 深链段恒完整保留（M-3b 终审收尾）；提案深链真实生成（批次 3 R1：数字主键）。
  // 预算按**转义后**长度计算（00 裁决「顺手修」：转义会膨胀，按转义前量长会低估——
  // 先转义再量长、再截摘要、最后追加链接，链接永不被 1000 字符尾部硬截截断）。
  const links = buildDeepLinks(
    db,
    input.triggerId,
    input.runId,
    pendingProposalIdsOf(db, input.runId),
    input.deepLink,
  );
  const linkBudget = Math.max(NOTIFY_BODY_MAX_CHARS - links.length, 200);
  const escapedBody = escapeLarkMd(sanitizeNotifySegment(segments.join('\n')));
  if (links.length >= NOTIFY_BODY_MAX_CHARS) {
    return { title, body: '', links };
  }
  return { title, body: escapedBody.slice(0, linkBudget), links };
}

/** 失败类聚合状态解析（B-2：脏数据保护——解析失败视为无聚合，不抛出）。 */
export function parseAggState(raw: string | undefined): { at: number; count: number } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { at?: unknown; count?: unknown };
    const at = Number(parsed.at);
    if (!Number.isFinite(at)) return null;
    return { at, count: Number.isFinite(Number(parsed.count)) ? Number(parsed.count) : 0 };
  } catch {
    return null;
  }
}
