/* L2 manifest 校验：字段白名单、类型/长度/正则、兼容性、权限与 configSchema。 */
import { pluginError, fieldError, validationFailure } from './errors.js';
import type { FieldError } from './errors.js';
import { HOST_API_VERSION, PLUGIN_JSON_MAX_BYTES } from './types.js';
import type { PluginManifest } from './types.js';
import {
  ALLOWED_TOP,
  isObject,
  unknownKeys,
  parseBasics,
  parseCompatAndMeta,
  parseConfigSchema,
  parsePermissions,
  parseUiAndMenu,
} from './manifest-fields.js';

export {
  parseSemver,
  compareSemver,
  isVersionHigher,
  matchesCompatibility,
} from './manifest-semver.js';
export { parseNetworkRule } from './manifest-network.js';
export { isSafeConfigPattern, configPatternMatches } from './manifest-fields.js';

export function validateManifest(
  rawJson: unknown,
  options: { currentVersion: string },
): { ok: true; manifest: PluginManifest } | { ok: false; error: ReturnType<typeof pluginError> } {
  const errors: FieldError[] = [];
  const bytes = Buffer.byteLength(JSON.stringify(rawJson ?? null), 'utf8');
  if (bytes > PLUGIN_JSON_MAX_BYTES) {
    return {
      ok: false,
      error: validationFailure(
        [fieldError('manifest', 'plugin.json 超过 64 KiB')],
        'manifest_invalid',
      ),
    };
  }
  if (!isObject(rawJson)) {
    return {
      ok: false,
      error: validationFailure(
        [fieldError('manifest', 'plugin.json 必须是对象')],
        'manifest_invalid',
      ),
    };
  }
  unknownKeys(rawJson, ALLOWED_TOP, 'manifest', errors);
  parseBasics(rawJson, errors);
  const meta = parseCompatAndMeta(rawJson, options.currentVersion, errors);
  const permissions = parsePermissions(rawJson.permissions, errors);
  const configSchema = parseConfigSchema(rawJson.configSchema, errors);
  const { ui, menu } = parseUiAndMenu(rawJson, String(rawJson.id || ''), errors);
  if (errors.length) {
    return { ok: false, error: validationFailure(errors, 'manifest_invalid') };
  }
  const manifest: PluginManifest = {
    apiVersion: HOST_API_VERSION,
    id: String(rawJson.id),
    name: String(rawJson.name),
    version: String(rawJson.version),
    type: rawJson.type as PluginManifest['type'],
    entry: String(rawJson.entry),
    description: typeof rawJson.description === 'string' ? rawJson.description : '',
    compatibility: meta.compatibility as { subdeck: string },
    permissions,
    ...(ui ? { ui } : {}),
    ...(menu ? { menu } : {}),
    dataVersion: meta.dataVersion,
    configSchema,
    configReload: meta.configReload,
  };
  return { ok: true, manifest };
}

export function invalidManifest(message: string, path = 'manifest') {
  return validationFailure([fieldError(path, message)], 'manifest_invalid');
}

export function manifestError(message: string, path = 'manifest') {
  return pluginError('manifest_invalid', { message, fieldErrors: [fieldError(path, message)] });
}

export function validateRawJsonBytes(bytes: number): void {
  if (bytes > PLUGIN_JSON_MAX_BYTES) {
    throw invalidManifest('plugin.json 超过 64 KiB');
  }
}
