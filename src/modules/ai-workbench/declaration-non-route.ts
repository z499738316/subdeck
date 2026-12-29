/*
 * 非路由能力声明的校验输入派生（Phase 2 批 1，N1；Phase 3 批 1 扩展产出五件）：
 * 从集中常量 tools/trigger-write-schemas.ts / tools/output-write-schemas.ts /
 * tools/schemas.ts 构造 collectNonRouteCapabilityViolations 的输入（与路由声明共用同一
 * 规则函数）。本模块是纯常量派生：不 import db / http / infra / 环境——契约生成器
 * （scripts/contract/generate.ts）、启动校验（composition）与 npm test 的等价断言三处
 * 共用同一实现（T1-01 的单一规则与单一来源）。
 */
import { capabilitySchemaHash } from './registry.js';
import { TOOL_DESCRIPTIONS, TOOL_INPUT_SCHEMAS } from './tools/schemas.js';
import {
  NON_ROUTE_TRIGGER_PATH_PREFIX,
  TRIGGER_WRITE_TOOL_DESCRIPTIONS,
  TRIGGER_WRITE_TOOL_INPUT_SCHEMAS,
  TRIGGER_WRITE_TOOL_NAMES,
  TRIGGER_WRITE_TOOL_OPERATIONS,
} from './tools/trigger-write-schemas.js';
import {
  NON_ROUTE_OUTPUT_PATH_PREFIX,
  OUTPUT_WRITE_TOOL_DESCRIPTIONS,
  OUTPUT_WRITE_TOOL_INPUT_SCHEMAS,
  OUTPUT_WRITE_TOOL_NAMES,
  OUTPUT_WRITE_TOOL_OPERATIONS,
} from './tools/output-write-schemas.js';
import type { AiCapabilityDeclaration } from './declaration-rules.js';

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

interface WriteToolIdentity {
  method: 'POST' | 'PUT' | 'DELETE';
  path: string;
  operationId: string;
  risk: 'write' | 'delete';
  elevated: boolean;
  source: 'tool';
}

interface ReadonlyListDeclarationEntry {
  declaration: AiCapabilityDeclaration;
  operationId: string;
  method: 'PUT';
  path: string;
  reasonKey: 'read' | 'readOutput';
}

/**
 * 非路由只读特例集合（`{ list_triggers, list_outputs }`，与 schemas.ts:isReadonlyListTool
 * 同一集合语义）：投影不含正文 / 投递 / 凭据；零新增 HTTP 路由（source='tool' 使其被
 * 无人值守自动排除）；默认停用 + 无角色可达由管理员显式开启并指定角色（registry.ts 特例）。
 */
const READONLY_LIST_DECLARATIONS: readonly Readonly<ReadonlyListDeclarationEntry>[] = Object.freeze(
  [
    {
      declaration: {
        tool: 'list_triggers',
        description: TOOL_DESCRIPTIONS.list_triggers,
        risk: 'read',
        // 与 tools/schemas.ts 的 TOOL_INPUT_SCHEMAS.list_triggers 同一常量（深度相等断言）。
        inputSchema: TOOL_INPUT_SCHEMAS.list_triggers,
      },
      operationId: 'aiWorkbenchToolTriggerList',
      method: 'PUT',
      path: `${NON_ROUTE_TRIGGER_PATH_PREFIX}list`,
      reasonKey: 'read',
    },
    {
      declaration: {
        tool: 'list_outputs',
        description: TOOL_DESCRIPTIONS.list_outputs,
        risk: 'read',
        // 与 tools/schemas.ts 的 TOOL_INPUT_SCHEMAS.list_outputs 同一常量（深度相等断言）。
        inputSchema: TOOL_INPUT_SCHEMAS.list_outputs,
      },
      operationId: 'aiWorkbenchToolOutputList',
      method: 'PUT',
      path: `${NON_ROUTE_OUTPUT_PATH_PREFIX}list`,
      reasonKey: 'readOutput',
    },
  ],
);

function writeDeclaration(
  tool: string,
  identity: WriteToolIdentity,
  description: string,
  inputSchema: Record<string, unknown>,
): AiCapabilityDeclaration {
  // S1 修复（Phase 3 批 2）：elevated 进入声明对象（能力哈希五项派生字段之一）与落库派生，
  // 使生产 capabilitySchemaHash 与测试冻结表口径一致（elevated 仅 write 可标，delete 恒 false）。
  const elevated = identity.risk === 'write' && identity.elevated === true;
  return {
    tool,
    description,
    risk: identity.risk,
    ...(elevated ? { elevated: true } : {}),
    inputSchema,
  };
}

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

function readonlyInput(entry: ReadonlyListDeclarationEntry): NonRouteDeclarationInput {
  return {
    operationId: entry.operationId,
    method: entry.method,
    path: entry.path,
    ai: {
      tool: entry.declaration.tool,
      description: entry.declaration.description,
      risk: entry.declaration.risk,
      inputSchema: entry.declaration.inputSchema,
    },
    aiReason: NON_ROUTE_DECLARATION_REASONS[entry.reasonKey],
  };
}

/** 非路由声明输入（门禁扩展 / 启动校验 / 等价断言共用）。 */
export function nonRouteCapabilityInputs(): NonRouteDeclarationInput[] {
  const inputs: NonRouteDeclarationInput[] = [];
  for (const tool of TRIGGER_WRITE_TOOL_NAMES) {
    inputs.push(
      writeInput(
        tool,
        TRIGGER_WRITE_TOOL_OPERATIONS[tool],
        TRIGGER_WRITE_TOOL_DESCRIPTIONS[tool],
        TRIGGER_WRITE_TOOL_INPUT_SCHEMAS[tool],
      ),
    );
  }
  for (const tool of OUTPUT_WRITE_TOOL_NAMES) {
    inputs.push(
      writeInput(
        tool,
        OUTPUT_WRITE_TOOL_OPERATIONS[tool],
        OUTPUT_WRITE_TOOL_DESCRIPTIONS[tool],
        OUTPUT_WRITE_TOOL_INPUT_SCHEMAS[tool],
      ),
    );
  }
  for (const entry of READONLY_LIST_DECLARATIONS) inputs.push(readonlyInput(entry));
  return inputs;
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

interface DeclaredIdentity {
  operationId: string;
  method: string;
  path: string;
  risk: 'read' | 'write' | 'delete';
  elevated: boolean;
}

function declaredOf(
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

/** 非路由声明 → 能力表落库派生列（composition 装配用；schema_hash 同一口径）。
 * 写 / 删除四件 + 触发器五件 + 只读特例集合（list_triggers / list_outputs）共 11 条。 */
export function nonRouteDeclaredCapabilities(): NonRouteDeclaredCapability[] {
  const rows: NonRouteDeclaredCapability[] = [];
  for (const tool of TRIGGER_WRITE_TOOL_NAMES) {
    rows.push(
      declaredOf(
        tool,
        TRIGGER_WRITE_TOOL_OPERATIONS[tool],
        writeDeclaration(
          tool,
          TRIGGER_WRITE_TOOL_OPERATIONS[tool],
          TRIGGER_WRITE_TOOL_DESCRIPTIONS[tool],
          TRIGGER_WRITE_TOOL_INPUT_SCHEMAS[tool],
        ),
      ),
    );
  }
  for (const tool of OUTPUT_WRITE_TOOL_NAMES) {
    rows.push(
      declaredOf(
        tool,
        OUTPUT_WRITE_TOOL_OPERATIONS[tool],
        writeDeclaration(
          tool,
          OUTPUT_WRITE_TOOL_OPERATIONS[tool],
          OUTPUT_WRITE_TOOL_DESCRIPTIONS[tool],
          OUTPUT_WRITE_TOOL_INPUT_SCHEMAS[tool],
        ),
      ),
    );
  }
  for (const entry of READONLY_LIST_DECLARATIONS) {
    rows.push(
      declaredOf(
        entry.declaration.tool,
        {
          operationId: entry.operationId,
          method: entry.method,
          path: entry.path,
          risk: 'read',
          elevated: false,
        },
        entry.declaration,
      ),
    );
  }
  return rows;
}
