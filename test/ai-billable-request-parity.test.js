/*
 * R-14 对拍：SQL 的 AI_BILLABLE_REQUEST_CONDITION 与 JS 的 isBillableAiRequest
 * 对同一批合成行必须逐行一致。访问日志落库收尾用 JS 谓词剥费用键，口径不得漂移。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-billable-parity-'));
process.env.DATA_DIR = dataDir;

const { db } = await import('../src/db.js');
const { AI_BILLABLE_REQUEST_CONDITION } = await import('../src/modules/logs/traffic-stats/sql.js');
const { isBillableAiRequest } = await import('../src/shared/ai/billable-request.js');

const PATHS = [
  '/cc/t3/v1/messages',
  '/cc/t3/v1/chat/completions',
  '/cc/t3/v1/responses',
  '/cc/t3/v1/responses/compact',
  '/cc/t3/v1/embeddings',
  '/cc/t3/v1/rerank',
  '/cc/t3/v1/audio/speech',
  '/cc/t3/v1/audio/transcriptions',
  '/cc/t3/v1/images/generations',
  '/cc/t3/v1/videos',
  '/cc/t3/v1/moderations',
  '/cc/t3/v1/messages/count_tokens',
  '/cc/t3/v1/models',
  '/cc/t3/api/hello',
];
const METHODS = ['POST', 'GET', 'OPTIONS', 'HEAD', 'post'];
const STATUSES = [0, 200, 201, 204, 301, 400, 401, 429, 499, 500];
const DETAILS = [
  '{}',
  '{"stream_error":true}',
  '{"stream_error":1}',
  '{"stream_error":false}',
  '{"stream_error":0}',
  '{"stream_error":null}',
  '{"stream_error":"1"}',
  '{"stream_error":"true"}',
  'not-json',
];

function insertRow({ method, status, rowPath, detail }) {
  const result = db
    .prepare(
      `INSERT INTO access_logs
        (created_at, kind, target_type, target_id, target_name, slug, variant,
         method, path, status, bytes, duration_ms, ip, user_agent, detail)
       VALUES ('2026-12-01T00:00:00.000Z', 'ai', 'ai', NULL, 't3', 't3', '',
               ?, ?, ?, 1, 1, '', '', ?)`,
    )
    .run(method, rowPath, status, detail);
  return Number(result.lastInsertRowid);
}

function sqlBillable(id) {
  const row = db
    .prepare(`SELECT ${AI_BILLABLE_REQUEST_CONDITION} AS ok FROM access_logs WHERE id = ?`)
    .get(id);
  return row.ok === 1 || row.ok === 1n;
}

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('SQL 与 JS 计费谓词逐行一致', () => {
  let checked = 0;
  for (const method of METHODS) {
    for (const status of STATUSES) {
      for (const rowPath of PATHS) {
        for (const detail of DETAILS) {
          const id = insertRow({ method, status, rowPath, detail });
          const expected = sqlBillable(id);
          const actual = isBillableAiRequest({
            method,
            status,
            path: rowPath,
            detail: JSON.parse(detail === 'not-json' ? '{}' : detail),
          });
          assert.equal(
            actual,
            expected,
            `${method} ${status} ${rowPath} ${detail}: SQL=${expected} JS=${actual}`,
          );
          checked += 1;
        }
      }
    }
  }
  assert.ok(checked > 1000, `对拍行数 ${checked}`);
});
