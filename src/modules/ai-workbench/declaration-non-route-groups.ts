/*
 * 非路由写能力声明输入分组派生（Phase 4 批 6 拆分，守函数/文件行数上限）：
 * 触发器 / 产出 / 配置 / 预算 / TVBox / adopt / 计划 七组写声明共用同一派生与门禁口径。
 */
import { capabilitySchemaHash } from './registry.js';
import type { AiCapabilityDeclaration } from './declaration-rules.js';
import {
  TRIGGER_WRITE_TOOL_DESCRIPTIONS,
  TRIGGER_WRITE_TOOL_INPUT_SCHEMAS,
  TRIGGER_WRITE_TOOL_NAMES,
  TRIGGER_WRITE_TOOL_OPERATIONS,
} from './tools/trigger-write-schemas.js';
import {
  OUTPUT_WRITE_TOOL_DESCRIPTIONS,
  OUTPUT_WRITE_TOOL_INPUT_SCHEMAS,
  OUTPUT_WRITE_TOOL_NAMES,
  OUTPUT_WRITE_TOOL_OPERATIONS,
} from './tools/output-write-schemas.js';
import {
  CONFIG_WRITE_TOOL_DESCRIPTIONS,
  CONFIG_WRITE_TOOL_INPUT_SCHEMAS,
  CONFIG_WRITE_TOOL_NAMES,
  CONFIG_WRITE_TOOL_OPERATIONS,
} from './tools/config-write-schemas.js';
import {
  BUDGET_WRITE_TOOL_DESCRIPTIONS,
  BUDGET_WRITE_TOOL_INPUT_SCHEMAS,
  BUDGET_WRITE_TOOL_NAMES,
  BUDGET_WRITE_TOOL_OPERATIONS,
} from './tools/budget-write-schemas.js';
import {
  TVBOX_WRITE_TOOL_DESCRIPTIONS,
  TVBOX_WRITE_TOOL_INPUT_SCHEMAS,
  TVBOX_WRITE_TOOL_NAMES,
  TVBOX_WRITE_TOOL_OPERATIONS,
} from './tools/tvbox-write-schemas.js';
import {
  ADOPT_DRAFT_TOOL_DESCRIPTIONS,
  ADOPT_DRAFT_TOOL_INPUT_SCHEMAS,
  ADOPT_DRAFT_TOOL_NAMES,
  ADOPT_DRAFT_TOOL_OPERATIONS,
} from './tools/adopt-write-schemas.js';
import {
  PLAN_WRITE_TOOL_DESCRIPTIONS,
  PLAN_WRITE_TOOL_INPUT_SCHEMAS,
  PLAN_WRITE_TOOL_NAMES,
  PLAN_WRITE_TOOL_OPERATIONS,
} from './tools/plan-write-schemas.js';

/** 非路由声明的门禁理由（与路由写声明同口径；契约扩展随 openapi 评审）。 */
export const NON_ROUTE_DECLARATION_REASONS = Object.freeze({
  write: '写提案能力：仅生成待审批提案，审批与执行只认管理员执行端点',
  delete: '删除提案能力：仅生成待审批提案，执行前保留脱敏快照，需二次确认',
  read: '只读能力：进程内只读投影（触发器列表）；默认停用 + 指定角色',
  readOutput: '只读能力：进程内只读投影（产出列表）；默认停用 + 指定角色',
}) as Readonly<Record<'write' | 'delete' | 'read' | 'readOutput', string>>;

export interface NonRouteDeclarationInput {
  operationId: string;
  method: string;
  path: string;
  ai: Record<string, unknown>;
  aiReason: string;
}

export interface WriteToolIdentity {
  method: 'POST' | 'PUT' | 'DELETE';
  path: string;
  operationId: string;
  risk: 'write' | 'delete';
  elevated: boolean;
  source: 'tool';
}

export interface NonRouteDeclaredCapability {
  toolName: string;
  operationId: string;
  method: string;
  path: string;
  description: string;
  inputSchemaJson: string;
  risk: 'read' | 'write' | 'delete';
  elevated: boolean;
  schemaHash: string;
  source: 'tool';
}

export interface DeclaredIdentity {
  operationId: string;
  method: string;
  path: string;
  risk: 'read' | 'write' | 'delete';
  elevated: boolean;
}

interface WriteGroup {
  names: readonly string[];
  operations: Record<string, unknown>;
  descriptions: Record<string, string>;
  inputSchemas: Record<string, unknown>;
}

function toRecord<T>(value: object): Record<string, T> {
  return value as unknown as Record<string, T>;
}

function writeGroup(
  names: readonly string[],
  operations: object,
  descriptions: object,
  inputSchemas: object,
): WriteGroup {
  return {
    names,
    operations: toRecord<unknown>(operations),
    descriptions: toRecord<string>(descriptions),
    inputSchemas: toRecord<unknown>(inputSchemas),
  };
}

const WRITE_GROUPS: readonly WriteGroup[] = [
  writeGroup(
    TRIGGER_WRITE_TOOL_NAMES,
    TRIGGER_WRITE_TOOL_OPERATIONS,
    TRIGGER_WRITE_TOOL_DESCRIPTIONS,
    TRIGGER_WRITE_TOOL_INPUT_SCHEMAS,
  ),
  writeGroup(
    OUTPUT_WRITE_TOOL_NAMES,
    OUTPUT_WRITE_TOOL_OPERATIONS,
    OUTPUT_WRITE_TOOL_DESCRIPTIONS,
    OUTPUT_WRITE_TOOL_INPUT_SCHEMAS,
  ),
  writeGroup(
    CONFIG_WRITE_TOOL_NAMES,
    CONFIG_WRITE_TOOL_OPERATIONS,
    CONFIG_WRITE_TOOL_DESCRIPTIONS,
    CONFIG_WRITE_TOOL_INPUT_SCHEMAS,
  ),
  writeGroup(
    BUDGET_WRITE_TOOL_NAMES,
    BUDGET_WRITE_TOOL_OPERATIONS,
    BUDGET_WRITE_TOOL_DESCRIPTIONS,
    BUDGET_WRITE_TOOL_INPUT_SCHEMAS,
  ),
  writeGroup(
    TVBOX_WRITE_TOOL_NAMES,
    TVBOX_WRITE_TOOL_OPERATIONS,
    TVBOX_WRITE_TOOL_DESCRIPTIONS,
    TVBOX_WRITE_TOOL_INPUT_SCHEMAS,
  ),
  writeGroup(
    ADOPT_DRAFT_TOOL_NAMES,
    ADOPT_DRAFT_TOOL_OPERATIONS,
    ADOPT_DRAFT_TOOL_DESCRIPTIONS,
    ADOPT_DRAFT_TOOL_INPUT_SCHEMAS,
  ),
  writeGroup(
    PLAN_WRITE_TOOL_NAMES,
    PLAN_WRITE_TOOL_OPERATIONS,
    PLAN_WRITE_TOOL_DESCRIPTIONS,
    PLAN_WRITE_TOOL_INPUT_SCHEMAS,
  ),
];

function writeInput(
  tool: string,
  identity: WriteToolIdentity,
  description: string,
  inputSchema: Record<string, unknown>,
): NonRouteDeclarationInput {
  return {
    operationId: identity.operationId,
    method: identity.method,
    path: identity.path,
    ai: {
      tool,
      description,
      risk: identity.risk,
      ...(identity.elevated ? { elevated: true } : {}),
      inputSchema,
    },
    aiReason: NON_ROUTE_DECLARATION_REASONS[identity.risk],
  };
}

function writeDeclaration(
  tool: string,
  identity: WriteToolIdentity,
  description: string,
  inputSchema: Record<string, unknown>,
): AiCapabilityDeclaration {
  const elevated = identity.risk === 'write' && identity.elevated === true;
  return {
    tool,
    description,
    risk: identity.risk,
    ...(elevated ? { elevated: true } : {}),
    inputSchema,
  };
}

export function nonRouteWriteInputs(): NonRouteDeclarationInput[] {
  const inputs: NonRouteDeclarationInput[] = [];
  for (const group of WRITE_GROUPS) {
    for (const tool of group.names) {
      const identity = group.operations[tool] as WriteToolIdentity;
      const schema = group.inputSchemas[tool] as Record<string, unknown>;
      inputs.push(writeInput(tool, identity, group.descriptions[tool], schema));
    }
  }
  return inputs;
}

export function declaredCapabilityOf(
  tool: string,
  identity: DeclaredIdentity,
  declaration: AiCapabilityDeclaration,
): NonRouteDeclaredCapability {
  return {
    toolName: tool,
    operationId: identity.operationId,
    method: identity.method,
    path: identity.path,
    description: declaration.description,
    inputSchemaJson: JSON.stringify(declaration.inputSchema ?? {}),
    risk: identity.risk,
    elevated: identity.elevated,
    schemaHash: capabilitySchemaHash(declaration),
    source: 'tool',
  };
}

export function nonRouteWriteDeclaredRows(): NonRouteDeclaredCapability[] {
  const rows: NonRouteDeclaredCapability[] = [];
  for (const group of WRITE_GROUPS) {
    for (const tool of group.names) {
      const identity = group.operations[tool] as WriteToolIdentity;
      const schema = group.inputSchemas[tool] as Record<string, unknown>;
      const declaration = writeDeclaration(tool, identity, group.descriptions[tool], schema);
      rows.push(declaredCapabilityOf(tool, identity, declaration));
    }
  }
  return rows;
}
