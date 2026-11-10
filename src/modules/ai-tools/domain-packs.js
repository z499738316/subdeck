import { toolError } from './tools/fetch.js';

const DOMAIN_PACKS = new Map();

function normalizeDomainPack(pack) {
  const item = pack && typeof pack === 'object' ? pack : {};
  const kind = String(item.kind || '').trim();
  const label = String(item.label || '').trim();
  if (!kind) throw new Error('领域包缺少 kind');
  if (!label) throw new Error(`领域包 ${kind} 缺少 label`);
  if (typeof item.validate !== 'function') throw new Error(`领域包 ${kind} 缺少 validate`);
  if (typeof item.test !== 'function') throw new Error(`领域包 ${kind} 缺少 test`);
  if (!Array.isArray(item.templates)) throw new Error(`领域包 ${kind} 缺少 templates 数组`);
  return Object.freeze({
    kind,
    label,
    description: String(item.description || ''),
    validate: item.validate,
    test: item.test,
    templates: Object.freeze(item.templates.slice()),
  });
}

export function registerDomainPack(pack) {
  const normalized = normalizeDomainPack(pack);
  if (DOMAIN_PACKS.has(normalized.kind)) {
    throw new Error(`领域包 ${normalized.kind} 已注册`);
  }
  DOMAIN_PACKS.set(normalized.kind, normalized);
  return normalized;
}

export function getDomainPack(kind) {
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

export async function runDomainPackTest(kind, args = {}) {
  const pack = getDomainPack(kind);
  if (!pack) return toolError('unsupported_kind', `不支持的领域类型：${kind || '空'}`);
  return pack.test(args);
}
