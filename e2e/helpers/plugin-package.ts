import fs from 'node:fs';
import path from 'node:path';
import type { APIRequestContext } from '@playwright/test';

/*
 * L2 插件 E2E 动态插件包构造：纯本地 zip（store）与最小插件源码，
 * 不 import src/，不写仓库文件；每个测试使用唯一插件 ID，结束后经 API 清理。
 */

const APP_VERSION = (
  JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'),
  ) as { version: string }
).version;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 只生成 store 方式 zip（满足受控解压白名单），不依赖外部库。 */
export function buildPluginZip(files: Record<string, string | Buffer>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const entries = Object.entries(files).map(([name, data]) => ({
    name,
    data: Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'),
  }));
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, entry.data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + entry.data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

export interface E2ePluginOptions {
  id: string;
  name?: string;
  version?: string;
  menuLabel?: string;
  permissions?: {
    network?: string[];
    allowPrivateNetwork?: boolean;
    hostApi?: string[];
    publicHttp?: boolean;
  };
  requiredConfig?: boolean;
  dataVersion?: number;
  entry?: string;
  uiHtml?: string;
  extraFiles?: Record<string, string>;
}

export function pluginId(prefix = 'e2e-l2'): string {
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${suffix}`.toLowerCase().replace(/[^a-z0-9-]/g, '');
}

export function defaultPluginEntry(id: string): string {
  return `
import fs from 'node:fs';
import path from 'node:path';
export async function activate(host) {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'data.txt'), 'e2e-data');
  await host.log.write({ level: 'info', message: 'e2e-plugin-activated' });
}
export async function configChanged(host) {
  try {
    const cfg = await host.config.get();
    await host.log.write({ level: 'info', message: 'e2e-config-token=' + cfg.secret });
  } catch {}
}
export async function handleApi(request) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ok: true, path: request.path, id: '${id}' }),
  };
}
export async function deactivate() {}
`;
}

export function defaultPluginUi(id: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>E2E Plugin</title></head>
<body>
<h1 id="plugin-title">E2E Plugin</h1>
<div id="plugin-theme">boot</div>
<div id="plugin-api">boot</div>
<script>
var nonce = new URLSearchParams(window.location.search).get('nonce') || '';
function setText(id, value) { document.getElementById(id).textContent = value; }
window.addEventListener('message', function (event) {
  var data = event.data;
  if (!data || data.source !== 'subdeck') return;
  if (data.type === 'subdeck:init') {
    setText('plugin-theme', 'theme=' + data.payload.theme);
    if (window.parent && data.payload.sessionKey) {
      window.parent.postMessage(
        { source: 'plugin', type: 'subdeck:token-request', nonce: nonce, sessionKey: data.payload.sessionKey },
        '*',
      );
    }
  }
  if (data.type === 'subdeck:theme') {
    setText('plugin-theme', 'theme=' + data.payload.theme);
  }
  if (data.type === 'subdeck:token') {
    fetch('/plugin-api/${id}/ping', { headers: { Authorization: 'Bearer ' + data.payload.token } })
      .then(function (response) { return response.json(); })
      .then(function (body) { setText('plugin-api', 'api=' + (body.ok === true)); })
      .catch(function () { setText('plugin-api', 'api=failed'); });
  }
});
function sendReady() {
  if (window.parent) window.parent.postMessage({ source: 'plugin', type: 'subdeck:ready', nonce: nonce }, '*');
}
if (document.readyState === 'complete') sendReady();
else window.addEventListener('load', sendReady);
</script></body></html>`;
}

export function makePluginZip(options: E2ePluginOptions): Buffer {
  const manifest = {
    apiVersion: 'host.v1',
    id: options.id,
    name: options.name || 'E2E 测试插件',
    version: options.version || '1.0.0',
    type: 'utility',
    entry: 'index.mjs',
    description: '动态生成的 E2E 测试插件',
    compatibility: { subdeck: `>=${APP_VERSION}` },
    permissions: options.permissions || {
      network: [],
      allowPrivateNetwork: false,
      hostApi: ['config.read', 'log.write'],
    },
    ui: { entry: 'ui/index.html' },
    menu: { label: options.menuLabel || 'E2E 菜单', icon: 'puzzle' },
    dataVersion: options.dataVersion || 1,
    configSchema: [
      {
        key: 'secret',
        label: '密钥',
        type: 'password',
        required: Boolean(options.requiredConfig),
      },
    ],
    configReload: 'live',
  };
  return buildPluginZip({
    'plugin.json': JSON.stringify(manifest, null, 2),
    'index.mjs': options.entry || defaultPluginEntry(options.id),
    'ui/index.html': options.uiHtml || defaultPluginUi(options.id),
    ...(options.extraFiles || {}),
  });
}

function uploadForm(zip: Buffer, fields: Record<string, string>) {
  return {
    multipart: {
      ...fields,
      package: {
        name: 'plugin.zip',
        mimeType: 'application/zip',
        buffer: zip,
      },
    },
  };
}

export async function previewPluginApi(
  api: APIRequestContext,
  zip: Buffer,
): Promise<{ status: number; data?: Record<string, any>; error?: Record<string, any> }> {
  const response = await api.post(
    '/api/v1/extensions/plugins/preview',
    uploadForm(zip, { sourceKind: 'upload' }),
  );
  const payload = (await response.json()) as {
    data?: Record<string, any>;
    error?: Record<string, any>;
  };
  return { status: response.status(), ...payload };
}

export async function installPluginApi(
  api: APIRequestContext,
  zip: Buffer,
  options: { acknowledgeRisk?: boolean } = {},
): Promise<{ status: number; data?: Record<string, any>; error?: Record<string, any> }> {
  const preview = await previewPluginApi(api, zip);
  if (preview.status !== 200 || !preview.data) {
    throw new Error(`preview failed: ${JSON.stringify(preview.error)}`);
  }
  const response = await api.post(
    '/api/v1/extensions/plugins',
    uploadForm(zip, {
      sourceKind: 'upload',
      expectedSha256: String(preview.data.archiveSha256),
      acknowledgeRisk: String(options.acknowledgeRisk !== false),
    }),
  );
  const payload = (await response.json()) as {
    data?: Record<string, any>;
    error?: Record<string, any>;
  };
  return { status: response.status(), ...payload };
}

export async function upgradePluginApi(
  api: APIRequestContext,
  id: string,
  zip: Buffer,
  fields: Record<string, string> = {},
): Promise<{ status: number; data?: Record<string, any>; error?: Record<string, any> }> {
  const preview = await previewPluginApi(api, zip);
  if (preview.status !== 200 || !preview.data) {
    throw new Error(`preview failed: ${JSON.stringify(preview.error)}`);
  }
  const response = await api.post(
    `/api/v1/extensions/plugins/${id}/upgrade`,
    uploadForm(zip, {
      sourceKind: 'upload',
      expectedSha256: String(preview.data.archiveSha256),
      acknowledgeRisk: 'true',
      ...fields,
    }),
  );
  const payload = (await response.json()) as {
    data?: Record<string, any>;
    error?: Record<string, any>;
  };
  return { status: response.status(), ...payload };
}

export async function uninstallPluginApi(api: APIRequestContext, id: string): Promise<void> {
  const detail = await api.get(`/api/v1/extensions/plugins/${id}`);
  if (detail.status() === 404) return;
  const body = (await detail.json()) as { data?: { name?: string } };
  const name = String(body.data?.name || '');
  if (!name) return;
  await api.delete(`/api/v1/extensions/plugins/${id}`, {
    data: { confirmName: name, deleteData: true },
  });
}

export async function waitCard(
  page: { getByTestId(id: string): { waitFor(options?: unknown): Promise<void> } },
  id: string,
): Promise<void> {
  await page.getByTestId(`plugin-card-${id}`).waitFor({ state: 'visible' });
}
