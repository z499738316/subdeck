/*
 * 新写工具模型侧结果白名单模板（Phase 4 批 6，R-58 / Q-15）：
 * - 仅新增 4 件写工具（merge_tvbox_sites / remove_tvbox_sites / adopt_output_draft / propose_plan）
 *   经 projectWhitelist + scanSensitive 后才交付模型；既有 29 件写工具结果形状不变；
 * - 只出 ok / proposal / 计数 / 名称 / alias / siteType / reason / warnings；绝不出现
 *   api / link / ext / logo / epg 原文、渠道地址、草稿正文或保留键（type / seq / content / source）。
 */
import { arr, bool, num, obj, str, strArr, type TemplateFields } from './templates.js';

const PROPOSAL_RESULT: TemplateFields = {
  id: num(),
  number: str({ max: 32 }),
  status: str({ max: 20 }),
  kind: str({ max: 20 }),
  risk: str({ max: 20 }),
  elevated: bool(),
  title: str({ max: 200, redact: true }),
  requiresConfirm: bool(),
};

const TARGET: TemplateFields = {
  id: num(),
  name: str({ max: 200, redact: true }),
  revision: num(),
};

export const WRITE_RESULT_TEMPLATES: Readonly<Record<string, TemplateFields>> = Object.freeze({
  merge_tvbox_sites: {
    ok: bool(),
    proposal: obj(PROPOSAL_RESULT),
    target: obj(TARGET),
    added: obj({ sites: num(), lives: num() }),
    skipped: obj({ sites: num(), lives: num() }),
    addedSites: arr({
      alias: str({ max: 40 }),
      name: str({ max: 200, redact: true }),
      siteType: num(),
    }),
    addedLives: arr({ name: str({ max: 200, redact: true }) }),
    skippedItems: arr({
      kind: str({ max: 10 }),
      name: str({ max: 200, redact: true }),
      reason: str({ max: 40 }),
    }),
    warnings: strArr(),
  },
  remove_tvbox_sites: {
    ok: bool(),
    proposal: obj(PROPOSAL_RESULT),
    target: obj(TARGET),
    removed: obj({ sites: num() }),
    remaining: obj({ sites: num() }),
    removedSites: arr({
      alias: str({ max: 40 }),
      name: str({ max: 200, redact: true }),
      siteType: num(),
    }),
    nameOnly: bool(),
    duplicateNames: arr({ name: str({ max: 200, redact: true }), count: num() }),
    warnings: strArr(),
  },
  adopt_output_draft: {
    ok: bool(),
    proposal: obj(PROPOSAL_RESULT),
  },
  propose_plan: {
    ok: bool(),
    plan: obj({ runId: num(), stepCount: num(), status: str({ max: 20 }) }),
    steps: arr({
      stepNo: num(),
      toolName: str({ max: 64 }),
      proposal: obj(PROPOSAL_RESULT),
    }),
  },
});
