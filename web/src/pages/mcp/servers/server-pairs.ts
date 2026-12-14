import type { KeyValueRow } from '@/components/common/key-value-editor';
import type { ServerFormState } from './server-model';

export type PairField = 'env' | 'headers';

function keysOf(form: ServerFormState, field: PairField): string[] {
  return field === 'env' ? form.envKeys : form.headerKeys;
}

function rowsOf(form: ServerFormState, field: PairField): KeyValueRow[] {
  return field === 'env' ? form.envRows : form.headerRows;
}

function removedOf(form: ServerFormState, field: PairField): string[] {
  return field === 'env' ? form.envRemoved : form.headerRemoved;
}

function replacingOf(form: ServerFormState, field: PairField): string[] {
  return field === 'env' ? form.envReplacing : form.headerReplacing;
}

function patch(
  form: ServerFormState,
  field: PairField,
  value: {
    rows?: KeyValueRow[];
    removed?: string[];
    replacing?: string[];
  },
): ServerFormState {
  return field === 'env'
    ? {
        ...form,
        envRows: value.rows ?? form.envRows,
        envRemoved: value.removed ?? form.envRemoved,
        envReplacing: value.replacing ?? form.envReplacing,
      }
    : {
        ...form,
        headerRows: value.rows ?? form.headerRows,
        headerRemoved: value.removed ?? form.headerRemoved,
        headerReplacing: value.replacing ?? form.headerReplacing,
      };
}

/** 行列表变化时同步“已清除”集合：删掉旧键视为清除，重新添加则取消清除。 */
export function withPairRows(
  form: ServerFormState,
  field: PairField,
  rows: KeyValueRow[],
): ServerFormState {
  const originals = keysOf(form, field);
  const removed = new Set(removedOf(form, field));
  const present = new Set(rows.map((row) => row.key));
  for (const key of originals) {
    if (!present.has(key)) removed.add(key);
  }
  for (const row of rows) {
    if (row.key && removed.has(row.key) && (row.value || !originals.includes(row.key))) {
      removed.delete(row.key);
    }
  }
  return patch(form, field, { rows, removed: [...removed] });
}

export function markPairReplacing(
  form: ServerFormState,
  field: PairField,
  key: string,
): ServerFormState {
  const rows = rowsOf(form, field).map((row) =>
    row.key === key ? { ...row, value: '', hasValue: false } : row,
  );
  const replacing = replacingOf(form, field);
  return patch(form, field, {
    rows,
    replacing: replacing.includes(key) ? replacing : [...replacing, key],
  });
}

export function clearPair(form: ServerFormState, field: PairField, key: string): ServerFormState {
  return patch(form, field, {
    rows: rowsOf(form, field).filter((row) => row.key !== key),
    removed: removedOf(form, field).includes(key)
      ? removedOf(form, field)
      : [...removedOf(form, field), key],
    replacing: replacingOf(form, field).filter((item) => item !== key),
  });
}
