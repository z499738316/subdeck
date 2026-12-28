/*
 * 触发器时间表达式解析（Phase 2 批次 1，N2 裁决 + 安全终审 MAJ-1 收紧裁决）：
 * 本批只接受**标准 5 段 cron**（分 时 日 月 周；支持 `*`、数字、范围 `a-b`、步进 `a/n`
 * 与 `a-b/n`、逗号列表、`?`；周 0 或 7 为周日）；秒位、年位、英文月 / 周名别名、`@` 宏、
 * `L` / `W` / `#` / `+` 一律拒绝——受控校验（字符白名单 + 恰 5 段）通过后才调用 croner
 * 解析。语法口径以本文件为单一事实来源（失败文案、头注释、docs/ai-workbench-mcp.md、
 * docs/dependency-decisions.md #11 附注四处一致）；croner 库本身接受 6/7 段与别名等
 * 超集语法，其超出本批声明的部分被受控校验挡在库调用之前（防止「每秒触发器」在批 2
 * 接入调度器后形成触发风暴——威胁 5；「最小频率 = 每分钟」口径随之成立）。
 * - 安全（prep T3-02）：先限长（512）再受控校验再解析；解析失败给固定中文文案（不透传
 *   库错误消息——其中含输入原文）；受控校验为逐字符线性扫描，无回溯面；解析是纯函数
 *   （CronPattern 位掩码，不读时钟、不展开组合、无副作用、不依赖 db/Fastify）；步进 0
 *   与范围回绕由库拒绝（实测见 test/ai-workbench-triggers.test.ts）。生成时与批准时
 *   调用同一函数（AC-06-9）。
 * - nextFireTime：触发时间计算（paused 实例，不注册任何调度），时区按服务器进程本地
 *   时间解释（与备份计划一致，01 §4.5）；本批只校验不解释——本模块不被任何调度 /
 *   事件路径调用（AC-12 静态断言），导出仅供批 2 复用。
 */
import { Cron, CronPattern } from 'croner';

/** 单条表达式输入上限（合法写法逐段全列表约 354 字符，512 足够覆盖；T3-02-1）。 */
export const CRON_SCHEDULE_MAX_LENGTH = 512;

/**
 * 语法范围说明（单一事实来源；失败文案与两份文档引用同一口径）：
 * 标准 5 段 cron，不支持秒位 / 年位 / 别名 / 宏。
 */
export const CRON_SCHEDULE_SYNTAX_NOTE =
  '标准 5 段 cron 表达式（分 时 日 月 周，空白分隔）：支持 *、数字、范围 a-b、步进 a/n 与 a-b/n、逗号列表与 ?；周 0 或 7 为周日；日与周同时受限按 OR 语义（任一匹配即触发）；不支持秒位与年位、英文月 / 周名别名、@ 宏与 L W # 字符';

/** 受控校验允许的段数（标准 5 段；6/7 段含秒位或年位，一律拒绝）。 */
const ALLOWED_FIELD_COUNT = 5;
/** 每段字符白名单：数字、`*`、`,`、`-`、`/`、`?`（其余一律拒绝）。 */
const ALLOWED_FIELD_CHARS = /^[0-9*,/?-]+$/; // `-` 置于末尾为字面量（范围与步进必需）

export interface CronParseResult {
  ok: boolean;
  /** 校验失败原因（固定中文，指明是时间表达式的问题；不回显原值，T3-01 / AC-06）。 */
  error?: string;
}

/**
 * 受控校验（MAJ-1）：恰 5 段 + 每段字符白名单——把库的超集语法（秒位 / 年位 / 别名 /
 * 宏 / L W # +）挡在 croner 调用之前，保证「文档声明的集合 == 实际接受集合」。
 */
function passesControlledGrammar(value: string): boolean {
  const fields = value
    .trim()
    .split(/\s+/)
    .filter((field) => field !== '');
  if (fields.length !== ALLOWED_FIELD_COUNT) return false;
  return fields.every((field) => ALLOWED_FIELD_CHARS.test(field));
}

/** 校验一条 cron 表达式（生成时与批准时同一函数，AC-06-9）。 */
export function validateCronSchedule(value: unknown): CronParseResult {
  if (typeof value !== 'string') return { ok: false, error: '时间表达式必须是字符串' };
  if (value.trim() === '') return { ok: false, error: '时间表达式不能为空' };
  if (value.length > CRON_SCHEDULE_MAX_LENGTH) {
    return { ok: false, error: `时间表达式超过 ${CRON_SCHEDULE_MAX_LENGTH} 字上限` };
  }
  if (!passesControlledGrammar(value)) {
    return { ok: false, error: `时间表达式有误，须为${CRON_SCHEDULE_SYNTAX_NOTE}` };
  }
  try {
    // 受控校验通过后的库解析：数值范围 / 步进 / 回绕等语义校验（纯位掩码，不展开组合）。
    new CronPattern(value);
    return { ok: true };
  } catch {
    return { ok: false, error: `时间表达式有误，须为${CRON_SCHEDULE_SYNTAX_NOTE}` };
  }
}

/**
 * 计算下次触发时间（触发时间计算的单一事实来源，批 2 调度器直接消费）。
 * paused 实例不注册调度、不读业务时钟以外的时间（fromDate 可注入，供受控时间推进）；
 * 时区为服务器进程本地时间。
 * T-S-02 fail-closed：内部先过受控校验——任何绕过 validateCronSchedule 的调用方
 * （含未来新增路径）拿到非法表达式只会得到 null（不触发），不会按库超集语义意外触发。
 */
export function nextFireTime(pattern: string, fromDate?: Date): Date | null {
  if (!validateCronSchedule(pattern).ok) return null;
  let job: Cron | null = null;
  try {
    job = new Cron(pattern, { paused: true });
    return job.nextRun(fromDate ?? undefined);
  } catch {
    return null;
  } finally {
    job?.stop();
  }
}
