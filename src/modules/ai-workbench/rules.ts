/*
 * AI 工作台能力声明规则（Phase 1 批次 1）——唯一规则实现（安全 prep T2-01）。
 *
 * 事实来源是路由 `config.ai` / `config.aiReason`；契约 registry 条目携带同一份
 * 声明（`ai` / `aiReason` 字段）并由 generate.ts 写成 OpenAPI `x-ai` / `x-ai-reason`，
 * 两侧一致性由等价性测试与启动期全量校验兜底，本模块是两侧共用的纯函数：
 * - `collectAiExposureViolations`：门禁（scripts/contract/check.ts）对 openapi 操作执行；
 * - `validateRouteManifestAiExposure`：启动校验（composition）对路由清单全量执行，
 *   任一违规即启动失败（fail-closed，不静默跳过、不降级）。
 *
 * 本模块不 import Fastify/db/http/环境；PAT 名单直接 import auth/pat/policy 的导出
 * （形状归一与 PAT 策略同法，不另抄一份，安全 prep T2-03）。
 */

// 内容卫生规则的再导出：门禁/测试/启动校验统一从本模块引用（唯一实现入口）。
export {
  AI_REASON_MAX_LENGTH,
  ALLOWED_SCHEMA_PROPERTIES,
  forbiddenSchemaPropertyName,
  validateAiReason,
  validateInputSchema,
} from './schema-rules.js';

/** 工作台接口前缀（命名冻结：Q1 结论）。 */
export const AI_WORKBENCH_PATH_PREFIX = '/api/v1/ai-workbench';

/** 管理接口前缀：AI 暴露声明的强制范围。 */
export const API_V1_PREFIX = '/api/v1/';

export { AI_TOOL_NAME_PATTERN, AI_CAPABILITY_RISKS } from './declaration-constants.js';
export {
  openApiPathShape,
  firstSegment,
  pathWithoutApiPrefix,
  SENSITIVE_FIRST_SEGMENTS,
  SENSITIVE_PATH_SUBSTRINGS,
  CREDENTIAL_WRITING_OPERATIONS,
  descriptionAddressPattern,
  stripRouteConstraints,
  isPatRestrictedShape,
  sensitiveSegmentOf,
  sensitiveSubstringOf,
  isCredentialWritingOperation,
  unknownDeclarationKeys,
  validateNonRouteCapabilityEntry,
} from './declaration-rules.js';
import { validateAiReason } from './schema-rules.js';
import { AI_TOOL_NAME_PATTERN } from './declaration-constants.js';
import {
  openApiPathShape as _openApiPathShape,
  isAiWorkbenchCapabilityException,
  isPatRestrictedShape,
  sensitiveSegmentOf,
  sensitiveSubstringOf,
  isCredentialWritingOperation,
  validateCapabilityDeclaration,
  validateNonRouteCapabilityEntry,
  stripRouteConstraints,
  trimLengthOf as trimLength,
  violationOf as violation,
  isPlainObjectOf as isPlainObject,
  type AiCapabilityDeclaration,
  type AiCapabilityRisk,
  type AiExposureOperation,
  type AiManifestEntry,
  type NonRouteCapabilityInput,
  type OperationIdResolver,
} from './declaration-rules.js';
void _openApiPathShape;
export type {
  AiCapabilityDeclaration,
  AiCapabilityRisk,
  AiExposureOperation,
  AiManifestEntry,
  NonRouteCapabilityInput,
  OperationIdResolver,
} from './declaration-rules.js';

/**
 * 单操作 AI 暴露规则（A1–A10 + 安全 prep 补充规则）。
 * 只依据 `ai` / `aiReason` / `method` / `path` 判定；auth/external/多方法等
 * 路由形态检查由 `validateRouteManifestAiExposure` 补充（门禁侧 registry 无此信息）。
 * 非管理前缀（/api/v1 之外）不强制声明，但一旦携带 config.ai 即违规（T1-04，不静默跳过）。
 */
export function validateAiExposureOperation(operation: AiExposureOperation): string[] {
  const { method, path, ai } = operation;
  if (!path.startsWith(API_V1_PREFIX)) {
    if (ai === undefined) return [];
    return [
      violation(
        method,
        path,
        '非 /api/v1 前缀路由不得携带 config.ai 声明（AI 暴露声明只适用于 /api/v1 操作）',
      ),
    ];
  }
  const errors: string[] = [];
  const push = (message: string): void => {
    errors.push(violation(method, path, message));
  };

  if (ai === undefined) {
    push('缺少 AI 暴露声明，须设置 config.ai（声明或 false）');
    return errors;
  }
  if (ai === false) {
    if (trimLength(operation.aiReason) < 8) {
      push('config.ai 为 false 但未写 aiReason，或理由少于 8 字');
    }
    for (const message of validateAiReason(operation.aiReason)) push(message);
    return errors;
  }
  if (!isPlainObject(ai) || Object.keys(ai).length === 0) {
    push('config.ai 只接受严格布尔 false 或非空声明对象');
    return errors;
  }

  validateCapabilityDeclaration(ai as Record<string, unknown>, method, path, push);
  // 批次 3 助理裁决 2 + Phase 3 批 2：工作台前缀只读能力例外（逐条精确三元组，见声明例外常量）。
  // 加固：例外只允许 GET + risk=read（防止日后误登记写能力越过敏感面检查）。
  if (isAiWorkbenchCapabilityException(method, path, (ai as Record<string, unknown>).tool)) {
    if (String(method).toUpperCase() !== 'GET' || (ai as Record<string, unknown>).risk !== 'read') {
      push('工作台前缀能力例外只允许 GET + risk=read');
    }
    return errors;
  }
  const segment = sensitiveSegmentOf(path);
  if (segment) {
    push(`首段「${segment}」属敏感面，不得暴露给 AI 工作台`);
  }
  const substring = sensitiveSubstringOf(path);
  if (substring) {
    push(`路径含敏感子串「${substring}」，不得暴露给 AI 工作台`);
  }
  if (isPatRestrictedShape(method, path)) {
    push('该路由在 PAT 策略中属 Cookie-only 或只读拒绝面，不得暴露给 AI 工作台');
  }
  if (isCredentialWritingOperation(method, path)) {
    push('该操作请求体可写凭据（访问令牌），不得暴露给 AI 工作台');
  }
  return errors;
}

/**
 * 集合级检查：逐操作规则 + A4（tool 全局唯一）。
 * 门禁与启动校验都从本函数取结果（单一份实现）。
 */
export type RulesCapabilityDeclaration = AiCapabilityDeclaration;
export type RulesCapabilityRisk = AiCapabilityRisk;

export function collectAiExposureViolations(operations: readonly AiExposureOperation[]): string[] {
  const errors: string[] = [];
  const toolOwners = new Map<string, { method: string; path: string }>();
  for (const operation of operations) {
    errors.push(...validateAiExposureOperation(operation));
    const ai = operation.ai;
    if (isPlainObject(ai) && typeof ai.tool === 'string' && AI_TOOL_NAME_PATTERN.test(ai.tool)) {
      const previous = toolOwners.get(ai.tool);
      if (previous) {
        errors.push(
          violation(
            operation.method,
            operation.path,
            `tool「${ai.tool}」与 ${previous.method} ${previous.path} 重复`,
          ),
        );
      } else {
        toolOwners.set(ai.tool, { method: operation.method, path: operation.path });
      }
    }
  }
  return errors;
}

function configOf(entry: AiManifestEntry): Record<string, unknown> {
  return isPlainObject(entry.config) ? entry.config : {};
}

/**
 * 非路由能力声明的集合级校验（Phase 2 批次 1，N1；T1-01/T1-02）。
 * 门禁（check.ts 对 openapi 文档级扩展）、启动校验与 npm test 的等价断言共用同一函数：
 * - 逐条经 validateNonRouteCapabilityEntry（内部复用路由声明的同一规则函数）；
 * - 集合内 operationId 与 tool 各自无重复；
 * - 跨源不相交：非路由 operationId / tool 与全部路由能力（契约 registry 全部 operationId
 *   与全部路由声明 tool）两两不相交，且 tool 全局唯一（T1-02 防护 1）。
 */
export function collectNonRouteCapabilityViolations(
  entries: readonly NonRouteCapabilityInput[],
  routeCapabilities: readonly { operationId: string; tool: string }[],
): string[] {
  const errors: string[] = [];
  const seenOperations = new Map<string, string>();
  const seenTools = new Map<string, string>();
  const routeOperations = new Set(routeCapabilities.map((item) => item.operationId));
  // tool 对照只收带能力声明的条目（对照集合的 operationId 已覆盖 registry 全量）。
  const routeTools = new Set(
    routeCapabilities.filter((item) => item.tool !== '').map((item) => item.tool),
  );
  for (const entry of entries) {
    errors.push(...validateNonRouteCapabilityEntry(entry));
    const ai = entry.ai;
    const operationId = String(entry.operationId ?? '');
    if (seenOperations.has(operationId)) {
      errors.push(
        violation(
          entry.method,
          entry.path,
          `operationId「${operationId}」与非路由集合内其他条目重复`,
        ),
      );
    } else {
      seenOperations.set(operationId, entry.path);
    }
    if (routeOperations.has(operationId)) {
      errors.push(
        violation(
          entry.method,
          entry.path,
          `operationId「${operationId}」与路由能力冲突（跨源不相交）`,
        ),
      );
    }
    if (isPlainObject(ai) && typeof ai.tool === 'string' && AI_TOOL_NAME_PATTERN.test(ai.tool)) {
      const tool = ai.tool;
      if (seenTools.has(tool)) {
        errors.push(
          violation(entry.method, entry.path, `tool「${tool}」与非路由集合内其他条目重复`),
        );
      } else {
        seenTools.set(tool, entry.path);
      }
      if (routeTools.has(tool)) {
        errors.push(
          violation(entry.method, entry.path, `tool「${tool}」与路由能力重名（跨源不相交）`),
        );
      }
    }
  }
  return errors;
}

function methodsOf(entry: AiManifestEntry): string[] {
  return entry.methods.map((method) => String(method || '').toUpperCase());
}

/**
 * 启动期全量校验（T2-01 第 3 点：门禁被绕过时的最后一道）。
 * 对路由清单全部条目执行同一规则函数：`/api/v1` 非外部路由强制声明；外部采集面
 * （`external: true`）不在契约 registry 内，只检查「不得声明能力」；非 `/api/v1` 路由
 * 不强制声明，但携带 config.ai 即违规（T1-04，不静默跳过）。
 * 违规返回字符串数组（空数组 = 全部通过）。
 */
export function validateRouteManifestAiExposure(
  entries: readonly AiManifestEntry[],
  resolveOperationId: OperationIdResolver,
): string[] {
  const errors: string[] = [];
  const operations: AiExposureOperation[] = [];
  for (const entry of entries) {
    const url = typeof entry.url === 'string' ? entry.url : '';
    const config = configOf(entry);
    const methods = methodsOf(entry);
    const method = methods[0] ?? '';
    const canonicalPath = stripRouteConstraints(url);
    const ai = config.ai;
    if (!url.startsWith(API_V1_PREFIX)) {
      operations.push({ method, path: canonicalPath, ai, aiReason: config.aiReason });
      continue;
    }
    if (config.external === true) {
      if (ai !== undefined) {
        errors.push(
          violation(
            method,
            canonicalPath,
            '外部采集面路由不得携带 config.ai 声明（不参与 AI 暴露契约，写 false 亦无效）',
          ),
        );
      }
      continue;
    }
    if (ai !== undefined && ai !== false && isPlainObject(ai)) {
      if (config.auth === false) {
        errors.push(violation(method, canonicalPath, '公开路由（auth:false）不得声明 AI 能力'));
      }
      if (methods.length > 1) {
        errors.push(violation(method, canonicalPath, '一条声明只能对应单方法路由，请拆分注册'));
      }
    }
    if (isPlainObject(ai) && !resolveOperationId(method, canonicalPath)) {
      errors.push(violation(method, canonicalPath, '路由不在契约 registry 内，能力须对应契约操作'));
    }
    operations.push({ method, path: canonicalPath, ai, aiReason: config.aiReason });
  }
  errors.push(...collectAiExposureViolations(operations));
  return errors;
}
