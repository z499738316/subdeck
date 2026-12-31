/*
 * AI 工作台 Phase 4 批 3 混沌自检 AC-14 ⑦：同一调用链连调 100 次后的数据库连接（`Database`）打开残留数。
 * 仅本文件在动态 import 演练模块前替换 `node:sqlite` 的 Database 构造函数以统计打开 / 关闭次数，
 * 不修改产品代码；`node:sqlite` 模块已静态加载时替换无效（所以不能并入其它测试文件）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

interface DatabaseLike {
  close(): void;
}

interface SqliteModule {
  Database: new (...args: unknown[]) => DatabaseLike;
}

function fakeTargetDb() {
  const aggregate = {
    id: 1,
    name: 'aiwb-p4b3-od-聚合',
    kind: 'substore',
    enabled: 1,
    expires_at: null,
    collection: '',
    config: JSON.stringify({ subscriptions: ['aiwb-p4b3-od-m'] }),
  };
  return {
    prepare(sql: string) {
      return {
        get: (...args: unknown[]) => {
          if (/FROM aggregates\b/i.test(sql)) return aggregate;
          if (/FROM subscription_states\b/i.test(sql)) {
            assert.equal(String(args[0]), 'aiwb-p4b3-od-m');
            return { enabled: 1 };
          }
          if (/subscription_content_cache\b/i.test(sql)) return { n: 1, last_failed: null };
          throw new Error(`未预期 SQL：${sql}`);
        },
        all: () => [],
        run: () => ({ changes: 1, lastInsertRowid: 1 }),
      };
    },
  };
}

test('AC-14 ⑦：订阅演练连调 100 次后打开的数据库连接残留为 0', async () => {
  const sqlite = (
    process as unknown as { getBuiltinModule(name: string): SqliteModule }
  ).getBuiltinModule('node:sqlite');
  const Original = sqlite.Database;
  let opened = 0;
  let closed = 0;
  class Tracked extends Original {
    constructor(...args: unknown[]) {
      super(...args);
      opened += 1;
    }
    override close(): void {
      closed += 1;
      super.close();
    }
  }
  sqlite.Database = Tracked as unknown as SqliteModule['Database'];
  try {
    const { createChaosDrillPorts, runChaosDrillRead } =
      await import('../src/modules/ai-workbench/forensics/chaos-drills.js');
    const ports = createChaosDrillPorts();
    const db = fakeTargetDb();
    for (let index = 0; index < 100; index += 1) {
      const report = await runChaosDrillRead(
        db as never,
        'drill_subscription_fallback',
        { aggregateId: 1 },
        () => Date.UTC(2026, 0, 1),
        ports,
      );
      assert.equal(report.ok, true, `第 ${index + 1} 次演练应通过`);
    }
    assert.ok(opened >= 100, `统计到打开 ${opened} 个内存库`);
    assert.equal(opened - closed, 0, `打开残留数应为 0（打开 ${opened} / 关闭 ${closed}）`);
  } finally {
    sqlite.Database = Original;
  }
});
