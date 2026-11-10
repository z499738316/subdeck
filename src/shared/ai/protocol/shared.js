import crypto from 'node:crypto';

/** 把 Anthropic system 字段归一为文本；数组只取 text 块。 */
export function systemToText(system) {
  if (typeof system === 'string') return system;
  if (!Array.isArray(system)) return '';
  return system
    .map((block) => {
      if (typeof block === 'string') return block;
      if (block && block.type === 'text') return String(block.text || '');
      return '';
    })
    .filter(Boolean)
    .join('\n\n');
}

export function newMessageId() {
  return `msg_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function newCompletionId() {
  return `chatcmpl-${crypto.randomUUID().replace(/-/g, '')}`;
}
