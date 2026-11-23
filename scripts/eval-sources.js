#!/usr/bin/env node
/**
 * Sub-Deck 源站评测命令。
 *
 * 离线（默认，不访问外网）：
 *   npm run eval:offline
 *   npm run eval:offline -- --json
 *
 * live（默认不执行；确认网络访问与费用后显式开启）：
 *   npm run eval:live
 *   npm run eval:live -- --allow-live
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function parseArgs(argv) {
  const options = {
    mode: 'offline',
    json: false,
    allowLive: false,
    dataset: '',
    fixtures: '',
    model: 'n/a',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--allow-live') options.allowLive = true;
    else if (arg === '--mode') {
      options.mode = argv[index + 1] || '';
      index += 1;
    } else if (arg === '--dataset') {
      options.dataset = argv[index + 1] || '';
      index += 1;
    } else if (arg === '--fixtures') {
      options.fixtures = argv[index + 1] || '';
      index += 1;
    } else if (arg === '--model') {
      options.model = argv[index + 1] || 'n/a';
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function printHelp() {
  console.log(`用法：
  npm run eval:offline [-- --json] [--dataset <路径>] [--fixtures <路径>]
  npm run eval:live [-- --allow-live] [-- --json]

说明：
  eval:offline 只使用进程内 fixture fetch，不访问外网；跳过/不可达不计入分母。
  eval:live 默认不执行，必须显式 --allow-live；无真实接口时记为 skipped，
  无模型 Key 时模型评测记为 not_run，token 为 n/a。`);
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    printHelp();
    return;
  }
  if (!['offline', 'live'].includes(options.mode)) {
    console.error(`--mode 必须是 offline 或 live，实际：${options.mode}`);
    process.exitCode = 2;
    return;
  }

  const tempDataDir = process.env.DATA_DIR
    ? ''
    : fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-eval-'));
  if (tempDataDir) process.env.DATA_DIR = tempDataDir;
  process.env.SUB_DECK_HOLIDAY_SCHEDULER = process.env.SUB_DECK_HOLIDAY_SCHEDULER || '0';

  try {
    const mod = await import('../src/modules/resources/source-eval.js');
    const result =
      options.mode === 'offline'
        ? await mod.runOfflineEvaluation({
            ...(options.dataset ? { datasetPath: options.dataset } : {}),
            ...(options.fixtures ? { fixturePath: options.fixtures } : {}),
          })
        : await mod.runLiveEvaluation({
            ...(options.dataset ? { datasetPath: options.dataset } : {}),
            allowLive: options.allowLive,
            model: options.model,
          });

    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(mod.formatHumanSummary(result));
      if (options.mode === 'offline' && result.summary.failed > 0) {
        console.error('存在失败用例，退出码 1。');
      }
    }
    process.exitCode = result.summary.failed > 0 ? 1 : 0;
  } finally {
    if (tempDataDir) {
      try {
        const { db } = await import('../src/db.js');
        db.close();
      } catch {
        /* 数据库未初始化时忽略 */
      }
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  }
}

await main();
