/*
 * 非路由能力声明的校验输入派生（Phase 2 批 1，N1）：从集中常量
 * tools/trigger-write-schemas.ts 构造 collectNonRouteCapabilityViolations 的输入
 * （与路由声明共用同一规则函数）。本模块是纯常量派生：不 import db / http / infra /
 * 环境——契约生成器（scripts/contract/generate.ts）、启动校验（composition）与
 * npm test 的等价断言三处共用同一实现（T1-01 的单一规则与单一来源）。
 */
import { capabilitySchemaHash } from './registry.js';
import { TOOL_INPUT_SCHEMAS } from './tools/schemas.js';
import {
  NON_ROUTE_TRIGGER_PATH_PREFIX,
  TRIGGER_WRITE_TOOL_DESCRIPTIONS,
  TRIGGER_WRITE_TOOL_INPUT_SCHEMAS,
  TRIGGER_WRITE_TOOL_NAMES,
  TRIGGER_WRITE_TOOL_OPERATIONS,
} from './tools/trigger-write-schemas.js';
import type { AiCapabilityDeclaration } from './declaration-rules.js';

/** 非路由声明的门禁理由（与路由写声明同口径；契约扩展随 openapi 评审）。 */
export const NON_ROUTE_DECLARATION_REASONS = Object.freeze({
  write: '写提案能力：仅生成待审批提案，审批与执行只认管理员执行端点',
  delete: '删除提案能力：仅生成待审批提案，执行前保留脱敏快照，需二次确认',
  read: '只读能力：进程内只读投影（批次 3 list_triggers）；默认停用 + 指定角色（T-L-01）',
}) as Readonly<Record<'write' | 'delete' | 'read', string>>;

export interface NonRouteDeclarationInput {
  operationId: string;
  method: string;
  path: string;
  ai: Record<string, unknown>;
  aiReason: string;
}

/**
 * 只读列表能力 list_triggers（批次 3，N2 / T-L-01/02）：非路由只读特例。
 * 投影不含提示词模板 / 投递 / 去重 / 过滤（只读列表投影，与抽屉同口径脱敏）；零新增
 * HTTP 路由（source='tool' 使其被无人值守自动排除——dispatcher isExcludedForTriggerRun）。
 * 默认停用 + 无角色可达：由管理员显式开启并指定角色（registry.ts 首落库特例）。
 */
const LIST_TRIGGERS_DECLARATION: AiCapabilityDeclaration = {
  tool: 'list_triggers',
  description:
    '列出触发器清单（编号、名称、类型、时间表达式或事件键、启停状态与最近触发时间）；按名称定位触发器用，不含提示词模板与投递配置',
  risk: 'read',
  // 与 tools/schemas.ts 的 TOOL_INPUT_SCHEMAS.list_triggers 同一常量（深度相等断言）。
  inputSchema: TOOL_INPUT_SCHEMAS.list_triggers,
};

/** list_triggers 的非路由声明输入（read 特例；伪方法 PUT 不参与方法-风险映射校验特判）。 */
const LIST_TRIGGERS_NON_ROUTE_INPUT: NonRouteDeclarationInput = {
  operationId: 'aiWorkbenchToolTriggerList',
  method: 'PUT',
  path: `${NON_ROUTE_TRIGGER_PATH_PREFIX}list`,
  ai: {
    tool: LIST_TRIGGERS_DECLARATION.tool,
    description: LIST_TRIGGERS_DECLARATION.description,
    risk: LIST_TRIGGERS_DECLARATION.risk,
    inputSchema: LIST_TRIGGERS_DECLARATION.inputSchema,
  },
  aiReason: NON_ROUTE_DECLARATION_REASONS.read,
};

/** 非路由声明输入（门禁扩展 / 启动校验 / 等价断言共用）。 */
export function nonRouteCapabilityInputs(): NonRouteDeclarationInput[] {
  return [
    ...TRIGGER_WRITE_TOOL_NAMES.map((tool) => {
      const identity = TRIGGER_WRITE_TOOL_OPERATIONS[tool];
      const declaration: AiCapabilityDeclaration = {
        tool,
        description: TRIGGER_WRITE_TOOL_DESCRIPTIONS[tool],
        risk: identity.risk,
        inputSchema: TRIGGER_WRITE_TOOL_INPUT_SCHEMAS[tool],
      };
      return {
        operationId: identity.operationId,
        method: identity.method,
        path: identity.path,
        ai: {
          tool,
          description: declaration.description,
          risk: declaration.risk,
          ...(identity.elevated ? { elevated: true } : {}),
          inputSchema: TRIGGER_WRITE_TOOL_INPUT_SCHEMAS[tool],
        },
        aiReason: NON_ROUTE_DECLARATION_REASONS[identity.risk],
      } satisfies NonRouteDeclarationInput;
    }),
    LIST_TRIGGERS_NON_ROUTE_INPUT,
  ];
}

/** list_triggers → 能力表落库派生列（risk='read'；默认停用由 registry 特例决定）。 */
export function listTriggersDeclaredCapability(): {
  toolName: string;
  operationId: string;
  method: string;
  path: string;
  description: string;
  inputSchemaJson: string;
  risk: 'read';
  elevated: false;
  schemaHash: string;
  source: 'tool';
} {
  const schemaJson = JSON.stringify(LIST_TRIGGERS_DECLARATION.inputSchema ?? {});
  return {
    toolName: LIST_TRIGGERS_DECLARATION.tool,
    operationId: LIST_TRIGGERS_NON_ROUTE_INPUT.operationId,
    method: LIST_TRIGGERS_NON_ROUTE_INPUT.method,
    path: LIST_TRIGGERS_NON_ROUTE_INPUT.path,
    description: LIST_TRIGGERS_DECLARATION.description,
    inputSchemaJson: schemaJson,
    risk: 'read',
    elevated: false,
    schemaHash: capabilitySchemaHash(LIST_TRIGGERS_DECLARATION),
    source: 'tool',
  };
}

/** 非路由声明 → 能力表落库派生列（composition 装配用；schema_hash 同一口径）。 */
export function nonRouteDeclaredCapabilities(): Array<{
  toolName: string;
  operationId: string;
  method: string;
  path: string;
  description: string;
  inputSchemaJson: string;
  risk: 'write' | 'delete';
  elevated: boolean;
  schemaHash: string;
  source: 'tool';
}> {
  return TRIGGER_WRITE_TOOL_NAMES.map((tool) => {
    const identity = TRIGGER_WRITE_TOOL_OPERATIONS[tool];
    const declaration: AiCapabilityDeclaration = {
      tool,
      description: TRIGGER_WRITE_TOOL_DESCRIPTIONS[tool],
      risk: identity.risk,
      inputSchema: TRIGGER_WRITE_TOOL_INPUT_SCHEMAS[tool],
    };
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
      source: identity.source,
    };
  });
}
