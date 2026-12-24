/*
 * 订阅节点测速：节点显示名归一化（security-threats T5）。
 * 落库前唯一入口；触发与重测共用。去除 C0/DEL/Cf（零宽、双向控制符）、trim、限长；
 * 空名给固定占位。不新增其他清洗规则。
 */

export const NODE_NAME_MAX = 200;
export const NODE_NAME_PLACEHOLDER = '未命名节点';

/**
 * 控制字符集合：C0（U+0000–U+001F）、DEL（U+007F）、Cf（U+00AD、U+061C、U+180E、
 * U+200B–200F、U+202A–202E、U+2060–2064、U+2066–206F、U+FEFF）。
 * 用码点区间表而非正则字面量：语义清晰且不触发 no-control-regex。
 */
const CONTROL_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00, 0x1f],
  [0x7f, 0x7f],
  [0xad, 0xad],
  [0x61c, 0x61c],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x206f],
  [0xfeff, 0xfeff],
];

function isControlChar(code: number): boolean {
  return CONTROL_RANGES.some(([low, high]) => code >= low && code <= high);
}

/** 落库前归一化显示名：去控制字符、trim、限长；空值给固定占位。 */
export function normalizeNodeName(value: unknown): string {
  const cleaned = String(value ?? '')
    .replace(/[\s\S]/gu, (char) => (isControlChar(char.codePointAt(0) ?? 0) ? '' : char))
    .trim()
    .slice(0, NODE_NAME_MAX);
  return cleaned || NODE_NAME_PLACEHOLDER;
}
