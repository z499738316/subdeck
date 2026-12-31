/*
 * 外部 MCP 工具严格只读判定（Phase 4 批 7 / F9，R-3 / D-06）：
 * 唯一事实来源——可授权 / 可调用充要条件：annotations 为对象 ∧ readOnlyHint === true
 * ∧ destructiveHint !== true（严格布尔语义；缺失或非布尔 readOnlyHint 视为未声明；
 * 仅严格 true 的 destructiveHint 视为破坏声明，字符串 "true" 不视为破坏但 readOnly 仍须 true）。
 * 前端 web/src/components/mcp/tools-readonly.ts 的权威分支使用同一真值表（构建期无法跨根
 * 引用，由前后端单测锁定同一组样例）。
 */

export interface StrictReadonlyResult {
  readonly: boolean;
  readOnlyHint: boolean;
  destructiveHint: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 严格只读判定（唯一事实来源；不依赖工具名称推断）。 */
export function isStrictReadonlyAnnotations(annotations: unknown): boolean {
  if (!isRecord(annotations)) return false;
  return annotations.readOnlyHint === true && annotations.destructiveHint !== true;
}

/** 供指纹与判定共用的归一化严格布尔注解值（缺失/非布尔按 false 归一）。 */
export function strictAnnotationBooleans(annotations: unknown): {
  readOnlyHint: boolean;
  destructiveHint: boolean;
} {
  const source = isRecord(annotations) ? annotations : {};
  return {
    readOnlyHint: source.readOnlyHint === true,
    destructiveHint: source.destructiveHint === true,
  };
}
