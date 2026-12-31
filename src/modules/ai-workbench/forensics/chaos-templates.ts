/*
 * 混沌自检 3 个只读工具的出参白名单模板（Phase 4 批 3，01 §6.1）：
 * - 键集合逐键冻结；键名避开复扫词根（credential / http / channel / cache 不在词根表）；
 * - 文本叶子经 shortText / str({max, redact:true}) 归零 URL / IPv4 并截断；
 *   全部值再经 finishForensicsResult 的 scanSensitive 兜底失败关闭；
 * - 不含 slug、公开路径、成员名、模型名、上游名、渠道地址、快照正文、键标识与合成占位值。
 */
import {
  arr,
  bool,
  num,
  obj,
  shortText,
  str,
  strArr,
  type TemplateFields,
} from '../tools/templates.js';

const COMMON: TemplateFields = {
  ok: bool(),
  summary: str({ max: 200, redact: true }),
  target: obj({
    kind: str({ max: 20 }),
    id: num(),
    name: shortText(),
  }),
  checkedAt: str({ max: 40 }),
  latencyMs: num(),
  errors: arr({
    step: str({ max: 40 }),
    errorCode: str({ max: 40 }),
    httpStatus: num(),
    message: str({ max: 120, redact: true }),
  }),
  improvements: arr({
    improvementCode: str({ max: 40 }),
    message: str({ max: 120, redact: true }),
  }),
  notes: strArr(),
};

export const CHAOS_TEMPLATES: Readonly<Record<string, TemplateFields>> = Object.freeze({
  drill_subscription_fallback: {
    ...COMMON,
    snapshotPresent: bool(),
    recentFailure: bool(),
    memberCount: num(),
    enabledMemberCount: num(),
    scenarios: arr({
      scene: str({ max: 40 }),
      passed: bool(),
      cacheState: str({ max: 10 }),
      engineCalls: num(),
      fallbackUsed: bool(),
    }),
  },
  drill_ai_failover: {
    ...COMMON,
    placeholderMode: bool(),
    candidateCount: num(),
    usableCandidateCount: num(),
    backupCandidate: bool(),
    backupSlot: bool(),
    scenarios: arr({
      scene: str({ max: 40 }),
      passed: bool(),
      attempts: num(),
      failoverCount: num(),
      slotFailures: num(),
      cooldowns: num(),
    }),
  },
  drill_notification_retry: {
    ...COMMON,
    channelType: str({ max: 10 }),
    enabled: bool(),
    scenarios: arr({
      scene: str({ max: 40 }),
      passed: bool(),
      attempts: num(),
      result: str({ max: 10 }),
    }),
  },
});
