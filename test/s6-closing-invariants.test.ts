/**
 * S6-8 收官不变量静态守护（B7 改写）。
 *
 * - 用例 1（B7-AC-02）：`src/*.js` 根文件数为 0（旧门面已删除，不得以改名/新路径回流）；
 * - 用例 2（B7-AC-03）：`src/**` 无 >800 行文件，`.quality/size-exempt.json`
 *   与 `.quality/layer-allowlist.json` 均为 0 条；
 * - 用例 3（B7-AC-02）：spawn `node scripts/check-import-cycles.ts` 复跑导入环检查，
 *   退出 0 且输出「0 个导入环」。
 *
 * 纯静态只读：不启动服务、不 import `src/**`、不联网、不写仓库 `data/`。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC_MAX_LINES = 800;

function lineCount(source: string) {
  return source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
}

function listJsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJsFiles(full));
    else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.ts')))
      out.push(full);
  }
  return out;
}

function assertAiTopLevelScanned(scannedRels: Set<string>) {
  const aiTopLevelTs = fs
    .readdirSync(path.join(ROOT, 'src/shared/ai'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(aiTopLevelTs.length, dirTopTs('src/shared/ai'), 'src/shared/ai 顶层必须 9 个 .ts');
  for (const name of aiTopLevelTs) {
    assert.ok(
      scannedRels.has(`src/shared/ai/${name}`),
      `src/shared/ai/${name} 必须进入 800 行扫描集合`,
    );
  }
}

function assertModules4aScanned(scannedRels: Set<string>) {
  // 批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a/6b/6c/6d/6e/10b/10c/10d/10e/10f/10g/10h：auth 10 + settings 9 + audit-detail 6 + logs 13 + profile 14 + holidays 14 + b4 21 + b3b 124 + b3c 52 + b5a 10 + b5b/mcp 递归 53 + b6a 递归 23 + ai-gateway 62 + ai-tools 42 + backup 18 + tvbox 17 + vm-metrics 9 个 .ts 必须进入 800 行扫描集合。
  for (const [dir, expected] of [
    ['auth', 10],
    ['settings', 9],
    ['audit-detail', 6],
    ['logs', 14],
    ['profile', 14],
    ['holidays', 14],
    ['b4', 21],
    // 批次 6：新增 rules-audit.ts（+1）。
    ['b3b', 153],
    ['b3c', 53],
    ['b5a', 8],
    // 批次 5：tool-data 自 b5a/ai-chat 迁入 b5b/mcp（52 → 53）；ai-assistant 目录删除。
    ['b5b/mcp', 57],
    // 终审返工五：+tasks-runtime.ts（停止链基础设施拆分）。
    // 测试返工：+trigger-scheduler-seams.ts（三缝迁出）。
    ['b6a', 32],
    ['ai-gateway', 66],
    ['ai-tools', 42],
    ['backup', 19],
    ['tvbox', 17],
    ['vm-metrics', 9],
    ['monitor-services', 9],
    ['legado', 6],
    ['notifications', 5],
    ['monitor-hosts', 5],
    ['rule-formats', 1],
    ['proxy', 1],
    ['plugin-host', 85],
  ] as Array<[string, number]>) {
    const moduleTs = [...scannedRels]
      .filter(
        (rel) =>
          rel.startsWith(`src/modules/${dir}/`) &&
          rel.endsWith('.ts') &&
          !path.basename(rel).startsWith('__probe'),
      )
      .sort();
    assert.equal(
      moduleTs.length,
      expected,
      `src/modules/${dir} 必须 ${expected} 个 .ts 进入 800 行扫描集合`,
    );
  }
}

// 批次 7f：infra 11 + composition 8 + entry 1 必须进入 800 行扫描集合。
function assertInfraCompositionEntryScanned(scannedRels: Set<string>) {
  for (const [dir, expected] of [
    ['src/infra', 12],
    ['src/composition', 14],
    ['src/entry', 1],
  ] as Array<[string, number]>) {
    const ts = fs
      .readdirSync(path.join(ROOT, dir))
      .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
      .sort();
    assert.equal(ts.length, expected, `${dir} 必须 ${expected} 个 .ts（批次 7f）`);
    for (const name of ts) {
      assert.ok(scannedRels.has(`${dir}/${name}`), `${dir}/${name} 必须进入 800 行扫描集合`);
    }
  }
}

function assertContractsScanned(scannedRels: Set<string>) {
  // 批次 7a/7b：contracts 50 个 .ts 必须进入 800 行扫描集合（不计入 modules 339）。
  const contractsTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/contracts'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    contractsTs.length,
    dirTs('src/http/fastify/contracts'),
    'contracts 必须恰为 54 个 .ts（含 L2 5 个）',
  );
  for (const name of contractsTs) {
    const rel = `src/http/fastify/contracts/${name}`;
    assert.ok(scannedRels.has(rel), `${rel} 必须进入 800 行扫描集合`);
  }
  // 批次 7c/7d：routes 42 个 .ts 必须进入 800 行扫描集合（不计入 modules 339）。
  const routesTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/routes'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    routesTs.length,
    dirTs('src/http/fastify/routes'),
    'routes 必须恰为 46 个 .ts（含 L2 4 个）',
  );
  for (const name of routesTs) {
    const rel = `src/http/fastify/routes/${name}`;
    assert.ok(scannedRels.has(rel), `${rel} 必须进入 800 行扫描集合`);
  }
  // 批次 7e：fastify 顶层 22 个 .ts 必须进入 800 行扫描集合（不计入 modules 339）。
  const fastifyTopTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify'), { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.startsWith('__probe'),
    )
    .map((entry) => entry.name)
    .sort();
  assert.equal(
    fastifyTopTs.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层必须恰为 22 个 .ts（批次 7e 收口）',
  );
  for (const name of fastifyTopTs) {
    const rel = `src/http/fastify/${name}`;
    assert.ok(scannedRels.has(rel), `${rel} 必须进入 800 行扫描集合`);
  }
}

function listRootFacades() {
  return fs
    .readdirSync(path.join(ROOT, 'src'))
    .filter((name) => name.endsWith('.js'))
    .sort();
}

test('B7-AC-02：src 根目录 0 个 .js（旧门面不得回流）', () => {
  assert.deepEqual(listRootFacades(), [], 'src/*.js 必须为 0');
  for (const old of [
    'src/app.js',
    'src/db.js',
    'src/errors.js',
    'src/tvbox.js',
    'src/legado.js',
    'src/legado-rules.js',
    'src/auth.js',
  ]) {
    assert.equal(fs.existsSync(path.join(ROOT, old)), false, `${old} 必须不存在`);
  }
});

test('AC-01/AC-03：src 无 >800 行文件，size-exempt 与 layer-allowlist 均 0 条', () => {
  const scanned = listJsFiles(path.join(ROOT, 'src'));
  assert.ok(
    scanned.some((file) => file.endsWith('src/shared/opml.ts')),
    'src/shared 顶层 .ts 必须进入 800 行扫描集合',
  );
  const protocolScanned = scanned
    .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
    .filter(
      (rel) =>
        rel.startsWith('src/shared/ai/protocol/') && !path.basename(rel).startsWith('__probe'),
    );
  assert.equal(
    protocolScanned.length,
    18,
    'src/shared/ai/protocol 18 个 .ts 必须进入 800 行扫描集合',
  );
  // 批次 3b：holidays 4 + pricing 9 个 .ts 必须进入 800 行扫描集合。
  const scannedRels = new Set(
    scanned.map((file) => path.relative(ROOT, file).split(path.sep).join('/')),
  );
  for (const [dir, expected] of [
    ['holidays', 4],
    ['pricing', 9],
  ] as Array<[string, number]>) {
    const nestedTs = fs
      .readdirSync(path.join(ROOT, 'src/shared/ai', dir))
      .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
      .sort();
    assert.equal(nestedTs.length, expected, `src/shared/ai/${dir} 必须 ${expected} 个 .ts`);
    for (const name of nestedTs) {
      assert.ok(
        scannedRels.has(`src/shared/ai/${dir}/${name}`),
        `src/shared/ai/${dir}/${name} 必须进入 800 行扫描集合`,
      );
    }
  }
  // 批次 3c：ai 顶层 6 个 .ts 必须进入 800 行扫描集合。
  assertAiTopLevelScanned(scannedRels);
  assertModules4aScanned(scannedRels);
  assertContractsScanned(scannedRels);
  assertInfraCompositionEntryScanned(scannedRels);
  const oversized = scanned
    .map((file) => ({
      rel: path.relative(ROOT, file).split(path.sep).join('/'),
      lines: lineCount(fs.readFileSync(file, 'utf8')),
    }))
    .filter((item) => item.lines > SRC_MAX_LINES);
  assert.deepEqual(oversized, [], `src 下不得有 >${SRC_MAX_LINES} 行文件`);
  const size = JSON.parse(fs.readFileSync(path.join(ROOT, '.quality/size-exempt.json'), 'utf8'));
  assert.deepEqual(Object.keys(size.files || {}), [], 'size-exempt 必须 0 条');
  const layer = JSON.parse(
    fs.readFileSync(path.join(ROOT, '.quality/layer-allowlist.json'), 'utf8'),
  );
  assert.deepEqual(layer.entries || [], [], 'layer-allowlist 必须 0 条');
});

test('AC-05：导入环 0（只读复跑 scripts/check-import-cycles.ts）', () => {
  const stdout = execFileSync(process.execPath, ['scripts/check-import-cycles.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(stdout, /扫描 \d+ 个文件，0 个导入环/);
});
