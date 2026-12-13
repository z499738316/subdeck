import { toolError } from './tools/fetch.js';

/** 领域包规范化后的记录视图（模板项按对象拷贝暴露，其余字段原样保留）。 */
type DomainPack = {
  kind: string;
  label: string;
  description: string;
  validate: (value: unknown) => unknown;
  test: (args: unknown) => unknown;
  templates: ReadonlyArray<Record<string, unknown>>;
};

/** 注册入参视图：字段来自工具调用方，读取前保留 unknown。 */
type DomainPackInput = {
  kind?: unknown;
  label?: unknown;
  description?: unknown;
  validate?: unknown;
  test?: unknown;
  templates?: unknown;
};

const DOMAIN_PACKS = new Map<string, DomainPack>();

function normalizeDomainPack(pack: unknown) {
  const item = (pack && typeof pack === 'object' ? pack : {}) as DomainPackInput;
  const kind = String(item.kind || '').trim();
  const label = String(item.label || '').trim();
  if (!kind) throw new Error('领域包缺少 kind');
  if (!label) throw new Error(`领域包 ${kind} 缺少 label`);
  if (typeof item.validate !== 'function') throw new Error(`领域包 ${kind} 缺少 validate`);
  if (typeof item.test !== 'function') throw new Error(`领域包 ${kind} 缺少 test`);
  if (!Array.isArray(item.templates)) throw new Error(`领域包 ${kind} 缺少 templates 数组`);
  // 边界：typeof 守卫已确认可调用；形参/返回由领域包自身契约承担（base 同样直接调用）。
  const validate = item.validate as (value: unknown) => unknown;
  const test = item.test as (args: unknown) => unknown;
  return Object.freeze({
    kind,
    label,
    description: String(item.description || ''),
    validate,
    test,
    templates: Object.freeze(item.templates.slice()),
  });
}

export function registerDomainPack(pack: unknown) {
  const normalized = normalizeDomainPack(pack);
  if (DOMAIN_PACKS.has(normalized.kind)) {
    throw new Error(`领域包 ${normalized.kind} 已注册`);
  }
  DOMAIN_PACKS.set(normalized.kind, normalized);
  return normalized;
}

export function getDomainPack(kind: unknown) {
  return DOMAIN_PACKS.get(String(kind || '').trim()) || null;
}

export function listDomainPacks() {
  return [...DOMAIN_PACKS.values()].map((pack) => ({
    kind: pack.kind,
    label: pack.label,
    description: pack.description,
    templates: pack.templates.map((template) => ({ ...template })),
  }));
}

export async function runDomainPackTest(kind: unknown, args: unknown = {}) {
  const pack = getDomainPack(kind);
  if (!pack) return toolError('unsupported_kind', `不支持的领域类型：${kind || '空'}`);
  return pack.test(args);
}
