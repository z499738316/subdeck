import { db } from './connection.js';
import { encryptSecret, decryptSecret } from '../infra/crypto.js';

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

/* ------------------------------------------------------------------ */
/* 订阅启停状态                                                        */
/* ------------------------------------------------------------------ */

/** 返回 name -> enabled 映射；没有记录的订阅默认启用。 */
export function listSubscriptionStates() {
  const rows = db.prepare('SELECT name, enabled FROM subscription_states').all();
  return new Map(rows.map((row) => [row.name, Boolean(row.enabled)]));
}

export function isSubscriptionEnabled(name) {
  const row = db
    .prepare('SELECT enabled FROM subscription_states WHERE name = ?')
    .get(String(name));
  return row ? Boolean(row.enabled) : true;
}

export function setSubscriptionEnabled(name, enabled) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO subscription_states (name, enabled, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       enabled = excluded.enabled,
       updated_at = excluded.updated_at`,
  ).run(String(name), enabled ? 1 : 0, now);
}

export function deleteSubscriptionState(name) {
  db.prepare('DELETE FROM subscription_states WHERE name = ?').run(String(name));
}

export function renameSubscriptionState(oldName, newName) {
  const from = String(oldName);
  const to = String(newName);
  if (!from || !to || from === to) return;
  const row = db.prepare('SELECT enabled FROM subscription_states WHERE name = ?').get(from);
  if (!row) return;
  deleteSubscriptionState(to);
  db.prepare('UPDATE subscription_states SET name = ?, updated_at = ? WHERE name = ?').run(
    to,
    new Date().toISOString(),
    from,
  );
}

/* ------------------------------------------------------------------ */
/* 订阅独立链接访问密钥                                                */
/* ------------------------------------------------------------------ */

/** 返回解密后的访问密钥；未设置或无法解密时返回空串。 */
export function getSubscriptionAccessToken(name) {
  const row = db
    .prepare('SELECT secret_encrypted FROM subscription_access_tokens WHERE name = ?')
    .get(String(name));
  if (!row) return '';
  return decryptSecret(row.secret_encrypted) || '';
}

export function hasSubscriptionAccessToken(name) {
  return Boolean(
    db
      .prepare('SELECT 1 AS found FROM subscription_access_tokens WHERE name = ?')
      .get(String(name)),
  );
}

export function setSubscriptionAccessToken(name, token) {
  const key = String(name);
  if (!token) {
    deleteSubscriptionAccessToken(key);
    return;
  }
  db.prepare(
    `INSERT INTO subscription_access_tokens (name, secret_encrypted, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       secret_encrypted = excluded.secret_encrypted,
       updated_at = excluded.updated_at`,
  ).run(key, encryptSecret(String(token)), new Date().toISOString());
}

export function deleteSubscriptionAccessToken(name) {
  db.prepare('DELETE FROM subscription_access_tokens WHERE name = ?').run(String(name));
}

export function renameSubscriptionAccessToken(oldName, newName) {
  const from = String(oldName);
  const to = String(newName);
  if (!from || !to || from === to) return;
  const row = db
    .prepare('SELECT secret_encrypted FROM subscription_access_tokens WHERE name = ?')
    .get(from);
  if (!row) return;
  deleteSubscriptionAccessToken(to);
  db.prepare('UPDATE subscription_access_tokens SET name = ?, updated_at = ? WHERE name = ?').run(
    to,
    new Date().toISOString(),
    from,
  );
}

export function setSetting(key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, String(value));
}

export function deleteSetting(key) {
  db.prepare('DELETE FROM settings WHERE key = ?').run(String(key));
}
