/*
 * 模型映射（对外名）纯函数：去重/计数/摘要/默认名建议/校验/资源内重复检测。
 * 规则（01 §3.2）：trim 后非空、≤200、无控制字符；资源内跨全部模型唯一、区分大小写；
 * 数组内去重。卡片/列表/映射 Tab 共用，避免各自实现。
 */
const CONTROL_CHAR_RE = /\p{Cc}/u;
/** 与 lib/ai-models 的 AI_MODEL_NAME_MAX 一致；此处独立声明避免循环依赖。 */
const MAPPING_NAME_MAX = 200;

/** 原始映射数组归一：trim、去空、去重（区分大小写），保留首次顺序。 */
export function mappingsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const name = typeof item === 'string' ? item.trim() : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** 全部模型的对外名总数。 */
export function mappingCountOf(rows: { mappings: string[] }[]): number {
  if (!Array.isArray(rows)) return 0;
  return rows.reduce((sum, row) => sum + mappingsOf(row?.mappings).length, 0);
}

/** 摘要：最多 max 个用「、」连接，其余 `+N`；空数组返回 ''。 */
export function mappingSummary(mappings: string[], max = 2): string {
  const list = mappingsOf(mappings);
  if (!list.length) return '';
  const shown = list.slice(0, Math.max(0, max));
  const more = Math.max(0, list.length - shown.length);
  return more ? `${shown.join('、')} +${more}` : shown.join('、');
}

/** 默认对外名建议：base 可用则原样，否则 base-2、base-3…（区分大小写）。 */
export function nextAvailableMappingName(base: string, used: Iterable<string>): string {
  const name = String(base ?? '').trim();
  if (!name) return '';
  const usedSet = new Set<string>();
  for (const item of used) {
    const value = String(item ?? '').trim();
    if (value) usedSet.add(value);
  }
  if (!usedSet.has(name)) return name;
  for (let index = 2; index < 100_000; index += 1) {
    const candidate = `${name}-${index}`;
    if (!usedSet.has(candidate)) return candidate;
  }
  return name;
}

/** 单个对外名校验：空/超长/控制字符返回错误文案，合法返回 null。 */
export function validateMappingName(value: string): string | null {
  const name = String(value ?? '').trim();
  if (!name) return '原始模型不能为空';
  if (name.length > MAPPING_NAME_MAX) return `原始模型不能超过 ${MAPPING_NAME_MAX} 字`;
  if (CONTROL_CHAR_RE.test(name)) return '原始模型不能包含换行或控制字符';
  return null;
}

export interface DuplicateMapping {
  index: number;
  j: number;
  name: string;
  firstIndex: number;
  firstJ: number;
}

/**
 * 资源内重复对外名（跨全部模型，trim 后区分大小写；数组内重复同样报告）。
 * 只报告第二次及之后的出现位置，并给出首次出现位置供默认建议/错误提示。
 */
export function findDuplicateMappings(
  models: { model: string; mappings: string[] }[],
): DuplicateMapping[] {
  const firstSeen = new Map<string, { index: number; j: number }>();
  const duplicates: DuplicateMapping[] = [];
  const rows = Array.isArray(models) ? models : [];
  rows.forEach((row, index) => {
    const raw = Array.isArray(row?.mappings) ? row.mappings : [];
    raw.forEach((item, j) => {
      const name = typeof item === 'string' ? item.trim() : '';
      if (!name) return;
      const first = firstSeen.get(name);
      if (!first) {
        firstSeen.set(name, { index, j });
        return;
      }
      duplicates.push({ index, j, name, firstIndex: first.index, firstJ: first.j });
    });
  });
  return duplicates;
}
