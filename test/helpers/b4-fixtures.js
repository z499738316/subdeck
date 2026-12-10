/*
 * B4 夹具：主机/监控/状态页/心跳/采集器产物。全部合成值，不碰仓库 data/ 与生产。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { encryptCiphertext, sha256Hex } from '../../dist/src/platform/crypto.js';
import { hashHostToken } from '../../dist/src/shared/host-token.js';
import { sha256Hex as sha256Text } from '../../dist/src/shared/base62.js';

export const FIXTURE_TOKEN = `hk_${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'.slice(0, 32)}`;
export const FIXTURE_STATUS_TOKEN = `spt_${'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4'.slice(0, 32)}`;

export function sha256TextHex(text) {
  return sha256Text(text);
}

export function encryptFor(key, plain) {
  return encryptCiphertext(key, String(plain));
}

export function seedHost(
  db,
  key,
  {
    name = 'fixture-host',
    group = '',
    token = FIXTURE_TOKEN,
    autoUpdate = false,
    expiresAt = null,
    tags = [],
    lastSeenMs = 0,
    lastTs = 0,
    lastAgentVersion = '',
    lastSample = null,
    lastUpgrade = null,
    createdAt = '2026-01-02T03:04:05.000Z',
  } = {},
) {
  const cipher = encryptFor(key, token);
  const hash = hashHostToken(token);
  const hint = token.slice(-4);
  const info = db
    .prepare(
      `INSERT INTO hosts
         (name, name_key, group_name, token_cipher, token_hash, token_hint,
          expires_at, tags, last_seen_ms, last_ts, last_sample_json, last_agent_version,
          auto_update, last_upgrade_status, last_upgrade_from, last_upgrade_to,
          last_upgrade_error, last_upgrade_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      name,
      name.toLowerCase(),
      group,
      cipher,
      hash,
      hint,
      expiresAt,
      JSON.stringify(tags),
      lastSeenMs,
      lastTs,
      lastSample ? JSON.stringify(lastSample) : '',
      lastAgentVersion,
      autoUpdate ? 1 : 0,
      lastUpgrade?.result || '',
      lastUpgrade?.from || '',
      lastUpgrade?.to || '',
      lastUpgrade?.error || '',
      lastUpgrade?.at || '',
      createdAt,
      createdAt,
    );
  return { id: Number(info.lastInsertRowid), token, cipher, hash };
}

export function seedHostSample(db, hostId, sample = {}) {
  const receivedMs = sample.receivedMs ?? Date.now();
  const ts = sample.ts ?? Math.floor(receivedMs / 1000);
  db.prepare(
    `INSERT INTO host_samples
       (host_id, sampled_at, received_ms, ts, cpu_pct, mem_total_bytes, mem_used_bytes,
        disk_total_bytes, disk_used_bytes, net_rx_total_bytes, net_tx_total_bytes,
        load1, load5, load15, uptime_seconds, ip)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    hostId,
    new Date(receivedMs).toISOString(),
    receivedMs,
    ts,
    sample.cpuPct ?? 10,
    sample.memTotalBytes ?? 8_000_000_000,
    sample.memUsedBytes ?? 3_000_000_000,
    sample.diskTotalBytes ?? 100_000_000_000,
    sample.diskUsedBytes ?? 25_000_000_000,
    sample.netRxTotalBytes ?? 100_000,
    sample.netTxTotalBytes ?? 200_000,
    sample.load1 ?? 0.1,
    sample.load5 ?? 0.2,
    sample.load15 ?? 0.3,
    sample.uptimeSeconds ?? 3600,
    sample.ip ?? '192.0.2.10',
  );
}

function monitorFixtureInput(options = {}) {
  return {
    name: options.name ?? 'fixture-monitor',
    type: options.type ?? 'http',
    target: options.target ?? 'http://example.test/health',
    summary: options.summary ?? 'http://example.test',
    group: options.group ?? '',
    enabled: options.enabled ?? true,
    status: options.status ?? 'pending',
    notify: options.notify ?? false,
    method: options.method ?? 'GET',
    expectedStatus: options.expectedStatus ?? 200,
    intervalSeconds: options.intervalSeconds ?? 60,
    timeoutSeconds: options.timeoutSeconds ?? 10,
    retries: options.retries ?? 2,
    targetVersion: options.targetVersion ?? 1,
    lastCheckedAt: options.lastCheckedAt ?? null,
    lastResponseMs: options.lastResponseMs ?? null,
    lastErrorType: options.lastErrorType ?? '',
    lastHttpStatus: options.lastHttpStatus ?? 0,
    certExpiresAt: options.certExpiresAt ?? null,
    lastNotifyResult: options.lastNotifyResult ?? '',
    lastNotifyDetail: options.lastNotifyDetail ?? '',
    lastNotifiedAt: options.lastNotifiedAt ?? null,
    createdAt: options.createdAt ?? '2026-01-02T03:04:05.000Z',
  };
}

function insertMonitorFixture(db, key, row) {
  const info = db
    .prepare(
      `INSERT INTO service_monitors
         (name, name_key, type, group_name, target_cipher, target_summary_cipher,
          method, expected_status, interval_seconds, timeout_seconds, retries,
          notify_enabled, enabled, status, last_checked_at, last_response_ms,
          last_error_type, last_http_status, cert_expires_at,
          last_notify_result, last_notify_detail, last_notified_at,
          target_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.name,
      row.name.toLowerCase(),
      row.type,
      row.group,
      encryptFor(key, row.target),
      encryptFor(key, row.summary),
      row.method,
      row.expectedStatus,
      row.intervalSeconds,
      row.timeoutSeconds,
      row.retries,
      row.notify ? 1 : 0,
      row.enabled ? 1 : 0,
      row.status,
      row.lastCheckedAt,
      row.lastResponseMs,
      row.lastErrorType,
      row.lastHttpStatus,
      row.certExpiresAt,
      row.lastNotifyResult,
      row.lastNotifyDetail,
      row.lastNotifiedAt,
      row.targetVersion,
      row.createdAt,
      row.createdAt,
    );
  return Number(info.lastInsertRowid);
}

export function seedMonitor(db, key, options = {}) {
  const row = monitorFixtureInput(options);
  return { id: insertMonitorFixture(db, key, row), target: row.target, summary: row.summary };
}

export function seedHeartbeat(
  db,
  monitorId,
  {
    status = 'up',
    checkedAt = new Date().toISOString(),
    responseMs = 100,
    attempts = 1,
    errorType = '',
    httpStatus = 200,
    certExpiresAt = null,
    redirects = 0,
  } = {},
) {
  const info = db
    .prepare(
      `INSERT INTO service_heartbeats
         (monitor_id, status, checked_at, response_ms, attempts, error_type,
          http_status, cert_expires_at, redirects)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      monitorId,
      status,
      checkedAt,
      responseMs,
      attempts,
      errorType,
      httpStatus,
      certExpiresAt,
      redirects,
    );
  return Number(info.lastInsertRowid);
}

export function setSetting(db, key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, String(value));
}

export function seedStatusPage(
  db,
  key,
  {
    enabled = true,
    tokenRequired = false,
    slug = `sp-${'a1'.repeat(16)}`,
    token = null,
    tokenHint = '',
    tokenCipher = '',
  } = {},
) {
  let cipher = tokenCipher;
  let hint = tokenHint;
  if (token) {
    cipher = encryptFor(key, token);
    hint = `${token.slice(0, 4)}…${token.slice(-4)}`;
  }
  setSetting(db, 'monitor_status_page_enabled', enabled ? '1' : '0');
  setSetting(db, 'monitor_status_page_token_required', tokenRequired ? '1' : '0');
  setSetting(db, 'monitor_status_page_slug', slug);
  setSetting(db, 'monitor_status_page_token_cipher', cipher);
  setSetting(db, 'monitor_status_page_token_hint', hint);
  return { slug, token, cipher };
}

/**
 * 写临时采集器产物根：<root>/<version>/{install.sh,SHA256SUMS,linux-amd64,linux-arm64,*.sig}。
 * install.sh 含 run_install（离线包/单文件脚本生成要求）。
 */
export function seedAgentAssets(
  root,
  version,
  {
    installScript = '#!/bin/sh\nrun_install() { echo ok; }\nrun_install "$@"\n',
    binaries = {
      'linux-amd64': Buffer.from('fixture-amd64-binary'),
      'linux-arm64': Buffer.from('fixture-arm64-binary'),
    },
    withSignature = true,
  } = {},
) {
  const dir = path.join(root, version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'install.sh'), installScript);
  const sums = [
    `${sha256Text(installScript)}  install.sh`,
    ...Object.entries(binaries).map(
      ([name, body]) => `${crypto.createHash('sha256').update(body).digest('hex')}  ${name}`,
    ),
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${sums}\n`);
  for (const [name, body] of Object.entries(binaries)) {
    fs.writeFileSync(path.join(dir, name), body);
    if (withSignature) {
      fs.writeFileSync(
        path.join(dir, `${name}.sig`),
        crypto.createHash('sha512').update(body).digest().subarray(0, 64).toString('base64'),
      );
    }
  }
  return dir;
}

/** 只在指定根写一个无关版本目录（用于预发布/旧版本回退用例）。 */
export function seedAgentVersionDir(root, version, files = {}) {
  const dir = path.join(root, version);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}

export { sha256Hex };
