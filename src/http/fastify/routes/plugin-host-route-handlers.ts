/* L2 插件管理路由处理器：预览/安装/升级/检查更新与简单动作。 */
import type { PackageInput } from '../../../modules/plugin-host/package-flow.js';
import { sendData } from './route-helpers.js';
import {
  BASE,
  auditMetaOf,
  denyPatRequest,
  gitPackageFromBody,
  parseBoolString,
  readMultipart,
  serviceOf,
  validation,
} from './plugin-host-route-helpers.js';
import type { ReplyLike, RequestLike, RouteContext } from './plugin-host-route-helpers.js';

export async function previewHandler(
  context: RouteContext,
  request: RequestLike,
  reply: ReplyLike,
) {
  await denyPatRequest(context, request);
  const contentType = String(request.headers?.['content-type'] || '').toLowerCase();
  let input: PackageInput;
  if (contentType.startsWith('multipart/form-data')) {
    const { fields, file } = await readMultipart(request);
    if (!file) validation([{ path: 'package', message: '缺少插件包文件' }]);
    if (fields.sourceKind !== 'upload')
      validation([{ path: 'sourceKind', message: '来源必须为 upload' }]);
    input = {
      kind: 'upload',
      bytes: (file as { bytes: Buffer }).bytes,
      fileName: (file as { fileName: string }).fileName,
      ...(fields.sha256 || fields.expectedSha256
        ? { expectedSha256: fields.sha256 || fields.expectedSha256 }
        : {}),
    };
  } else {
    const body = gitPackageFromBody(request.body, { requireRepo: true });
    input = {
      kind: 'git',
      repoUrl: body.repoUrl,
      ...(body.path !== undefined ? { path: body.path } : {}),
      ...(body.ref !== undefined ? { ref: body.ref } : {}),
    };
  }
  return sendData(reply, await serviceOf(context).preview(input));
}

export async function installHandler(
  context: RouteContext,
  request: RequestLike,
  reply: ReplyLike,
) {
  await denyPatRequest(context, request);
  const meta = await auditMetaOf(context, request);
  const contentType = String(request.headers?.['content-type'] || '').toLowerCase();
  if (contentType.startsWith('multipart/form-data')) {
    const { fields, file } = await readMultipart(request);
    if (!file) validation([{ path: 'package', message: '缺少插件包文件' }]);
    const input: PackageInput = {
      kind: 'upload',
      bytes: (file as { bytes: Buffer }).bytes,
      fileName: (file as { fileName: string }).fileName,
      ...(fields.expectedSha256 ? { expectedSha256: fields.expectedSha256 } : {}),
    };
    const flags = { acknowledgeRisk: parseBoolString(fields.acknowledgeRisk, 'acknowledgeRisk') };
    const detail = await serviceOf(context).install(input, flags, meta);
    reply.header('Location', `${BASE}/${detail.id}`);
    return sendData(reply, detail, 201);
  }
  const built = gitPackageFromBody(request.body, { requireRepo: true });
  const input: PackageInput = {
    kind: 'git',
    repoUrl: built.repoUrl,
    ...(built.path !== undefined ? { path: built.path } : {}),
    ...(built.ref !== undefined ? { ref: built.ref } : {}),
    ...(built.expectedCommit !== undefined ? { expectedCommit: built.expectedCommit } : {}),
  };
  const detail = await serviceOf(context).install(
    input,
    { acknowledgeRisk: built.flags.acknowledgeRisk },
    meta,
  );
  reply.header('Location', `${BASE}/${detail.id}`);
  return sendData(reply, detail, 201);
}

export async function upgradeHandler(
  context: RouteContext,
  request: RequestLike,
  reply: ReplyLike,
) {
  await denyPatRequest(context, request);
  const meta = await auditMetaOf(context, request);
  const id = request.params.id;
  const contentType = String(request.headers?.['content-type'] || '').toLowerCase();
  if (contentType.startsWith('multipart/form-data')) {
    const { fields, file } = await readMultipart(request);
    if (!file) validation([{ path: 'package', message: '缺少插件包文件' }]);
    const input: PackageInput = {
      kind: 'upload',
      bytes: (file as { bytes: Buffer }).bytes,
      fileName: (file as { fileName: string }).fileName,
      ...(fields.expectedSha256 ? { expectedSha256: fields.expectedSha256 } : {}),
    };
    const flags = {
      acknowledgeRisk: parseBoolString(fields.acknowledgeRisk, 'acknowledgeRisk'),
      acknowledgePermissions: parseBoolString(
        fields.acknowledgePermissions,
        'acknowledgePermissions',
      ),
      preUpgradeBackup: parseBoolString(fields.preUpgradeBackup, 'preUpgradeBackup'),
    };
    return sendData(reply, await serviceOf(context).upgrade(id, input, flags, meta));
  }
  const built = gitPackageFromBody(request.body, { requireRepo: false });
  const input: PackageInput = {
    kind: 'git',
    repoUrl: built.repoUrl || '',
    ...(built.path !== undefined ? { path: built.path } : {}),
    ...(built.ref !== undefined ? { ref: built.ref } : {}),
    ...(built.expectedCommit !== undefined ? { expectedCommit: built.expectedCommit } : {}),
  };
  return sendData(reply, await serviceOf(context).upgrade(id, input, built.flags, meta));
}

export async function checkUpdatesHandler(
  context: RouteContext,
  request: RequestLike,
  reply: ReplyLike,
) {
  await denyPatRequest(context, request);
  const meta = await auditMetaOf(context, request);
  return sendData(reply, await serviceOf(context).checkUpdates(request.body, meta));
}

export function simpleHandler(action: 'start' | 'stop' | 'restart' | 'enable' | 'disable') {
  return async (context: RouteContext, request: RequestLike, reply: ReplyLike) => {
    await denyPatRequest(context, request);
    const meta = await auditMetaOf(context, request);
    return sendData(reply, await serviceOf(context)[action](request.params.id, meta));
  };
}
