import type { CSSProperties } from 'react';

/** 卡片入场序号（--sd-i），与 sd-list-enter 动效配套。 */
export function cardEntryStyle(index: number): CSSProperties {
  return { '--sd-i': index } as CSSProperties;
}
