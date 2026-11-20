/*
 * S4-14 C1：diff/LCS/保留策略特征测试。
 * 只经 src/versions.js 公共 API 观察，快照仅存短哨兵哈希、结构和计数。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertSnapshotsComplete,
  captureVersionLogs,
  closeVersionsWorld,
  createResource,
  db,
  FIXED_NOW,
  diffPair,
  expectSnapshot,
  resetVersionsWorld,
  dropTrigger,
  failOn,
  safeDiff,
  safeLogSnapshot,
  seedRetention,
  seedPayload,
  versions,
  versionRows,
} from './helpers/s414-versions.js';

function withCleanWorld(t) {
  resetVersionsWorld();
  t.after(resetVersionsWorld);
}

function numbered(prefix, from, to) {
  return Array.from({ length: to - from + 1 }, (_, index) => `${prefix}${from + index}`);
}

function cellLines(count, offset = 0, prefix = 's414-A') {
  return numbered(prefix, offset + 1, offset + count);
}

test.after(() => {
  assertSnapshotsComplete(['d', 'r']);
  closeVersionsWorld();
});

test('D1 空、纯增删、尾换行和 D4 换行归一的行号/计数', (t) => {
  withCleanWorld(t);
  const cases = [
    ['d1/empty-empty', '', ''],
    ['d1/empty-one', '', 's414-A01'],
    ['d1/one-empty', 's414-A01', ''],
    ['d1/same-single', 's414-A01', 's414-A01'],
    ['d1/trailing-one', 's414-A01\n', 's414-A01'],
    ['d1/trailing-double', 's414-A01\n\n', 's414-A01\n'],
    ['d4/crlf', 's414-A01\r\ns414-A02\r\n', 's414-A01\ns414-A02\n'],
    ['d4/cr', 's414-A01\rs414-A02', 's414-A01\ns414-A02'],
    ['d4/content-and-newline', 's414-A01\r\n\r\n', 's414-A02\n\n'],
  ];
  for (const [id, from, to] of cases) {
    const firstPayload = versions.buildVersionPayload({ kind: 'raw', content: from });
    const secondPayload = versions.buildVersionPayload({ kind: 'raw', content: to });
    if (versions.versionPayloadHash(firstPayload) === versions.versionPayloadHash(secondPayload)) {
      const resource = createResource('raw', { content: from });
      const first = versions.recordResourceVersion(resource);
      const secondId = seedPayload(resource, secondPayload, { versionNo: 2 });
      expectSnapshot(
        id,
        safeDiff(versions.diffResourceVersions(resource.id, first.version.id, secondId)),
      );
      continue;
    }
    expectSnapshot(id, safeDiff(diffPair('raw', from, to)));
  }
});

test('D2 插入、删除、替换及删除优先平局', (t) => {
  withCleanWorld(t);
  const cases = [
    ['d2/insert', ['A01', 'A03'], ['A01', 'A02', 'A03']],
    ['d2/delete', ['A01', 'A02', 'A03'], ['A01', 'A03']],
    ['d2/replace', ['A01', 'A02', 'A03'], ['A01', 'A04', 'A03']],
    ['d2/tie', ['A01', 'A02'], ['A03', 'A04']],
  ];
  for (const [id, from, to] of cases) {
    const prefix = (lines) => lines.map((line) => `s414-${line}`).join('\n');
    expectSnapshot(id, safeDiff(diffPair('raw', prefix(from), prefix(to))));
  }
});

test('D3 重复行、公共前后缀与 8/9 行 gap', (t) => {
  withCleanWorld(t);
  const cases = [
    ['d3/repeats', ['A01', 'A02', 'A01', 'A02'], ['A02', 'A01', 'A02', 'A01']],
    ['d3/repeated-tie', ['A01', 'A01', 'A02'], ['A01', 'A02', 'A02']],
    [
      'd3/prefix-suffix',
      [...numbered('s414-P', 1, 4), 's414-A01', ...numbered('s414-S', 1, 4)],
      [...numbered('s414-P', 1, 4), 's414-A02', ...numbered('s414-S', 1, 4)],
    ],
    [
      'd3/run-eight',
      [...numbered('s414-A', 1, 8), 's414-B01'],
      [...numbered('s414-A', 1, 8), 's414-B02'],
    ],
    [
      'd3/run-nine',
      [...numbered('s414-A', 1, 9), 's414-B01'],
      [...numbered('s414-A', 1, 9), 's414-B02'],
    ],
    [
      'd3/middle-gap',
      ['s414-P01', ...numbered('s414-A', 1, 9), 's414-S01'],
      ['s414-P02', ...numbered('s414-A', 1, 9), 's414-S02'],
    ],
  ];
  for (const [id, from, to] of cases) {
    expectSnapshot(id, safeDiff(diffPair('raw', from.join('\n'), to.join('\n'))));
  }
});

test('D5 同 hash 历史版本与归一内容相同均返回空 diff', (t) => {
  withCleanWorld(t);
  const { resource, first, secondId } = recordSameHashPair();
  expectSnapshot('d5/repeated-write-skipped', versions.recordResourceVersion(resource).skipped);
  const diff = versions.diffResourceVersions(resource.id, first.version.id, secondId);
  expectSnapshot('d5/same-hash', safeDiff(diff));
  const normalized = diffPair('raw', 's414-A01\r\n\r\n', 's414-A01\n\n\n');
  expectSnapshot('d5/normalized', safeDiff(normalized));
});

function recordSameHashPair() {
  const resource = createResource('raw', { content: 's414-A01\n' });
  const first = versions.recordResourceVersion(resource, { now: '2026-11-01T00:00:00.000Z' });
  const payload = { v: 1, kind: 'raw', content: 's414-A01\n' };
  const secondId = seedPayload(resource, payload, { versionNo: 2 });
  return { resource, first, secondId };
}

test('D6 行展示脱敏、敏感键变化与留守 buildLineDisplay 接线', (t) => {
  withCleanWorld(t);
  const from = [
    '{"header":{"X-Key":"s414-payload-old"},"url":"https://u:s414-payload@s414.example.test/?token=s414-secret&x=1"}',
    '"token": "s414-secret-old",',
    '"url": "https://s414.example.test/?token=s414-secret&x=1"',
  ].join('\n');
  const to = from
    .replace('s414-payload-old', 's414-payload-new')
    .replace('s414-secret-old', 's414-secret-new');
  const diff = diffPair('raw', from, to);
  for (const line of diff.lines) {
    assert.equal(line.text.includes('s414-payload'), false);
    assert.equal(line.text.includes('s414-secret'), false);
  }
  expectSnapshot('d6/sensitive-lines', safeDiff(diff));
});

test('D9 AI 仅字段 diff 与 rules 混合 diff', (t) => {
  withCleanWorld(t);
  const ai = diffPair(
    'ai_model',
    { ai: aiTestConfig('s414-A01') },
    { ai: aiTestConfig('s414-A02') },
  );
  expectSnapshot('d9/ai-fields', safeDiff(ai));
  const rules = diffPair(
    'rules',
    { content: 's414-A01', behavior: 'classical', format: 'text' },
    { content: 's414-A02', behavior: 'ipcidr', format: 'yaml' },
  );
  expectSnapshot('d9/rules-mixed', safeDiff(rules));
});

function aiTestConfig(tag) {
  return {
    protocol: 'openai',
    endpoints: [{ type: 'chat', path: `/s414/${tag}`, method: 'POST' }],
    modelType: 'chat',
    capabilities: [],
    typeConfig: {},
    limits: {},
    baseUrl: `https://s414.example.test/${tag}`,
    model: tag,
    auth: 'auto',
    thinkingPolicy: 'auto',
    allowPrivate: false,
    pricing: {},
  };
}

test(
  'D7 公共 API 恰好 4,000,000 单元走 DP，超过后保留前后缀并全删全增',
  { timeout: 120_000 },
  (t) => {
    withCleanWorld(t);
    // 剥离 4 行前后缀后，中段为 2000×2000；平移的匹配序列使 DP 与退化路径可见地区分。
    const prefix = numbered('s414-P', 1, 4);
    const suffix = numbered('s414-S', 1, 4);
    const from = [...prefix, ...cellLines(2000), ...suffix];
    const exact = diffPair(
      'raw',
      from.join('\n'),
      [...prefix, ...cellLines(1999, 1), 's414-B01', ...suffix].join('\n'),
    );
    expectSnapshot('d7/exact-cells', safeLargeDiff(exact));
    // 中段全不相似时为 2000×2001，走全删后全增；adds/dels 不受 600 展示上限影响。
    const limited = diffPair(
      'raw',
      from.join('\n'),
      [...prefix, ...cellLines(2001, 2000, 's414-B'), ...suffix].join('\n'),
    );
    expectSnapshot('d7/over-cells-with-affixes', safeLargeDiff(limited));
  },
);

function safeLargeDiff(diff) {
  const lines = diff.lines;
  return {
    identical: diff.identical,
    truncated: diff.truncated,
    counts: diff.counts,
    lineCount: lines.length,
    nonGapCount: lines.filter((line) => line.type !== 'gap').length,
    dpRows: lines.filter((row) => row.type !== 'gap').map(largeSafeLine),
    first: lines.slice(0, 8).map(largeSafeLine),
    last: lines.slice(-8).map(largeSafeLine),
    typeRuns: lines.reduce((runs, line) => {
      if (runs.at(-1)?.type === line.type) runs.at(-1).count += 1;
      else runs.push({ type: line.type, count: 1 });
      return runs;
    }, []),
    redaction: diff.redaction,
  };
}

function largeSafeLine(line) {
  if (line.type === 'gap') return { type: 'gap', count: line.count };
  return { type: line.type, oldNo: line.oldNo, newNo: line.newNo, sensitive: line.sensitive };
}

test('D8 300/301 互异替换精确形成 600/601 展示项，gap 仅标记展示截断', (t) => {
  withCleanWorld(t);
  // 每组替换各有 del/add，无公共前后缀；300/301 个互异替换精确产生 600/601 展示项。
  for (const count of [300, 301, 320]) {
    const from = numbered('s414-A', 1, count);
    const to = numbered('s414-B', 1, count);
    expectSnapshot(
      `d8/replacements-${count}`,
      safeLargeDiff(diffPair('raw', from.join('\n'), to.join('\n'))),
    );
  }
});

test('D10 versions 公共导出名/类型/arity 快照', (t) => {
  withCleanWorld(t);
  const exports = Object.entries(versions)
    .map(([name, value]) => ({
      name,
      type: typeof value,
      arity: typeof value === 'function' ? value.length : null,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  expectSnapshot('d10/exports', exports);
});

test('R1 空、单版本、非法 id 与 R2 数量边界/最新保底', (t) => {
  withCleanWorld(t);
  const empty = createResource();
  expectSnapshot('r1/empty', { removed: versions.cleanupResourceVersions(empty.id), kept: [] });
  seedRetention(empty.id, 1);
  expectSnapshot('r1/single', {
    removed: versions.cleanupResourceVersions(empty.id),
    kept: keptNumbers(empty.id),
  });
  const before = versionRows(empty.id);
  const invalid = [0, -1, 1.5, 'x', ''].map((id) => versions.cleanupResourceVersions(id));
  expectSnapshot('r1/invalid', {
    removed: invalid,
    unchanged: JSON.stringify(before) === JSON.stringify(versionRows(empty.id)),
  });
  for (const total of [1, 2, 3]) {
    const resource = createResource();
    seedRetention(resource.id, total);
    expectSnapshot(`r2/count-one-${total}`, {
      removed: versions.cleanupResourceVersions(resource.id, { count: 1, days: 365 }),
      kept: keptNumbers(resource.id),
    });
    const exact = createResource();
    seedRetention(exact.id, total);
    expectSnapshot(`r2/exact-${total}`, {
      removed: versions.cleanupResourceVersions(exact.id, { count: total, days: 365 }),
      kept: keptNumbers(exact.id),
    });
  }
});

function keptNumbers(resourceId) {
  return versionRows(resourceId).map((row) => Number(row.version_no));
}

test('R3 数量或天数先到者删除；cutoff 两侧稳定边界', (t) => {
  withCleanWorld(t);
  const old = new Date(Date.now() - 4 * 86_400_000).toISOString();
  const fresh = new Date().toISOString();
  const mixed = createResource();
  for (const createdAt of [old, old, fresh, old])
    seedRetention(mixed.id, 1, { start: keptNumbers(mixed.id).length + 1, createdAt });
  expectSnapshot('r3/or-expiry', {
    removed: versions.cleanupResourceVersions(mixed.id, { count: 3, days: 2 }),
    kept: keptNumbers(mixed.id),
  });
  const expired = createResource();
  seedRetention(expired.id, 2, { createdAt: old });
  expectSnapshot('r3/latest-expired', {
    removed: versions.cleanupResourceVersions(expired.id, { count: 50, days: 2 }),
    kept: keptNumbers(expired.id),
  });
  const count = createResource();
  seedRetention(count.id, 4, { createdAt: fresh });
  expectSnapshot('r3/count-first', {
    removed: versions.cleanupResourceVersions(count.id, { count: 2, days: 365 }),
    kept: keptNumbers(count.id),
  });
  const both = createResource();
  seedRetention(both.id, 4, { createdAt: old });
  expectSnapshot('r3/both', {
    removed: versions.cleanupResourceVersions(both.id, { count: 2, days: 2 }),
    kept: keptNumbers(both.id),
  });
  const cutoff = createResource();
  const beforeBoundary = new Date(Date.now() - 86_400_000 + 60_000).toISOString();
  seedRetention(cutoff.id, 2, { createdAt: beforeBoundary });
  expectSnapshot('r3/cutoff-before', {
    removed: versions.cleanupResourceVersions(cutoff.id, { count: 50, days: 1 }),
    kept: keptNumbers(cutoff.id),
  });
  const after = createResource();
  const afterBoundary = new Date(Date.now() - 86_400_000 - 60_000).toISOString();
  seedRetention(after.id, 2, { createdAt: afterBoundary });
  expectSnapshot('r3/cutoff-after', {
    removed: versions.cleanupResourceVersions(after.id, { count: 50, days: 1 }),
    kept: keptNumbers(after.id),
  });
});

test('R4 499/500/501/1001 删除分批，removed 与保留集一致', (t) => {
  withCleanWorld(t);
  for (const removeCount of [499, 500, 501, 1001]) {
    const resource = createResource();
    seedRetention(resource.id, removeCount + 1);
    expectSnapshot(`r4/batch-${removeCount}`, {
      removed: versions.cleanupResourceVersions(resource.id, { count: 1, days: 365 }),
      kept: keptNumbers(resource.id),
    });
  }
});

test('R5 单资源清理失败回滚当前批；全库失败计数后继续', (t) => {
  withCleanWorld(t);
  const partial = createResource();
  seedRetention(partial.id, 502);
  db.exec(`CREATE TRIGGER s414_fail_cleanup BEFORE DELETE ON resource_versions
    WHEN OLD.id IN (SELECT id FROM resource_versions WHERE resource_id = ${partial.id}
      ORDER BY version_no DESC LIMIT 1 OFFSET 500)
    BEGIN SELECT RAISE(ABORT, 's414-payload-trigger-message'); END;`);
  try {
    assert.throws(() => versions.cleanupResourceVersions(partial.id, { count: 1, days: 365 }));
    expectSnapshot('r5/middle-batch', { kept: keptNumbers(partial.id) });
  } finally {
    dropTrigger('s414_fail_cleanup');
  }
  const failed = createResource();
  seedRetention(failed.id, 3);
  const before = versionRows(failed.id);
  const other = createResource();
  seedRetention(other.id, 3);
  captureVersionLogs(t);
  failOn('resource_versions', 'DELETE', 's414_fail_cleanup');
  try {
    assert.throws(
      () => versions.cleanupResourceVersions(failed.id, { count: 1, days: 365 }),
      /s414-payload-trigger-message/,
    );
    expectSnapshot('r5/single-failure', {
      unchanged: JSON.stringify(before) === JSON.stringify(versionRows(failed.id)),
    });
    expectSnapshot('r5/all-failure', {
      result: versions.cleanupAllResourceVersions({ count: 1, days: 365 }),
      failedKept: keptNumbers(failed.id),
      otherKept: keptNumbers(other.id),
    });
    const entries = safeLogSnapshot().filter((entry) =>
      [failed.id, other.id].includes(entry.context.resourceId),
    );
    expectSnapshot('r5/log-shape', {
      entries: entries.map((entry) => ({
        level: entry.level,
        module: entry.module,
        context: {
          resourceId: entry.context.resourceId === failed.id ? 'failed' : 'other',
          action: entry.context.action,
          error: entry.context.error,
        },
        leaked: entry.leaked,
      })),
      messagesAreResourceScoped: entries.every(
        (entry, index) =>
          entry.message.endsWith(`版本清理失败（Error）`) &&
          entry.message.includes(`资源 #${entries[index].context.resourceId}`),
      ),
    });
  } finally {
    dropTrigger('s414_fail_cleanup');
  }
});

test('R6 默认、非法和负数保留参数按 Math.max/Number 回退', (t) => {
  withCleanWorld(t);
  const cases = [
    ['default', {}],
    ['zero', { count: 0, days: 0 }],
    ['negative', { count: -1, days: -1 }],
    ['nan', { count: 'x', days: 'x' }],
    ['count-two', { count: 2, days: 365 }],
  ];
  for (const [id, retention] of cases) {
    const resource = createResource();
    seedRetention(resource.id, 3, {
      createdAt: id === 'zero' ? new Date(Date.now() - 400 * 86_400_000).toISOString() : FIXED_NOW,
    });
    expectSnapshot(`r6/${id}`, {
      removed: versions.cleanupResourceVersions(resource.id, retention),
      kept: keptNumbers(resource.id),
    });
  }
});
