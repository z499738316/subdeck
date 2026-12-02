import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { DATA_DIR } from '../../infra/paths.js';
import { generateAccessToken } from '../../shared/token-format.js';
import { errText, moduleLogger } from '../../infra/logger.js';
import { allocateSlug, aggregateSlugPrefix } from '../../shared/slug.js';
import { db, dbLogger, LOG_MODULE } from '../connection.js';
import {
  aggregateName,
  aggregateSpec,
  buildCoverage,
  convertAiAggregates,
  ensureLegacyAiModels,
} from './publish-conversion-rules.js';

/*
 * 资源发布口径转换（一次性，启动即执行；注册在 AI 模型/密钥迁移之后）。
 *
 * - 资源 token：已覆盖资源直接清空；未覆盖资源先按 kind 建单资源聚合并拷贝旧
 *   token（逐字节），再清空；确定性无效资源清空并报告；事务内意外失败的资源
 *   保留 token、不建聚合，标记不写，下次启动重试。
 * - AI：上一迁移已把旧单模型转成 ai_models；这里只兜底“仍为空且旧 ai_model
 *   非空”的资源，不覆盖已有有效模型数组。
 * - 缓存：清空 aggregates.cached_content 与 aggregate_tvbox_cache（旧 body 可能
 *   含资源直链/旧 token，S-15）。
 * - 一次性标记 `publish_conversion_v1`；写入前必须有可验证备份，失败零写入。
 */

export const PUBLISH_CONVERSION_MARKER = 'publish_conversion_v1';

/** 迁移前备份 DB（VACUUM INTO）与 secret.key；失败返回 false，调用方必须零写入。 */
function backupBeforeMigration(logger) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(DATA_DIR, `subdeck.db.bak-publish-${stamp}`);
  let secretBackup = '';
  try {
    db.exec('PRAGMA wal_checkpoint(FULL)');
    db.prepare('VACUUM INTO ?').run(backupPath);
    const copy = new Database(backupPath);
    let integrity = '';
    try {
      const row = copy.prepare('PRAGMA integrity_check').get();
      integrity = String(row?.integrity_check ?? Object.values(row || {})[0] ?? '');
    } finally {
      copy.close();
    }
    if (integrity.toLowerCase() !== 'ok') throw new Error('备份完整性校验未通过');
    fs.chmodSync(backupPath, 0o600);
    const secretPath = path.join(DATA_DIR, 'secret.key');
    if (fs.existsSync(secretPath)) {
      secretBackup = `${backupPath}.secret.key`;
      fs.copyFileSync(secretPath, secretBackup);
      fs.chmodSync(secretBackup, 0o600);
    }
    return true;
  } catch (error) {
    try {
      fs.rmSync(backupPath, { force: true });
      if (secretBackup) fs.rmSync(secretBackup, { force: true });
    } catch {
      /* 清理失败不改变中止结论 */
    }
    moduleLogger(LOG_MODULE, logger).error('发布口径转换前备份失败，已中止（未写入任何数据）', {
      error: errText(error),
    });
    return false;
  }
}

/* ---------------------------- 单资源聚合 ---------------------------- */

function slugTaken(slug) {
  if (db.prepare('SELECT 1 AS found FROM resources WHERE slug = ?').get(slug)) return true;
  return Boolean(db.prepare('SELECT 1 AS found FROM aggregates WHERE slug = ?').get(slug));
}

function allocateAggregateSlug(spec) {
  return allocateSlug({
    prefix: aggregateSlugPrefix(spec.kind, spec.ruleType || ''),
    exists: slugTaken,
    attempts: 16,
  });
}

/** 旧 token 逐字节拷贝（不 trim）；AI 无旧 token 时生成 `sk-` + 48 位 base62 随机 token。 */
function requestedToken(row, spec) {
  const raw =
    row.access_token === null || row.access_token === undefined ? '' : String(row.access_token);
  if (raw) return raw;
  return spec.kind === 'ai' ? generateAccessToken() : '';
}

function insertAutoAggregate(row, spec) {
  const slug = allocateAggregateSlug(spec);
  const now = new Date().toISOString();
  const token = requestedToken(row, spec);
  db.prepare(
    `INSERT INTO aggregates
       (slug, name, kind, collection, rule_ids, rule_policies, options, config,
        access_token, enabled, hidden, revision, created_at, updated_at)
     VALUES (?, ?, ?, '', ?, '{}', '{}', ?, ?, 1, 0, 1, ?, ?)`,
  ).run(
    slug,
    aggregateName(row),
    spec.kind,
    JSON.stringify(spec.ruleIds || []),
    JSON.stringify(spec.config || {}),
    token || null,
    now,
    now,
  );
  return { slug, token };
}

function convertResource(row) {
  const spec = aggregateSpec(row);
  if (spec.invalid) return { status: 'ineligible', reason: spec.invalid };
  db.exec('BEGIN IMMEDIATE');
  try {
    insertAutoAggregate(row, spec);
    db.prepare('UPDATE resources SET access_token = NULL WHERE id = ?').run(Number(row.id));
    db.exec('COMMIT');
    return { status: 'created' };
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务已回滚 */
    }
    return { status: 'failed', reason: 'insert-failed' };
  }
}

function clearToken(resourceId) {
  db.prepare('UPDATE resources SET access_token = NULL WHERE id = ?').run(Number(resourceId));
}

function applyResource(row, covered) {
  const hasToken =
    row.access_token !== null && row.access_token !== undefined
      ? String(row.access_token) !== ''
      : false;
  if (covered.has(Number(row.id))) {
    if (hasToken) clearToken(row.id);
    return { status: 'covered', cleared: hasToken };
  }
  const result = convertResource(row);
  if (result.status === 'ineligible') {
    // 确定性无法发布（未知 kind/无模型）：token 不再使用，直接清空并报告。
    if (hasToken) clearToken(row.id);
    return { status: 'ineligible', cleared: hasToken, reason: result.reason };
  }
  if (result.status === 'created') return { status: 'created', cleared: hasToken };
  return { status: 'failed', cleared: false, reason: result.reason };
}

/* ---------------------------- 主流程 ---------------------------- */

function readRows() {
  const resources = db
    .prepare(
      `SELECT id, name, kind, rule_type, behavior, format, access_token,
              ai_model, ai_models, ai_model_type
         FROM resources ORDER BY id ASC`,
    )
    .all();
  const aggregates = db
    .prepare('SELECT id, kind, config, rule_ids, enabled FROM aggregates ORDER BY id ASC')
    .all();
  return { resources, aggregates };
}

function clearPublishCaches() {
  /*
   * aggregate_tvbox_cache 会被公开路由原样返回，旧 body 可能含资源直链/旧 token，
   * 必须清空；aggregates.cached_content 只用于展示缓存字节数、从不对外输出，
   * 保留旧值（不清用户数据，迁移后 update 也会自然清空）。
   */
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM aggregate_tvbox_cache').run();
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务已回滚 */
    }
    throw error;
  }
}

function writeMarker() {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(PUBLISH_CONVERSION_MARKER, new Date().toISOString());
}

function tallyResult(counts, result) {
  if (result.status === 'created') counts.created += 1;
  else if (result.status === 'covered') counts.covered += 1;
  else if (result.status === 'ineligible') counts.ineligible += 1;
  else if (result.status === 'failed') counts.failed += 1;
  else return;
  counts.cleared += result.cleared ? 1 : 0;
}

function runConversion(resources, aggregates, logger) {
  const counts = {
    resources: resources.length,
    tokensBefore: resources.filter((row) => String(row.access_token ?? '') !== '').length,
    aggregatesBefore: aggregates.length,
    aiRowsFilled: ensureLegacyAiModels(resources),
    created: 0,
    covered: 0,
    ineligible: 0,
    failed: 0,
    cleared: 0,
    aiAggregatesConverted: 0,
    aiAggregateExceptions: 0,
  };
  clearPublishCaches();
  // 顺序：AI 模型兜底 → AI 聚合 config → 覆盖率 → 自动单资源聚合。
  const aiSummary = convertAiAggregates(aggregates);
  counts.aiAggregatesConverted = aiSummary.converted;
  counts.aiAggregateExceptions = aiSummary.exceptions.length;
  const covered = buildCoverage(aggregates, resources);
  for (const row of resources) tallyResult(counts, applyResource(row, covered));
  if (counts.failed > 0) {
    moduleLogger(LOG_MODULE, logger).warn('发布口径转换未完成，标记未写入，下次启动重试', counts);
    return counts;
  }
  writeMarker();
  // 空库/无变更不写日志：启动日志与 CLI JSON 输出（fixture/source-eval）不能多出一行。
  if (counts.created || counts.cleared || counts.aiRowsFilled || counts.aiAggregatesConverted) {
    moduleLogger(LOG_MODULE, logger).info('发布口径转换完成', counts);
  }
  return counts;
}

/** marker 已存在时仍补跑 AI 聚合 config 转换（幂等；无待转换则零写入）。 */
function rerunAiAggregateConversion(aggregates, logger) {
  let plan;
  try {
    // 先规划（不写库）：只有确实存在可转换聚合时才备份，避免零目标永久例外
    // 每次启动都生成一份备份；备份失败则零写入（S-17）。
    plan = convertAiAggregates(aggregates, { apply: false });
  } catch (error) {
    moduleLogger(LOG_MODULE, logger).error('AI 聚合配置补跑规划失败', { error: errText(error) });
    return { skipped: true, failed: true, aiAggregatesConverted: 0 };
  }
  if (!plan.converted) {
    return {
      skipped: true,
      aiAggregatesConverted: 0,
      aiAggregateExceptions: plan.exceptions.length,
    };
  }
  if (!backupBeforeMigration(logger)) return { skipped: true, failed: true, aborted: true };
  try {
    const summary = convertAiAggregates(aggregates);
    moduleLogger(LOG_MODULE, logger).info('AI 聚合配置补跑转换完成', {
      converted: summary.converted,
      exceptions: summary.exceptions.length,
    });
    return {
      skipped: true,
      aiAggregatesConverted: summary.converted,
      aiAggregateExceptions: summary.exceptions.length,
    };
  } catch (error) {
    moduleLogger(LOG_MODULE, logger).error('AI 聚合配置补跑转换失败', {
      error: errText(error),
    });
    return { skipped: true, failed: true, aiAggregatesConverted: 0 };
  }
}

export function runPublishConversionMigration({ logger = dbLogger } = {}) {
  let rows;
  try {
    const existing = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(PUBLISH_CONVERSION_MARKER);
    rows = readRows();
    // 已执行过一次的库仍要补跑 AI config 转换（例如旧版本先写了 marker）。
    if (existing) return rerunAiAggregateConversion(rows.aggregates, logger);
  } catch (error) {
    moduleLogger(LOG_MODULE, logger).warn('发布口径转换跳过', { error: errText(error) });
    return { skipped: true, failed: true };
  }
  if (!backupBeforeMigration(logger)) return { skipped: true, failed: true, aborted: true };
  try {
    return runConversion(rows.resources, rows.aggregates, logger);
  } catch (error) {
    moduleLogger(LOG_MODULE, logger).error('发布口径转换失败，标记未写入', {
      error: errText(error),
    });
    return { skipped: true, failed: true };
  }
}
