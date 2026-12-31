#!/usr/bin/env node
// 布局自检 ui:check 入口：npm run ui:check（= node --no-warnings scripts/ui-check.ts）。
// 7 页 × 390/900/1440 × light/dark = 42 组合（每组合含默认态 + 登记的交互状态，如日志页数据表展开；当前共 28 个交互状态），
// 检测 overflow / touch / overlap / vertical 四类违规（touch、overlap 仅 390 宽）。
// exit code：0 无违规；1 有违规；2 工具自身失败（服务没起来、登录失败、页面未渲染、报告不全）。
// 工具失败时只打印“运行失败”与原因，绝不打印“违规数 0”。
// 临时目录（DATA_DIR / 视觉目录 / 报告目录）都在系统临时目录下以 subdeck-uicheck- 开头，结束即删除。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OWNED_MARKER_FILE, removeOwnedTempDir } from './lib/secure-tmp.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const CONFIG = path.join('e2e', 'ui-check.config.ts');
const PAGES = ['#/rules', '#/aggregates', '#/mcp', '#/ai', '#/logs', '#/settings', '#/monitor'];
const WIDTHS = [390, 900, 1440];
const THEMES = ['light', 'dark'];
const EXPECTED_COMBOS = PAGES.length * WIDTHS.length * THEMES.length;
// 每个组合必须复测的交互状态（与 e2e/ui-check/layout.uicheck.ts 的 states 保持一致）。
const EXPECTED_STATES: Record<string, string[]> = {
  '#/aggregates': [
    '访问密钥弹窗',
    '版本历史弹窗',
    '订阅链接弹窗（节点测速）',
    '订阅链接二维码弹层',
  ],
  '#/ai': [
    '产出空态',
    '产出段列表与启停说明弹窗',
    '产出详情抽屉（报表）',
    '产出详情抽屉（复盘·正文）',
    '产出详情抽屉（复盘·取证草稿）',
    '产出详情抽屉（看板）',
    '产出详情抽屉（看板·数据表）',
    '触发器详情抽屉',
    '触发器启停说明弹窗',
    '运行视图',
    '回滚提案卡',
    '回滚提案差异展开',
    '回滚二次确认弹窗',
    '历史搜索',
    '回答反馈',
    '计划卡',
    '整体确认弹窗',
    '采用草稿入口',
  ],
  '#/logs': ['数据表展开'],
  '#/settings': ['渠道编辑弹窗', '自动运行面板', '角色管理面板', '外部 MCP 工具面板'],
  '#/monitor': ['监控看板'],
};

interface OwnedDirs {
  report: string;
  visual: string;
  data?: string;
}

interface PlaywrightResult {
  code: number;
  error?: string;
  signal?: string;
}

interface ComboExemption {
  type: string;
  selector: string;
  reason: string;
}

interface ComboHit {
  type: string;
  state?: string;
  selector: string;
  size: string;
  exemptedBy?: string;
}

interface Combo {
  page: string;
  width: number;
  theme: string;
  states?: string[];
  checks?: string[];
  exemptions?: ComboExemption[];
  hits: ComboHit[];
}

interface HitGroup {
  type: string;
  state?: string;
  selector: string;
  sizes: string[];
}

function makeTempDir(kind: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `subdeck-uicheck-${kind}-`));
  try {
    fs.writeFileSync(
      path.join(dir, OWNED_MARKER_FILE),
      `${JSON.stringify({ version: 1, kind: 'ui-check', role: kind, pid: process.pid })}\n`,
    );
    return dir;
  } catch (err) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理失败不掩盖原始错误 */
    }
    throw err;
  }
}

/** 本进程创建的临时目录：外部显式给出的 E2E_DATA_DIR 不归本工具所有，不删除、不替换。 */
function prepareDirs(): OwnedDirs {
  const owned: OwnedDirs = { report: '', visual: '' };
  try {
    owned.report = makeTempDir('report');
    owned.visual = makeTempDir('visual');
    if (!process.env.E2E_DATA_DIR) owned.data = makeTempDir('data');
    return owned;
  } catch (err) {
    cleanup(owned);
    throw err;
  }
}

function cleanup(owned: OwnedDirs): void {
  for (const dir of Object.values(owned)) {
    if (!dir) continue;
    removeOwnedTempDir(dir, { prefix: 'subdeck-uicheck-', requireMarker: OWNED_MARKER_FILE });
  }
}

function runPlaywright(owned: OwnedDirs): Promise<PlaywrightResult> {
  const bin = path.join(ROOT, 'node_modules', '.bin', 'playwright');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UICHECK_REPORT_DIR: owned.report,
    UICHECK_VISUAL_DIR: owned.visual,
  };
  if (owned.data) env.E2E_DATA_DIR = owned.data;
  return new Promise((resolve) => {
    const child = spawn(bin, ['test', '--config', CONFIG], {
      cwd: ROOT,
      env,
      stdio: 'inherit',
      detached: true,
    });
    const killGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        try {
          child.kill(signal);
        } catch {
          /* 已退出 */
        }
      }
    };
    let parentSignal: NodeJS.Signals | null = null;
    const forward = (signal: NodeJS.Signals) => {
      if (parentSignal) return;
      parentSignal = signal;
      killGroup(signal);
      const force = setTimeout(() => killGroup('SIGKILL'), 2000);
      force.unref();
    };
    const onInt = () => forward('SIGINT');
    const onTerm = () => forward('SIGTERM');
    process.once('SIGINT', onInt);
    process.once('SIGTERM', onTerm);
    const finish = (result: PlaywrightResult) => {
      process.off('SIGINT', onInt);
      process.off('SIGTERM', onTerm);
      resolve(parentSignal ? { ...result, signal: parentSignal } : result);
    };
    child.on('error', (error) => finish({ code: -1, error: error.message }));
    child.on('exit', (code, signal) => finish({ code: code ?? -1, signal: signal ?? undefined }));
  });
}

/** 读取并校验 42 组合报告；不完整时抛错（由调用方按“运行失败”处理）。 */
function loadCombos(reportDir: string): Combo[] {
  const files = fs.readdirSync(reportDir).filter((name) => /^combo-.*\.json$/.test(name));
  const combos: Combo[] = files.map((name) =>
    JSON.parse(fs.readFileSync(path.join(reportDir, name), 'utf8')),
  );
  const keys = new Set(combos.map((combo) => `${combo.page}|${combo.width}|${combo.theme}`));
  const missing: string[] = [];
  for (const page of PAGES) {
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        if (!keys.has(`${page}|${width}|${theme}`)) missing.push(`${page} ${width}×${theme}`);
      }
    }
  }
  for (const combo of combos) {
    for (const state of EXPECTED_STATES[combo.page] || []) {
      if (!combo.states?.includes(state)) {
        missing.push(`${combo.page}（${state}）${combo.width}×${combo.theme}`);
      }
    }
  }
  if (combos.length !== EXPECTED_COMBOS || missing.length > 0) {
    const detail = missing.length ? `；缺少：${missing.slice(0, 6).join('、')}` : '';
    throw new Error(`组合报告 ${combos.length}/${EXPECTED_COMBOS}${detail}`);
  }
  const order = (combo: Combo) =>
    PAGES.indexOf(combo.page) * 100 +
    WIDTHS.indexOf(combo.width) * 10 +
    THEMES.indexOf(combo.theme);
  return combos.sort((a, b) => order(a) - order(b));
}

/** 同一组合内相同元素（列表重复项按 data-testid 数字归一）合并计数，保留实测尺寸。 */
function groupHits(hits: ComboHit[]): HitGroup[] {
  const groups = new Map<string, HitGroup>();
  for (const hit of hits) {
    const key = `${hit.state || ''}|${hit.type}|${hit.selector.replace(/\d+/g, '#')}`;
    const group = groups.get(key) || {
      type: hit.type,
      state: hit.state,
      selector: hit.selector,
      sizes: [],
    };
    group.sizes.push(hit.size);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function formatGroup(combo: Combo, group: HitGroup): string {
  const count = group.sizes.length > 1 ? ` (×${group.sizes.length})` : '';
  const sizes = [...new Set(group.sizes)];
  const shown = sizes.slice(0, 3).join(', ') + (sizes.length > 3 ? ', …' : '');
  const where = `${combo.width}×${combo.theme}`;
  const page = group.state ? `${combo.page}（${group.state}）` : combo.page;
  return `${page} | ${where} | ${group.type} | ${group.selector}${count} | ${shown}`;
}

/** 打印实际执行的交互状态与检测项（按页面汇总），用来确认新增状态/检查确实跑过。 */
function printCoverage(combos: Combo[]): void {
  const states = new Map<string, boolean>();
  const checks = new Set<string>();
  for (const combo of combos) {
    for (const state of combo.states || []) {
      if (state !== '默认') states.set(`${combo.page}（${state}）`, true);
    }
    for (const check of combo.checks || []) checks.add(check);
  }
  console.log(`检测项：${[...checks].join(' / ')}（touch、overlap 仅 390 宽）`);
  console.log(`交互状态：${[...states.keys()].join('、') || '无'}（每个组合在默认态之外复测）`);
}

function report(combos: Combo[], seconds: string): number {
  printCoverage(combos);
  const exemptions = combos[0]?.exemptions || [];
  let violations = 0;
  let exempted = 0;
  for (const combo of combos) {
    const active = combo.hits.filter((hit) => !hit.exemptedBy);
    exempted += combo.hits.length - active.length;
    for (const group of groupHits(active)) {
      violations += group.sizes.length;
      console.log(formatGroup(combo, group));
    }
  }
  console.log(`\n豁免条目 ${exemptions.length} 条`);
  for (const item of exemptions)
    console.log(`  - ${item.type} | ${item.selector} | ${item.reason}`);
  console.log(
    `ui:check 汇总：组合数 ${combos.length}，违规数 ${violations}，豁免数 ${exempted}，耗时 ${seconds}s`,
  );
  return violations;
}

function fail(reason: string, seconds: string): number {
  console.error(`\nui:check 运行失败：${reason}（耗时 ${seconds}s）`);
  return 2;
}

async function main(): Promise<number> {
  const started = Date.now();
  const elapsed = () => ((Date.now() - started) / 1000).toFixed(1);
  const owned = prepareDirs();
  try {
    const result = await runPlaywright(owned);
    if (result.code !== 0) {
      if (result.signal === 'SIGINT') return 130;
      if (result.signal === 'SIGTERM') return 143;
      const why = result.error || result.signal || `退出码 ${result.code}`;
      return fail(`Playwright 未成功完成（${why}），见上方输出`, elapsed());
    }
    let combos: Combo[];
    try {
      combos = loadCombos(owned.report);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return fail(`报告缺失或不完整：${message}`, elapsed());
    }
    return report(combos, elapsed()) > 0 ? 1 : 0;
  } finally {
    cleanup(owned);
  }
}

process.exitCode = await main();
