// settings / resources / resource_versions / ai_upstream_keys 的逐表脱敏。
import { MAX_VERSION_PAYLOAD_BYTES } from './constants.ts';
import { sha256Hex, stableStringify } from './crypto.ts';
import { looksLikeV1Ciphertext } from './crypto.ts';
import {
  isPublicModelName,
  mapName,
  mapModelName,
  mapSecret,
  mapToken,
  sanitizeApiPath,
  sanitizeUrl,
  sanitizeUrlTemplate,
} from './deterministic.ts';
import { isSensitiveKey } from './key-policy.ts';
import { SAFE_ENUM_VALUES, isFixedPreservedScalar, sanitizeJsonText } from './json-sanitize.ts';
import { isStrictSentinel } from './sentinel.ts';
import { mapNameColumn, newOutput, parseJson, setColumn, setEncrypted } from './mask-helpers.ts';
import type { MaskHelperContext, MaskOutput } from './mask-helpers.ts';
import { sanitizeRawContent } from './mask-raw-content.ts';

const SECRET_SETTING_KEY_RE = /(cipher)/i;
const URL_SETTING_KEY_RE = /(^|_)(url|endpoint|host)$/i;
const ENDPOINT_FIELDS = new Set(['type', 'path', 'method']);
const ENDPOINT_TYPE_RE = /^[A-Za-z0-9._-]{1,32}$/;
const ENDPOINT_METHOD_RE = /^[A-Z]{1,10}$/;
// src/client-guide.js 的固定客户端家族；标签是用户自定义显示名，必须映射。
const CLIENT_LABEL_FAMILIES = new Set([
  'mihomo',
  'singbox',
  'tvbox',
  'legado',
  'claude',
  'browser',
  'unknown',
]);
const CLIENT_LABEL_FIELDS = new Set(['family', 'label', 'confirmed']);

type JsonObject = Record<string, unknown>;

interface ResourceMeta {
  kind: string;
  ruleType: string;
  behavior: string;
  format: string;
}

interface SettingsConsistency {
  mapKnownName(value: unknown, seed?: string): string;
  mapKnownSlug(value: unknown, seed: string): string;
  familySlug(): string;
  resourceMeta(id: unknown): ResourceMeta | null;
}

interface SettingsMaskContext extends MaskHelperContext {
  consistency: SettingsConsistency;
  bumpClass(name: string, count?: number): void;
  note(table: string, message: string): void;
  allowedClear(name: string): void;
}

interface SanitizedClientLabel {
  family: string;
  label: string;
  confirmed: boolean;
}

interface EndpointEntry {
  type: string;
  path: string;
  method: string;
}

interface VersionPayload {
  v: number;
  kind: string;
  fixture: boolean;
  ruleType?: string;
  behavior?: string;
  format?: string;
  content?: string;
  ai?: { allowPrivate: boolean; auth: string; pad: string };
}

// client_labels 是 [{ family, label, confirmed }]：家族/布尔形状可保留，
// label 一律走跨表名称映射；非数组/畸形条目/混合文本整值 fail-closed。
function sanitizeClientLabels(
  value: string,
  seed: string,
  ctx: SettingsMaskContext,
): SanitizedClientLabel[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const labels: SanitizedClientLabel[] = [];
  for (let index = 0; index < parsed.length; index += 1) {
    const item: JsonObject = parsed[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const family = String(item.family ?? '');
    const label = typeof item.label === 'string' ? item.label : '';
    if (!CLIENT_LABEL_FAMILIES.has(family) || !label) return null;
    const extra = Object.keys(item).filter((field) => !CLIENT_LABEL_FIELDS.has(field));
    if (extra.length) {
      ctx.bumpClass('setting_label_extra_field', extra.length);
      ctx.allowedClear('settings.client_labels');
    }
    if (typeof item.confirmed !== 'boolean') {
      ctx.bumpClass('setting_label_confirmed');
      ctx.allowedClear('settings.client_labels');
    }
    labels.push({
      family,
      label: isStrictSentinel(label)
        ? label
        : ctx.consistency.mapKnownName(label, `${seed}:${index}`),
      confirmed: typeof item.confirmed === 'boolean' ? item.confirmed : false,
    });
  }
  return labels;
}

function maskClientLabels(
  value: string,
  row: JsonObject,
  out: MaskOutput,
  ctx: SettingsMaskContext,
) {
  const labels = sanitizeClientLabels(value, `setting:client_labels:${value.length}`, ctx);
  if (!labels) {
    ctx.bumpClass('setting_free_text');
    ctx.allowedClear('settings.client_labels');
    setColumn(
      row,
      out,
      'value',
      mapName(`setting:client_labels:${value.length}`, value.length),
      'M',
    );
    return;
  }
  setColumn(row, out, 'value', JSON.stringify(labels), 'M');
}

function maskAiModelSetting(
  value: string,
  row: JsonObject,
  out: MaskOutput,
  ctx: SettingsMaskContext,
) {
  if (isStrictSentinel(value) || isPublicModelName(value)) return;
  ctx.bumpClass('name');
  setColumn(row, out, 'value', mapName(`setting:ai_model:${value.length}`, value.length), 'M');
}

function maskSettingValue(
  key: string,
  value: string,
  row: JsonObject,
  out: MaskOutput,
  ctx: SettingsMaskContext,
) {
  if (!value) return;
  if (key === 'ai_holiday_overrides') {
    const parsed = parseJson(value) as JsonObject;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.source) {
      const source = mapSecret(`setting:${key}:source:${String(parsed.source).length}`, 'source');
      setColumn(row, out, 'value', JSON.stringify({ ...parsed, source }), 'M');
    }
    return;
  }
  if (key === 'client_labels') {
    maskClientLabels(value, row, out, ctx);
    return;
  }
  if (key === 'ai_model') {
    maskAiModelSetting(value, row, out, ctx);
    return;
  }
  if (looksLikeV1Ciphertext(value)) {
    setEncrypted(row, out, ctx, 'value', 'setting', `setting:${key}`);
    return;
  }
  if (isSensitiveKey(key) || SECRET_SETTING_KEY_RE.test(key)) {
    setColumn(row, out, 'value', '', 'C');
    ctx.bumpClass('plaintext_token');
    return;
  }
  if (URL_SETTING_KEY_RE.test(key)) {
    ctx.bumpClass('url');
    setColumn(row, out, 'value', sanitizeUrl(value, `setting:${key}:${value.length}`), 'S');
    return;
  }
  if (isStrictSentinel(value)) return;
  if (SAFE_ENUM_VALUES.has(value.toLowerCase())) return;
  if (isFixedPreservedScalar(value)) return;
  if (/^https?:\/\/\S+$/i.test(value)) {
    ctx.bumpClass('url');
    setColumn(row, out, 'value', sanitizeUrl(value, `setting:${key}:${value.length}`), 'S');
    return;
  }
  // R7：未知 settings 自由文本不再原样复制；整值映射，避免用户自定义
  // 标签、模型名、设备名等进入夹具。
  ctx.bumpClass('setting_free_text');
  ctx.allowedClear(`settings.${key}`);
  setColumn(row, out, 'value', mapName(`setting:${key}:${value.length}`, value.length), 'M');
}

function maskSettingRow(row: JsonObject, out: MaskOutput, ctx: SettingsMaskContext) {
  const key = String(row.key || '');
  const value = String(row.value ?? '');
  if (key === 'password_hash') {
    if (value) ctx.bumpClass('password_hash');
    setColumn(row, out, 'value', '', 'C');
    return;
  }
  if (key === 'admin_username') {
    setColumn(row, out, 'value', 'admin', 'M');
    return;
  }
  if (key === 'ai_api_key' || key === 'family_status_page_token_cipher') {
    setEncrypted(
      row,
      out,
      ctx,
      'value',
      key === 'ai_api_key' ? 'ai-key' : 'status-token',
      `setting:${key}`,
    );
    return;
  }
  if (maskUrlSettingKey(key, value, row, out, ctx)) return;
  maskSettingValue(key, value, row, out, ctx);
}

function maskUrlSettingKey(
  key: string,
  value: string,
  row: JsonObject,
  out: MaskOutput,
  ctx: SettingsMaskContext,
): boolean {
  if (key === 'family_status_page_slug') {
    if (value) {
      ctx.bumpClass('name');
      const mapped = ctx.consistency.familySlug();
      setColumn(row, out, 'value', mapped || 'status-fixture', 'M');
    }
    return true;
  }
  if (key === 'public_base_url') {
    if (value) {
      ctx.bumpClass('url');
      setColumn(row, out, 'value', 'https://subdeck.example.test', 'S');
    }
    return true;
  }
  if (key === 'ai_base_url') {
    if (value) {
      ctx.bumpClass('url');
      setColumn(row, out, 'value', 'https://ai.example.test', 'S');
    }
    return true;
  }
  if (key === 'web_search_endpoint') {
    if (value) {
      ctx.bumpClass('url');
      setColumn(row, out, 'value', 'https://search.example.test', 'S');
    }
    return true;
  }
  if (key === 'icp_number') {
    if (value) setColumn(row, out, 'value', '京ICP备00000000号-1', 'S');
    return true;
  }
  if (key === 'police_number') {
    if (value) setColumn(row, out, 'value', '京公网安备11000000000000号', 'S');
    return true;
  }
  return false;
}

export function maskSettings(row: JsonObject, ctx: SettingsMaskContext) {
  const out = newOutput();
  maskSettingRow(row, out, ctx);
  return out;
}

function fallbackContent(kind: string) {
  if (kind === 'legado_book_source') return '[]';
  if (kind === 'tvbox_json') return '{"sites":[],"lives":[],"urls":[]}';
  return '';
}

function maskContent(row: JsonObject, out: MaskOutput, ctx: SettingsMaskContext) {
  const kind = String(row.kind || '');
  const text = String(row.content ?? '');
  if (!text) return;
  const seed = `resource-content:${row.id}`;
  const jsonKind = kind === 'tvbox_json' || kind === 'legado_book_source' || kind === 'ai_model';
  if (jsonKind) {
    const result = sanitizeJsonText(text, seed, ctx, fallbackContent(kind));
    setColumn(row, out, 'content', result.value, result.parsed ? 'M/S' : 'C');
    if (!result.parsed) {
      ctx.note('resources', 'content 解析失败，已替换为最小结构');
      ctx.allowedClear('resources.content');
    }
    return;
  }
  const result = sanitizeRawContent({ kind, text, seed, ctx });
  setColumn(row, out, 'content', result.value, result.failClosed ? 'C' : 'M/S');
  if (result.failClosed) {
    ctx.note('resources', 'content 无法可靠解析，已按 fail-closed 清空');
    ctx.allowedClear('resources.content');
  }
}

function maskAiModel(row: JsonObject, out: MaskOutput, ctx: SettingsMaskContext) {
  const value = String(row.ai_model ?? '');
  if (!value) return;
  if (isPublicModelName(value)) return;
  ctx.bumpClass('name');
  setColumn(row, out, 'ai_model', mapName(`resource-ai-model:${row.id}`, value.length), 'M');
}

const AI_MODEL_TYPES = new Set([
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
]);
const AI_MODEL_CAPABILITIES = new Set([
  'text',
  'vision',
  'audio_in',
  'video_in',
  'audio_out',
  'image_out',
  'video_out',
  'tool_call',
  'json',
  'stream',
  'reasoning',
  'search',
  'voice_clone',
]);
const AI_MODEL_ENTRY_FIELDS = new Set([
  'model',
  'upstream',
  'enabled',
  'type',
  'capabilities',
  'typeConfig',
]);

/*
 * 资源内模型列表（AI 多模型 P1a）：model/upstream 是用户自定义模型名，按公开
 * 模型名白名单保留、其余映射；type/capabilities 只保留合法枚举；typeConfig 走
 * 通用 JSON 清洗；未知字段丢弃。空值写 []，损坏 fail-closed 清空并计数。
 */
function maskAiModels(row: JsonObject, out: MaskOutput, ctx: SettingsMaskContext) {
  const raw = String(row.ai_models ?? '');
  if (!raw.trim()) {
    setColumn(row, out, 'ai_models', '[]', 'S');
    return;
  }
  const parsed = parseJson(raw);
  if (!Array.isArray(parsed)) {
    setColumn(row, out, 'ai_models', '[]', 'C');
    ctx.note('resources', 'ai_models 解析失败，已清空');
    ctx.allowedClear('resources.ai_models');
    return;
  }
  let dropped = 0;
  const entries = parsed.map((item: JsonObject, index: number) => {
    const entry: JsonObject = item && typeof item === 'object' && !Array.isArray(item) ? item : {};
    for (const key of Object.keys(entry)) {
      if (!AI_MODEL_ENTRY_FIELDS.has(key)) dropped += 1;
    }
    const model = String(entry.model ?? '').trim();
    const upstream = String(entry.upstream ?? '').trim();
    const type = String(entry.type ?? '')
      .trim()
      .toLowerCase();
    const capabilities = Array.isArray(entry.capabilities)
      ? entry.capabilities
          .map((value: unknown) => String(value ?? '').trim())
          .filter((value) => AI_MODEL_CAPABILITIES.has(value))
      : [];
    const typeConfigSource =
      entry.typeConfig && typeof entry.typeConfig === 'object' && !Array.isArray(entry.typeConfig)
        ? JSON.stringify(entry.typeConfig)
        : '{}';
    const typeConfigResult = sanitizeJsonText(
      typeConfigSource,
      `resource-ai-models:${row.id}:${index}:typeConfig`,
      ctx,
      '{}',
    );
    const typeConfig: unknown = typeConfigResult.parsed ? JSON.parse(typeConfigResult.value) : {};
    return {
      model: mapModelName(model, `resource-ai-model:${row.id}:${index}:model`),
      upstream: mapModelName(upstream, `resource-ai-model:${row.id}:${index}:upstream`),
      enabled: entry.enabled !== false,
      type: AI_MODEL_TYPES.has(type) ? type : '',
      capabilities,
      typeConfig,
    };
  });
  if (dropped) {
    ctx.note('resources', 'ai_models 仅保留声明字段，其余字段已丢弃');
    ctx.allowedClear('resources.ai_models');
  }
  setColumn(row, out, 'ai_models', JSON.stringify(entries), 'S');
}

function maskAiEndpoints(row: JsonObject, out: MaskOutput, ctx: SettingsMaskContext) {
  const value = String(row.ai_endpoints ?? '');
  if (!value) return;
  const parsed = parseJson(value);
  if (!Array.isArray(parsed)) {
    setColumn(row, out, 'ai_endpoints', '[]', 'C');
    ctx.note('resources', 'ai_endpoints 解析失败，已清空');
    ctx.allowedClear('resources.ai_endpoints');
    return;
  }
  let dropped = 0;
  let extras = 0;
  const sanitized: EndpointEntry[] = [];
  parsed.forEach((item: JsonObject, index: number) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      dropped += 1;
      return;
    }
    const type = typeof item.type === 'string' ? item.type.trim() : '';
    const path = typeof item.path === 'string' ? item.path.trim() : '';
    if (!type || !path) {
      dropped += 1;
      return;
    }
    const method = typeof item.method === 'string' ? item.method.trim().toUpperCase() : '';
    const safeType = ENDPOINT_TYPE_RE.test(type)
      ? type
      : mapName(`resource-endpoint:${row.id}:${index}:type`, type.length);
    if (safeType !== type) ctx.bumpClass('endpoint_type');
    if (!ENDPOINT_METHOD_RE.test(method)) ctx.bumpClass('endpoint_method');
    const extraFields = Object.keys(item).filter((field) => !ENDPOINT_FIELDS.has(field));
    if (extraFields.length) {
      extras += extraFields.length;
      ctx.bumpClass('endpoint_extra_field', extraFields.length);
    }
    sanitized.push({
      type: safeType,
      path: sanitizeApiPath(path, `resource-endpoint:${row.id}:${index}`),
      method: ENDPOINT_METHOD_RE.test(method) ? method : 'POST',
    });
  });
  if (dropped || extras) {
    ctx.allowedClear('resources.ai_endpoints');
    ctx.bumpClass('endpoint_dropped', dropped);
    ctx.note('resources', 'ai_endpoints 仅保留 type/path/method，其余字段与非法项已丢弃');
  }
  setColumn(row, out, 'ai_endpoints', JSON.stringify(sanitized), 'S');
}

function maskJsonColumn(
  row: JsonObject,
  out: MaskOutput,
  column: string,
  ctx: SettingsMaskContext,
) {
  const value = String(row[column] ?? '');
  if (!value) return;
  const result = sanitizeJsonText(value, `resource:${row.id}:${column}`, ctx, '{}');
  if (!result.parsed) {
    ctx.note('resources', `${column} 解析失败，已替换为 {}`);
    ctx.allowedClear(`resources.${column}`);
  }
  setColumn(row, out, column, result.value, result.parsed ? 'S' : 'C');
}

function maskResourceContentColumns(row: JsonObject, out: MaskOutput, ctx: SettingsMaskContext) {
  if (row.source_url) {
    ctx.bumpClass('url');
    setColumn(
      row,
      out,
      'source_url',
      sanitizeUrl(row.source_url, `resource-source:${row.id}`),
      'S',
    );
  }
  if (row.access_token) {
    ctx.bumpClass('plaintext_token');
    setColumn(row, out, 'access_token', mapToken(`resource-token:${row.id}`), 'S');
  }
  if (row.ai_key) setEncrypted(row, out, ctx, 'ai_key', 'ai-key', `resource-ai-key:${row.id}`);
  if (row.ai_base_url) {
    ctx.bumpClass('url');
    setColumn(row, out, 'ai_base_url', sanitizeUrl(row.ai_base_url, `resource-ai:${row.id}`), 'S');
  }
  maskAiEndpoints(row, out, ctx);
  maskJsonColumn(row, out, 'ai_type_config', ctx);
  maskJsonColumn(row, out, 'ai_limits', ctx);
  if (row.tvbox_epg_template) {
    ctx.bumpClass('url');
    setColumn(
      row,
      out,
      'tvbox_epg_template',
      sanitizeUrlTemplate(row.tvbox_epg_template, `resource-epg:${row.id}`),
      'S',
    );
  }
  if (row.tvbox_logo_template) {
    ctx.bumpClass('url');
    setColumn(
      row,
      out,
      'tvbox_logo_template',
      sanitizeUrlTemplate(row.tvbox_logo_template, `resource-logo:${row.id}`),
      'S',
    );
  }
  if (row.source_error) {
    setColumn(row, out, 'source_error', '', 'C');
    ctx.allowedClear('resources.source_error');
  }
}

export function maskResources(row: JsonObject, ctx: SettingsMaskContext) {
  const out = newOutput();
  setColumn(
    row,
    out,
    'slug',
    ctx.consistency.mapKnownSlug(row.slug, `resource-slug:${row.id}`),
    'M',
  );
  mapNameColumn(row, out, 'name', `resource-name:${row.id}`, ctx);
  mapNameColumn(row, out, 'description', `resource-description:${row.id}`, ctx);
  maskAiModel(row, out, ctx);
  maskAiModels(row, out, ctx);
  maskContent(row, out, ctx);
  maskResourceContentColumns(row, out, ctx);
  return out;
}

function buildVersionPayload(
  row: JsonObject,
  meta: ResourceMeta | null,
): { payload: VersionPayload | null; truncated: boolean } {
  const target = Math.max(0, Number(row.content_bytes) || 0);
  if (target > MAX_VERSION_PAYLOAD_BYTES) return { payload: null, truncated: true };
  const kind = meta?.kind || 'raw';
  if (kind === 'ai_model') {
    const ai = { allowPrivate: false, auth: 'none', pad: '' };
    const baseLength = Buffer.byteLength(stableStringify(ai), 'utf8');
    const padLength = target - baseLength;
    if (padLength < 0) return { payload: null, truncated: true };
    ai.pad = 'x'.repeat(padLength);
    return { payload: { v: 1, kind, fixture: true, ai }, truncated: false };
  }
  const payload: VersionPayload = { v: 1, kind, fixture: true };
  if (kind === 'rules' && meta) {
    payload.ruleType = meta.ruleType || 'proxy';
    payload.behavior = meta.behavior || 'classical';
    payload.format = meta.format || 'text';
  }
  payload.content = 'x'.repeat(target);
  return { payload, truncated: false };
}

export function maskResourceVersions(row: JsonObject, ctx: SettingsMaskContext) {
  const out = newOutput();
  const meta = ctx.consistency.resourceMeta(row.resource_id);
  const built = buildVersionPayload(row, meta);
  let hashSource: string;
  if (!built.payload) {
    ctx.note('resource_versions', 'payload 无法等长构造，已清空并计数');
    ctx.allowedClear('resource_versions.payload_encrypted');
    setColumn(row, out, 'payload_encrypted', '', 'C');
    hashSource = stableStringify({ v: 1, kind: meta?.kind || 'raw', fixture: true, cleared: true });
  } else {
    ctx.bumpClass('v1_ciphertext');
    hashSource = stableStringify(built.payload);
    setColumn(row, out, 'payload_encrypted', ctx.encrypt(JSON.stringify(built.payload)), 'E');
  }
  ctx.bumpClass('hash');
  setColumn(row, out, 'content_hash', sha256Hex(hashSource), 'R');
  if (row.actor) setColumn(row, out, 'actor', mapSecret(`resource-actor:${row.id}`, 'actor'), 'M');
  return out;
}

export function maskAiUpstreamKeys(row: JsonObject, ctx: SettingsMaskContext) {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `ai-key-name:${row.id}`, ctx);
  setEncrypted(row, out, ctx, 'key_cipher', 'upstream-key', `ai-key:${row.id}`);
  const synthetic = mapToken(`ai-key-plain:${row.id}`);
  if (row.key_prefix) {
    setColumn(row, out, 'key_prefix', `${synthetic.slice(0, 4)}…${synthetic.slice(-4)}`, 'R');
  }
  return out;
}

export function maskAiUsageCounters() {
  return newOutput();
}
