/*
 * AI 能力注册表启动同步（Phase 1 批次 1）：
 * 路由全部注册完成后，对 routeManifest 全量 `/api/v1` 路由执行 AI 暴露校验
 * （rules.validateRouteManifestAiExposure，单一规则实现），全部通过后在单一
 * 事务内把能力声明写入 ai_workbench_capabilities（迁移 016）。
 * 任一违规抛错 = 启动失败（入口清理链兜底），不静默跳过、不降级为不暴露
 * （安全 prep T1-05 / T3-04）。
 *
 * gate:dev 的契约检查只能看到契约 registry（x-ai），看不到路由侧 config.ai；
 * 本启动校验 + npm test 的「config.ai 与 registry 深度相等」等价性测试补齐
 * 路由侧盲区（安全 prep T2-01 路径甲）。
 */
import { API_ROUTES } from '../http/fastify/contracts/index.js';
import type { PlatformDatabase } from '../types/db.js';
import {
  capabilitySchemaHash,
  canonicalInputSchema,
  syncCapabilityRegistry,
  type CapabilitySyncResult,
  type DeclaredCapability,
} from '../modules/ai-workbench/registry.js';
import {
  API_V1_PREFIX,
  collectNonRouteCapabilityViolations,
  stripRouteConstraints,
  validateRouteManifestAiExposure,
  type AiCapabilityDeclaration,
  type AiCapabilityRisk,
  type OperationIdResolver,
} from '../modules/ai-workbench/rules.js';
import {
  nonRouteCapabilityInputs,
  listTriggersDeclaredCapability,
  nonRouteDeclaredCapabilities,
} from '../modules/ai-workbench/declaration-non-route.js';

/** routeManifest 条目的结构化投影（不依赖 Fastify 类型）。 */
export interface CapabilityManifestEntry {
  url: string;
  methods: readonly unknown[];
  config?: unknown;
}

/** 从 app.routeManifest 提取校验输入（组合根持有清单，模块不 import http）。 */
export function capabilityManifestEntries(
  manifest: readonly { url: string; methods: unknown[]; config: unknown }[],
): CapabilityManifestEntry[] {
  return manifest.map((entry) => ({
    url: entry.url,
    methods: Array.isArray(entry.methods) ? entry.methods : [],
    config: entry.config,
  }));
}

function operationIdFromRegistry(method: string, path: string): string | undefined {
  const normalized = method.toUpperCase();
  const found = API_ROUTES.find(
    (route: { method: string; path: string; operationId: string }) =>
      route.method === normalized && route.path === path,
  );
  return found?.operationId;
}

function configRecord(config: unknown): Record<string, unknown> {
  return config && typeof config === 'object' && !Array.isArray(config)
    ? (config as Record<string, unknown>)
    : {};
}

/** 从校验通过的路由清单构造落库声明（ai 对象 → DeclaredCapability）。 */
function collectDeclaredCapabilities(
  entries: readonly CapabilityManifestEntry[],
  resolveOperationId: OperationIdResolver,
): DeclaredCapability[] {
  const declared: DeclaredCapability[] = [];
  for (const entry of entries) {
    const url = entry.url;
    // 与门禁、启动校验三处一致：非 /api/v1 路由携带 config.ai 已被校验拒绝，
    // 到这里只可能是无声明或 false，永不落库（T1-04）。
    if (!url.startsWith(API_V1_PREFIX)) continue;
    const config = configRecord(entry.config);
    if (config.external === true) continue;
    const ai = config.ai;
    if (!ai || ai === false || typeof ai !== 'object' || Array.isArray(ai)) continue;
    const declaration = ai as AiCapabilityDeclaration;
    const method = String(entry.methods[0] ?? '').toUpperCase();
    const path = stripRouteConstraints(url);
    const operationId = resolveOperationId(method, path);
    if (!operationId) continue;
    const inputSchema = canonicalInputSchema(declaration.inputSchema);
    declared.push({
      toolName: String(declaration.tool),
      operationId,
      method,
      path,
      description: String(declaration.description),
      inputSchemaJson: JSON.stringify(inputSchema),
      risk: declaration.risk as AiCapabilityRisk,
      elevated: declaration.elevated === true,
      schemaHash: capabilitySchemaHash(declaration),
      source: 'route',
    });
  }
  return declared;
}

/**
 * 跨源不相交校验的对照集合（MAJ-3 收紧：红线为「registry 全部 operationId」）——
 * operationId 取契约 registry 全量操作（含非能力操作），tool 只取带 ai 对象的路由能力
 * （无能力声明的操作 tool 记为空串、只参与 operationId 对照）；从契约 registry 派生，不写死。
 */
function routeCapabilityIdentities(): Array<{ operationId: string; tool: string }> {
  return API_ROUTES.map((route) => {
    const ai = (route as { ai?: unknown }).ai;
    const tool =
      ai && typeof ai === 'object' && typeof (ai as { tool?: unknown }).tool === 'string'
        ? (ai as { tool: string }).tool
        : '';
    return { operationId: String((route as { operationId?: unknown }).operationId ?? ''), tool };
  });
}

/**
 * MIN-5（批次 2）：启动期 registry ↔ 路由等价比较。
 * 门禁只看契约 registry，对路由侧 config.ai 是盲的（路径甲盲区）——
 * 在启动收口处对每个 /api/v1 非外部路由做两侧声明的深度相等比较，
 * 任一侧漂移即拒绝启动（与门禁 compareCommitted、npm test 等价性用例互补）。
 */
function assertRegistryRouteEquivalence(entries: readonly CapabilityManifestEntry[]): void {
  const drifts: string[] = [];
  for (const entry of entries) {
    const url = entry.url;
    if (!url.startsWith(API_V1_PREFIX)) continue;
    const config = configRecord(entry.config);
    if (config.external === true) continue;
    const method = String(entry.methods[0] ?? '').toUpperCase();
    const path = stripRouteConstraints(url);
    const found = API_ROUTES.find(
      (route: { method: string; path: string; ai?: unknown; aiReason?: string }) =>
        route.method === method && route.path === path,
    );
    const configAi = config.ai;
    const registryAi = found?.ai;
    const sameAi = JSON.stringify(configAi ?? null) === JSON.stringify(registryAi ?? null);
    const sameReason = (config.aiReason ?? '') === (found?.aiReason ?? '');
    if (!found || !sameAi || !sameReason) {
      drifts.push(
        `${method} ${path}：路由侧 config.ai/aiReason 与契约 registry 声明不一致（启动失败）`,
      );
    }
  }
  if (drifts.length > 0) {
    throw new Error(`AI 暴露声明两侧漂移（${drifts.length} 处），拒绝启动：\n${drifts.join('\n')}`);
  }
}

/**
 * 校验 + 落库（同一次调用内先全量校验、后单事务写入）。
 * `resolveOperationId` 默认反查契约 registry；测试可注入替身。
 */
export function syncCapabilitiesFromManifest({
  entries,
  db,
  now = Date.now(),
  resolveOperationId = operationIdFromRegistry,
}: {
  entries: readonly CapabilityManifestEntry[];
  db: PlatformDatabase;
  now?: number;
  resolveOperationId?: OperationIdResolver;
}): CapabilitySyncResult {
  const violations = validateRouteManifestAiExposure(entries, resolveOperationId);
  if (violations.length > 0) {
    throw new Error(
      `AI 能力声明校验失败（${violations.length} 处），拒绝启动：\n${violations.join('\n')}`,
    );
  }
  // MIN-5：registry ↔ 路由两侧等价（默认反查下执行；测试注入替身时跳过——
  // 替身只提供 operationId，不代表 registry 声明）。
  if (resolveOperationId === operationIdFromRegistry) {
    assertRegistryRouteEquivalence(entries);
  }
  const declared = [
    ...collectDeclaredCapabilities(entries, resolveOperationId),
    ...nonRouteDeclaredCapabilities(),
    listTriggersDeclaredCapability(),
  ];
  // 非路由声明的启动校验（T1-01 检查点之二）：与路由声明同一规则 + 跨源不相交；
  // 任一违规即启动失败（fail-closed，能力表零写入）。
  const nonRouteViolations = collectNonRouteCapabilityViolations(
    nonRouteCapabilityInputs(),
    routeCapabilityIdentities(),
  );
  if (nonRouteViolations.length > 0) {
    throw new Error(
      `非路由能力声明校验失败（${nonRouteViolations.length} 处），拒绝启动：\n${nonRouteViolations.join('\n')}`,
    );
  }
  return syncCapabilityRegistry(db, declared, now);
}

/** 入口便捷入口：直接从装配根实例取清单并同步（入口保持一行调用）。 */
export function syncCapabilitiesFromApp({
  app,
  db,
  now = Date.now(),
}: {
  app: { routeManifest: readonly { url: string; methods: unknown[]; config: unknown }[] };
  db: PlatformDatabase;
  now?: number;
}): ReturnType<typeof syncCapabilitiesFromManifest> {
  return syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(app.routeManifest),
    db,
    now,
  });
}
