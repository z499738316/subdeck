import { ROUTES } from '../contracts/b4-status-pages-contracts.js';
import { adminUsername, sendData, writeAudit } from './b3b-helpers.js';
import { registerContractRoutes } from './b4-route-utils.js';

/* 3.0-B4 status-pages 管理路由；写/动作/reveal 30/min。 */

const RATE_WRITE = { max: 30, windowMs: 60_000, key: 'ip' };

async function handleGet(context, request, reply) {
  return sendData(reply, context.b4.statusPages.get().view);
}

async function handleUpdate(context, request, reply) {
  const result = context.b4.statusPages.update(request.body || {});
  writeAudit(
    context,
    request,
    'status_page.update',
    {
      targetType: 'monitor',
      detail: {
        enabled: result.view.enabled,
        tokenRequired: result.view.tokenRequired,
        resetSlug: result.resetSlug,
        rotatedToken: result.rotatedToken,
      },
    },
    await adminUsername(context),
  );
  return sendData(reply, result.view);
}

async function handleReveal(context, request, reply) {
  const result = context.b4.statusPages.reveal();
  writeAudit(
    context,
    request,
    'status_page.reveal_token',
    { targetType: 'monitor', detail: {} },
    await adminUsername(context),
  );
  return sendData(reply, { token: result.token });
}

async function handleRotate(context, request, reply) {
  const result = context.b4.statusPages.rotateToken();
  writeAudit(
    context,
    request,
    'status_page.rotate_token',
    { targetType: 'monitor', detail: {} },
    await adminUsername(context),
  );
  return sendData(reply, result.view);
}

async function handleResetSlug(context, request, reply) {
  const result = context.b4.statusPages.resetSlug();
  writeAudit(
    context,
    request,
    'status_page.reset_slug',
    { targetType: 'monitor', detail: {} },
    await adminUsername(context),
  );
  return sendData(reply, result.view);
}

const STATUS_PAGE_OPERATIONS = {
  statusPagesGet: { handler: handleGet },
  statusPagesUpdate: { handler: handleUpdate, config: { rateLimit: RATE_WRITE } },
  statusPagesRevealToken: { handler: handleReveal, config: { rateLimit: RATE_WRITE } },
  statusPagesRotateToken: { handler: handleRotate, config: { rateLimit: RATE_WRITE } },
  statusPagesResetSlug: { handler: handleResetSlug, config: { rateLimit: RATE_WRITE } },
};

function operationsFor(context) {
  return Object.fromEntries(
    Object.entries(STATUS_PAGE_OPERATIONS).map(([key, value]) => [
      key,
      { ...value, handler: (request, reply) => value.handler(context, request, reply) },
    ]),
  );
}

export function registerB4StatusPagesRoutes(app, context) {
  registerContractRoutes(app, ROUTES, operationsFor(context));
}
