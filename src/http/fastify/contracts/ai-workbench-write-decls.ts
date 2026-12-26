/*
 * 首批写 / 删除能力声明（Phase 1 批次 3）：契约 registry 与路由 config 共用同一份声明值。
 * - 声明由 write-schemas 的 WRITE_TOOL_OPERATIONS / WRITE_TOOL_DESCRIPTIONS / WRITE_TOOL_INPUT_SCHEMAS 派生；
 * - risk 取能力身份（write / delete）；elevated 由声明显式给出（门禁要求 elevated 仅 write 可为 true）；
 * - tool 名与 operationId 一一对应（机器锁定：恰 14 条，多一少一即红）。
 */
import {
  WRITE_TOOL_DESCRIPTIONS,
  WRITE_TOOL_INPUT_SCHEMAS,
  WRITE_TOOL_OPERATIONS,
  type WriteToolName,
} from '../../../modules/ai-workbench/tools/write-schemas.js';

export interface WriteAiDeclaration {
  tool: string;
  description: string;
  risk: 'write' | 'delete';
  elevated?: boolean;
  inputSchema: Record<string, unknown>;
}

export interface WriteAiDeclEntry {
  ai: WriteAiDeclaration;
  aiReason: string;
}

const WRITE_REASON = '写提案能力：仅生成待审批提案，审批与执行只认管理员执行端点';
const DELETE_REASON = '删除提案能力：仅生成待审批提案，执行前保留脱敏快照，需二次确认';

const OPERATION_BY_TOOL = Object.fromEntries(
  (Object.keys(WRITE_TOOL_OPERATIONS) as WriteToolName[]).map((tool) => [
    WRITE_TOOL_OPERATIONS[tool].operationId,
    tool,
  ]),
) as Record<string, WriteToolName>;

export const WRITE_DECL_OPERATION_IDS = Object.keys(OPERATION_BY_TOOL).sort();

export const WRITE_AI_DECLS: Readonly<Record<string, WriteAiDeclEntry>> = Object.freeze(
  Object.fromEntries(
    WRITE_DECL_OPERATION_IDS.map((operationId) => {
      const tool = OPERATION_BY_TOOL[operationId];
      const identity = WRITE_TOOL_OPERATIONS[tool];
      const ai: WriteAiDeclaration = {
        tool,
        description: WRITE_TOOL_DESCRIPTIONS[tool],
        risk: identity.risk,
        inputSchema: WRITE_TOOL_INPUT_SCHEMAS[tool],
      };
      if (identity.risk === 'write' && identity.elevated) ai.elevated = true;
      return [
        operationId,
        { ai, aiReason: identity.risk === 'delete' ? DELETE_REASON : WRITE_REASON },
      ];
    }),
  ),
);

export function writeDecl(operationId: string): WriteAiDeclEntry {
  const entry = WRITE_AI_DECLS[operationId];
  if (!entry) throw new Error(`未登记的写能力操作：${operationId}`);
  return entry;
}
