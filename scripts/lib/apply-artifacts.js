import fs from 'node:fs';
import path from 'node:path';
import { openReadOnly, randomId, sha256File } from './migration-util.js';
import {
  finalizeMarkdownFile,
  finalizeReportFiles,
  findPendingMarkdown,
  findPendingReportFiles,
  removeReportTemps,
} from './slug-report-files.js';
import {
  findPendingTokenInventories,
  finishTokenInventory,
  verifyTokenInventoryAgainstDatabase,
} from './token-inventory.js';

/*
 * apply 收尾与恢复：
 *
 * - cleanupApplyArtifacts：事务回滚时删除本次临时清单/报告，避免残留；
 * - finalize*Apply：COMMIT 后补哈希并原子改名；失败时保留 0600 临时文件，
 *   错误信息给出恢复路径，允许 --recover 重建正式清单；
 * - recover*：校验临时清单与当前库完全一致后再改名，绝不盲目覆盖。
 */

const RECOVER_TABLES = new Set([
  'resources',
  'aggregates',
  'mcp_servers',
  'mcp_aggregations',
  'mcp_aggregation_servers',
]);

function removeQuietly(filePath) {
  if (!filePath) return;
  try {
    fs.unlinkSync(filePath);
  } catch {
    /* 临时文件可能尚未创建或已被清理 */
  }
}

export function cleanupApplyArtifacts(state, secretsDir, secretsDirExisted) {
  removeQuietly(state.inventory?.temp);
  removeReportTemps(state.report);
  if (!secretsDirExisted && secretsDir) {
    try {
      fs.rmdirSync(secretsDir);
    } catch {
      /* 目录非空或不存在 */
    }
  }
}

function pendingArtifactPaths(state) {
  const candidates = [state.inventory?.temp, state.report?.tempJson, state.report?.tempMarkdown];
  return candidates.filter((candidate) => candidate && fs.existsSync(candidate));
}

function recoveryHint(paths) {
  const list = paths.length ? paths.join('、') : '（未找到临时文件）';
  return `数据库已是迁移后状态，临时清单（0600）保留在：${list}；请勿删除，修复磁盘/权限后运行 --recover --db <path> 或手工原子改名。`;
}

function assertNotInjected(injectFailure) {
  if (injectFailure === 'after-commit') throw new Error('注入失败：after-commit');
}

export function finalizeSlugApply({ state, dbPath, injectFailure }) {
  const shaAfter = sha256File(dbPath);
  try {
    assertNotInjected(injectFailure);
    const tokenInventoryPath = finishTokenInventory(state.inventory, shaAfter);
    const files = finalizeReportFiles(state.report, shaAfter);
    return { shaAfter, tokenInventoryPath, ...files };
  } catch (err) {
    throw new Error(
      `提交已完成但迁移清单落盘失败：${err.message}。${recoveryHint(pendingArtifactPaths(state))}`,
      { cause: err },
    );
  }
}

export function finalizeTokenApply({ state, dbPath, injectFailure }) {
  const shaAfter = sha256File(dbPath);
  try {
    assertNotInjected(injectFailure);
    return { shaAfter, tokenInventoryPath: finishTokenInventory(state.inventory, shaAfter) };
  } catch (err) {
    throw new Error(
      `提交已完成但 Token 清单落盘失败：${err.message}。清单明文保存在 0600 临时文件：${state.inventory?.temp || '（未找到）'}；请勿删除，修复后运行 --recover --db <path> 或手工原子改名。`,
      { cause: err },
    );
  }
}

export function warnPendingArtifacts({ workspaceRoot, command }) {
  const reports = findPendingReportFiles(workspaceRoot);
  const tokens = findPendingTokenInventories(path.join(workspaceRoot, 'secrets'));
  const paths = [
    ...reports.json.map((item) => item.temp),
    ...reports.markdown.map((item) => item.temp),
    ...tokens.map((item) => item.temp),
  ];
  if (!paths.length) return [];
  console.error(
    `[${command}] 警告：发现上次提交后未落盘的迁移清单临时文件（库已是迁移后状态，请勿删除）：${paths.join('、')}；运行 --recover --db <path> 恢复。`,
  );
  return paths;
}

function currentSlugFor(db, entry) {
  if (entry.table === 'settings') {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(entry.key);
    return String(row?.value ?? '');
  }
  if (!RECOVER_TABLES.has(entry.table)) {
    throw new Error(`临时迁移报告包含未知表：${String(entry.table)}，拒绝恢复`);
  }
  const row = db.prepare(`SELECT slug FROM "${entry.table}" WHERE id = ?`).get(entry.id);
  return String(row?.slug ?? '');
}

function verifyPendingReport(db, report) {
  if (
    report?.schema !== 'subdeck.slug-migration' ||
    report.mode !== 'apply' ||
    !Array.isArray(report.entries)
  ) {
    throw new Error('临时迁移报告格式不正确，拒绝恢复');
  }
  for (const entry of report.entries) {
    if (currentSlugFor(db, entry) !== entry.new_slug) {
      throw new Error(`临时迁移报告与当前数据库不一致（${entry.table} id=${entry.id}），拒绝恢复`);
    }
  }
}

function recoverTokenInventory({ db, shaAfter, pending }) {
  if (pending.length > 1) {
    throw new Error('存在多个待恢复的 Token 清单，请先人工确认后再恢复');
  }
  if (!pending.length) return '';
  const inventory = JSON.parse(fs.readFileSync(pending[0].temp, 'utf8'));
  verifyTokenInventoryAgainstDatabase(db, inventory);
  return finishTokenInventory({ temp: pending[0].temp, final: pending[0].final }, shaAfter);
}

export function recoverPendingSlugArtifacts({ dbPath, workspaceRoot }) {
  const pending = findPendingReportFiles(workspaceRoot);
  const secretsDir = path.join(workspaceRoot, 'secrets');
  const tokenPending = findPendingTokenInventories(secretsDir);
  const hasReport = pending.json.length > 0 || pending.markdown.length > 0;
  if (!hasReport && !tokenPending.length) {
    throw new Error('未找到待恢复的迁移清单临时文件（无需恢复）');
  }
  if (pending.json.length > 1) {
    throw new Error('存在多个待恢复的迁移报告，请先人工确认后再恢复');
  }
  if (!pending.json.length && pending.markdown.length > 1) {
    throw new Error('存在多个待恢复的迁移报告 Markdown，请先人工确认后再恢复');
  }
  const db = openReadOnly(dbPath);
  try {
    const shaAfter = sha256File(dbPath);
    let result = { report: null, report_path: '', report_markdown_path: '' };
    if (pending.json.length === 1) {
      const report = JSON.parse(fs.readFileSync(pending.json[0].temp, 'utf8'));
      verifyPendingReport(db, report);
      const markdownTemp =
        findPendingMarkdown(pending, pending.json[0].final) ||
        path.join(
          workspaceRoot,
          `.${path.basename(pending.json[0].final.replace(/\.json$/, '.md'))}.tmp-recover-${process.pid}-${randomId()}`,
        );
      const files = finalizeReportFiles(
        {
          jsonPath: pending.json[0].final,
          markdownPath: pending.json[0].final.replace(/\.json$/, '.md'),
          tempJson: pending.json[0].temp,
          tempMarkdown: markdownTemp,
        },
        shaAfter,
      );
      result = { report, ...files };
    } else if (pending.markdown.length === 1) {
      // JSON 已原子改名、Markdown 改名失败：以已落盘 JSON 为准，仅补 Markdown。
      const markdownFinal = pending.markdown[0].final;
      const jsonFinal = markdownFinal.replace(/\.md$/, '.json');
      const report = JSON.parse(fs.readFileSync(jsonFinal, 'utf8'));
      verifyPendingReport(db, report);
      finalizeMarkdownFile({
        markdownPath: markdownFinal,
        tempMarkdown: pending.markdown[0].temp,
        report,
      });
      result = { report, report_path: jsonFinal, report_markdown_path: markdownFinal };
    }
    return {
      ...result,
      shaAfter,
      tokenInventoryPath: recoverTokenInventory({ db, shaAfter, pending: tokenPending }),
    };
  } finally {
    db.close();
  }
}

export function recoverPendingTokenArtifacts({ dbPath, workspaceRoot }) {
  const secretsDir = path.join(workspaceRoot, 'secrets');
  const pending = findPendingTokenInventories(secretsDir);
  if (!pending.length) throw new Error('未找到待恢复的 Token 清单临时文件（无需恢复）');
  if (pending.length > 1) throw new Error('存在多个待恢复的 Token 清单，请先人工确认后再恢复');
  const db = openReadOnly(dbPath);
  try {
    const inventory = JSON.parse(fs.readFileSync(pending[0].temp, 'utf8'));
    verifyTokenInventoryAgainstDatabase(db, inventory);
    const shaAfter = sha256File(dbPath);
    const finalPath = finishTokenInventory(pending[0], shaAfter);
    return { inventory, shaAfter, tokenInventoryPath: finalPath };
  } finally {
    db.close();
  }
}
