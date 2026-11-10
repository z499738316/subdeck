import { describe, expect, it } from 'vitest';
import { initServerForm, type ServerFormState } from './server-model';
import { clearPair, markPairReplacing, withPairRows } from './server-pairs';

function formWithKeys(keys: string[]): ServerFormState {
  return initServerForm({
    id: 5,
    name: 'x',
    slug: 'x',
    builtin: false,
    locked: false,
    transport: 'stdio',
    directPath: '/mcp/s/x',
    directEnabled: false,
    enabled: true,
    allowPrivate: false,
    toolCount: 0,
    tokenCount: 0,
    activeTokenCount: 0,
    expiredTokenCount: 0,
    revokedTokenCount: 0,
    health: { status: 'unknown', lastCheckAt: '', lastError: '' },
    createdAt: '',
    updatedAt: '',
    envKeys: keys,
  });
}

describe('server pair draft', () => {
  it('masks existing keys and keeps values empty in memory', () => {
    const form = formWithKeys(['A', 'B']);
    expect(form.envRows).toEqual([
      { key: 'A', value: '', hasValue: true },
      { key: 'B', value: '', hasValue: true },
    ]);
  });

  it('marking replace clears the mask and records the key', () => {
    const form = markPairReplacing(formWithKeys(['A']), 'env', 'A');
    expect(form.envRows[0].hasValue).toBe(false);
    expect(form.envReplacing).toEqual(['A']);
  });

  it('clearing removes the row and records a remove tombstone', () => {
    const form = clearPair(formWithKeys(['A', 'B']), 'env', 'A');
    expect(form.envRows.map((row) => row.key)).toEqual(['B']);
    expect(form.envRemoved).toEqual(['A']);
  });

  it('removing via row list adds tombstones and re-adding cancels them', () => {
    const removed = withPairRows(formWithKeys(['A', 'B']), 'env', [
      { key: 'B', value: '', hasValue: true },
    ]);
    expect(removed.envRemoved).toEqual(['A']);
    const readded = withPairRows(removed, 'env', [
      { key: 'B', value: '', hasValue: true },
      { key: 'A', value: 'new', hasValue: false },
    ]);
    expect(readded.envRemoved).toEqual([]);
    expect(readded.envRows).toHaveLength(2);
  });

  it('handles header keys independently', () => {
    const form = clearPair(formWithKeys([]), 'headers', 'X');
    expect(form.headerRemoved).toEqual(['X']);
    expect(form.envRemoved).toEqual([]);
  });
});
