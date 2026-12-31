// AI 工作台表（A8，迁移 016–018）脱敏：对话正文/提示词/对象投影映射，JSON 清洗或最小化。
import { sha256Hex } from './crypto.ts';
import { sanitizeApiPath } from './deterministic.ts';
import { mapNameColumn, newOutput, setColumn } from './mask-helpers.ts';
import type { MaskHelperContext, MaskOutput } from './mask-helpers.ts';

type Row = Record<string, unknown>;

type WorkbenchContext = MaskHelperContext & {
  bumpClass(name: string, count?: number): void;
  note(table: string, message: unknown): void;
  allowedClear(name: string): void;
};

/** S 类 JSON 列统一最小化（fail-closed）：未知键结构与数值一律不进夹具。 */
function minimizeJson(
  row: Row,
  out: MaskOutput,
  ctx: WorkbenchContext,
  column: string,
  table: string,
  minimal = '{}',
): void {
  const raw = row[column];
  if (raw === null || raw === undefined) return;
  const text = String(raw);
  if (!text) return;
  ctx.bumpClass('json_unknown_number');
  ctx.allowedClear(`${table}.${column}`);
  setColumn(row, out, column, minimal, 'C');
  ctx.note(table, `${column} 已按 fail-closed 清洗为 ${minimal}`);
}

export function maskAiWorkbenchCapability(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'tool_name', `wb-capability-tool:${row.id}`, ctx);
  mapNameColumn(row, out, 'operation_id', `wb-capability-op:${row.id}`, ctx);
  if (row.path) {
    ctx.bumpClass('url');
    setColumn(row, out, 'path', sanitizeApiPath(row.path, `wb-capability-path:${row.id}`), 'S');
  }
  mapNameColumn(row, out, 'description', `wb-capability-desc:${row.id}`, ctx);
  minimizeJson(row, out, ctx, 'input_schema', 'ai_workbench_capabilities');
  mapNameColumn(row, out, 'description_override', `wb-capability-override:${row.id}`, ctx);
  minimizeJson(row, out, ctx, 'role_visibility', 'ai_workbench_capabilities', '[]');
  if (row.schema_hash) {
    // schema_hash 为入参 schema 摘要：由脱敏后的 schema 重算（R）。
    ctx.bumpClass('hash');
    setColumn(row, out, 'schema_hash', sha256Hex(`wb-schema:${row.id}`), 'R');
  }
  return out;
}

export function maskAiWorkbenchAgent(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `wb-agent-name:${row.id}`, ctx);
  mapNameColumn(row, out, 'system_prompt', `wb-agent-prompt:${row.id}`, ctx);
  mapNameColumn(row, out, 'model_override', `wb-agent-model:${row.id}`, ctx);
  minimizeJson(row, out, ctx, 'tool_policy', 'ai_workbench_agents', '[]');
  minimizeJson(row, out, ctx, 'budget_policy', 'ai_workbench_agents');
  return out;
}

export function maskAiWorkbenchConversation(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'title', `wb-conversation:${row.id}`, ctx);
  return out;
}

export function maskAiWorkbenchRun(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'title', `wb-run-title:${row.id}`, ctx);
  mapNameColumn(row, out, 'input', `wb-run-input:${row.id}`, ctx);
  mapNameColumn(row, out, 'model', `wb-run-model:${row.id}`, ctx);
  // started_by 是用户名，与 audit_logs.username 同口径映射为 'admin'。
  if (row.started_by) setColumn(row, out, 'started_by', 'admin', 'M');
  if (row.error) {
    setColumn(row, out, 'error', null, 'C');
    ctx.allowedClear('ai_workbench_runs.error');
  }
  minimizeJson(row, out, ctx, 'budget_usage', 'ai_workbench_runs');
  minimizeJson(row, out, ctx, 'usage_json', 'ai_workbench_runs', '[]');
  minimizeJson(row, out, ctx, 'summary_json', 'ai_workbench_runs');
  minimizeJson(row, out, ctx, 'diagnosis_json', 'ai_workbench_runs');
  return out;
}

export function maskAiWorkbenchTrigger(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `wb-trigger:${row.id}`, ctx);
  // schedule / event_key / prompt_template：模型或口述派生文本 → 名称映射。
  mapNameColumn(row, out, 'schedule', `wb-trigger-sched:${row.id}`, ctx);
  mapNameColumn(row, out, 'event_key', `wb-trigger-event:${row.id}`, ctx);
  mapNameColumn(row, out, 'prompt_template', `wb-trigger-prompt:${row.id}`, ctx);
  // created_by 是用户名/提案标记，与 proposals 同口径映射为 'admin'。
  if (row.created_by) setColumn(row, out, 'created_by', 'admin', 'M');
  // 三个 JSON 配置：结构化载体（键集合受声明约束），键值脱敏。
  minimizeJson(row, out, ctx, 'filter', 'ai_workbench_triggers');
  minimizeJson(row, out, ctx, 'delivery', 'ai_workbench_triggers');
  minimizeJson(row, out, ctx, 'dedupe', 'ai_workbench_triggers');
  // webhook_token 本批恒空：出现即清空并登记（防御性，正常夹具不会写入）。
  if (row.webhook_token) {
    setColumn(row, out, 'webhook_token', null, 'C');
    ctx.allowedClear('ai_workbench_triggers.webhook_token');
  }
  return out;
}

/** 投递记录：错误类别固定短语保留、缺值补空串（无标题/正文/提示词列）。 */
export function maskAiTriggerDeliveryRecord(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  // error_kind 是固定错误类别短语（非自由文本），缺值补空串保留列语义。
  if (row.error_kind === undefined || row.error_kind === null) {
    setColumn(row, out, 'error_kind', '', 'P');
  }
  // 全标量表（P 列全部保留）：登记一次便于产物核对（无脱敏动作）。
  ctx.note('ai_trigger_delivery_records', '投递记录全标量保留（无标题/正文/提示词列）');
  return out;
}

export function maskAiWorkbenchMessage(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'content', `wb-message:${row.id}`, ctx);
  minimizeJson(row, out, ctx, 'meta', 'ai_workbench_messages');
  return out;
}

export function maskAiWorkbenchRunEvent(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  minimizeJson(row, out, ctx, 'payload', 'ai_workbench_run_events');
  return out;
}

export function maskAiWorkbenchProposal(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'number_text', `wb-proposal-no:${row.id}`, ctx);
  mapNameColumn(row, out, 'tool_name', `wb-proposal-tool:${row.id}`, ctx);
  mapNameColumn(row, out, 'operation_id', `wb-proposal-op:${row.id}`, ctx);
  if (row.path) {
    ctx.bumpClass('url');
    setColumn(row, out, 'path', sanitizeApiPath(row.path, `wb-proposal-path:${row.id}`), 'S');
  }
  // 安全 prep 勘误（2026-12-27）：target_id 为模型入参原样落库（任意字符串），必须映射。
  if (row.target_id) {
    mapNameColumn(row, out, 'target_id', `wb-proposal-target:${row.id}`, ctx);
  }
  mapNameColumn(row, out, 'title', `wb-proposal-title:${row.id}`, ctx);
  mapNameColumn(row, out, 'summary', `wb-proposal-summary:${row.id}`, ctx);
  mapNameColumn(row, out, 'failure_kind', `wb-proposal-failure:${row.id}`, ctx);
  // decided_by / created_by 是用户名，与 audit_logs.username 同口径映射为 'admin'。
  if (row.decided_by) setColumn(row, out, 'decided_by', 'admin', 'M');
  if (row.created_by) setColumn(row, out, 'created_by', 'admin', 'M');
  minimizeJson(row, out, ctx, 'payload', 'ai_workbench_proposals');
  minimizeJson(row, out, ctx, 'diff_json', 'ai_workbench_proposals');
  minimizeJson(row, out, ctx, 'origin', 'ai_workbench_proposals', '[]');
  const hadSnapshot =
    row.snapshot_json !== null &&
    row.snapshot_json !== undefined &&
    String(row.snapshot_json) !== '';
  minimizeJson(row, out, ctx, 'snapshot_json', 'ai_workbench_proposals');
  if (row.snapshot_size !== null && row.snapshot_size !== undefined) {
    // 快照长度按脱敏后的快照重算（R）。
    ctx.bumpClass('hash');
    const size = hadSnapshot ? Buffer.byteLength('{}', 'utf8') : 0;
    setColumn(row, out, 'snapshot_size', size, 'R');
  }
  if (row.capability_hash) {
    ctx.bumpClass('hash');
    setColumn(
      row,
      out,
      'capability_hash',
      sha256Hex(`wb-proposal-capability:${row.id}`).slice(0, 32),
      'R',
    );
  }
  if (row.target_fingerprint) {
    ctx.bumpClass('hash');
    setColumn(row, out, 'target_fingerprint', sha256Hex(`wb-proposal-fingerprint:${row.id}`), 'R');
  }
  if (row.exec_result) {
    setColumn(row, out, 'exec_result', null, 'C');
    ctx.allowedClear('ai_workbench_proposals.exec_result');
  }
  return out;
}

export function maskAiWorkbenchKnowledgeChunk(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'title', `wb-knowledge-title:${row.id}`, ctx);
  mapNameColumn(row, out, 'content', `wb-knowledge-content:${row.id}`, ctx);
  mapNameColumn(row, out, 'doc_path', `wb-knowledge-path:${row.id}`, ctx);
  mapNameColumn(row, out, 'doc_version', `wb-knowledge-version:${row.id}`, ctx);
  if (row.content_hash) {
    ctx.bumpClass('hash');
    setColumn(row, out, 'content_hash', sha256Hex(`wb-knowledge-hash:${row.id}`), 'R');
  }
  return out;
}

/** 产出（Phase 3 批 1，迁移 022）：标题 / 计划 / 正文 / 创建者为口述派生文本 → 名称映射；
 * definition / delivery 为结构化载体 → fail-closed 最小化到 '{}'；类型 / 启停 / 时间戳保留。 */
export function maskAiWorkbenchOutput(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'title', `wb-output-title:${row.id}`, ctx);
  mapNameColumn(row, out, 'schedule', `wb-output-sched:${row.id}`, ctx);
  mapNameColumn(row, out, 'content', `wb-output-content:${row.id}`, ctx);
  if (row.created_by) setColumn(row, out, 'created_by', 'admin', 'M');
  minimizeJson(row, out, ctx, 'definition', 'ai_workbench_outputs');
  minimizeJson(row, out, ctx, 'delivery', 'ai_workbench_outputs');
  return out;
}

/** 外部 MCP 授权（Phase 4 批 7，迁移 023）：工具名/双指纹/创建者映射；编号与时间戳保留。 */
export function maskAiWorkbenchExternalGrant(row: Row, ctx: WorkbenchContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'tool_name', `wb-ext-tool:${row.id}`, ctx);
  mapNameColumn(row, out, 'tool_fingerprint', `wb-ext-tool-fp:${row.id}`, ctx);
  mapNameColumn(row, out, 'state_fingerprint', `wb-ext-state-fp:${row.id}`, ctx);
  if (row.created_by) setColumn(row, out, 'created_by', 'admin', 'M');
  return out;
}
