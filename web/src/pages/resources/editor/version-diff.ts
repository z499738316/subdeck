export interface VersionDiffLine {
  type?: 'equal' | 'add' | 'del' | 'gap';
  oldNo?: number | null;
  newNo?: number | null;
  text?: string;
  sensitive?: boolean;
  count?: number;
}

export interface VersionDiffField {
  key?: string;
  label?: string;
  oldValue?: unknown;
  newValue?: unknown;
}

export interface VersionDiffPayload {
  from?: unknown;
  to?: unknown;
  identical?: boolean;
  truncated?: boolean;
  lines?: VersionDiffLine[];
  fields?: VersionDiffField[];
  counts?: { addedLines?: number; removedLines?: number; changedFields?: number };
  redaction?: { applied?: boolean; sensitiveKeys?: string[] };
}

/** 把后端行级 diff 还原成旧/新两段文本，交给 CodeMirror unifiedMergeView。 */
export function diffLineTexts(lines: VersionDiffLine[] | undefined): {
  oldText: string;
  newText: string;
} {
  const oldLines: string[] = [];
  const newLines: string[] = [];
  for (const line of lines || []) {
    if (!line.type) {
      oldLines.push(line.text ?? '');
      newLines.push(line.text ?? '');
      continue;
    }
    if (line.type === 'gap') {
      oldLines.push('…');
      newLines.push('…');
      continue;
    }
    const text = line.text ?? '';
    if (line.type === 'equal') {
      oldLines.push(text);
      newLines.push(text);
    } else if (line.type === 'del') {
      oldLines.push(text);
    } else if (line.type === 'add') {
      newLines.push(text);
    }
  }
  return { oldText: oldLines.join('\n'), newText: newLines.join('\n') };
}

export function hasVisibleDiff(payload: VersionDiffPayload | undefined): boolean {
  if (!payload || payload.identical) return false;
  return Boolean(payload.lines?.some((line) => line.type === 'add' || line.type === 'del'));
}

export function formatFieldValue(value: unknown): string {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'string') return value.length > 240 ? `${value.slice(0, 240)}…` : value;
  try {
    const text = JSON.stringify(value);
    return text.length > 240 ? `${text.slice(0, 240)}…` : text;
  } catch {
    return String(value);
  }
}

export function diffLanguageForFormat(format: string | undefined): 'json' | 'yaml' | 'text' {
  if (format === 'yaml' || format === 'mihomo-yaml') return 'yaml';
  if (format === 'sing-box') return 'json';
  return 'text';
}
