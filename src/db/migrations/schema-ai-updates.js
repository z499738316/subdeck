import { db, LOG_MODULE, dbLogger } from '../connection.js';
import { errText, moduleLogger } from '../../infra/logger.js';
import { ensureColumn } from './mcp-schema.js';

/* AI 模型资源：单模型上游配置，密钥单独使用 AES-256-GCM 加密存储。 */
function ensureResourcesAiProtocolColumn() {
  ensureColumn('resources', 'ai_protocol', "TEXT NOT NULL DEFAULT ''");
}

function ensureResourcesAiBaseUrlColumn() {
  ensureColumn('resources', 'ai_base_url', "TEXT NOT NULL DEFAULT ''");
}

function ensureResourcesAiModelColumn() {
  ensureColumn('resources', 'ai_model', "TEXT NOT NULL DEFAULT ''");
}

function ensureResourcesAiAuthColumn() {
  ensureColumn('resources', 'ai_auth', "TEXT NOT NULL DEFAULT ''");
}

function ensureResourcesAiKeyColumn() {
  ensureColumn('resources', 'ai_key', "TEXT NOT NULL DEFAULT ''");
}

function ensureResourcesAiAllowPrivateColumn() {
  ensureColumn('resources', 'ai_allow_private', 'INTEGER NOT NULL DEFAULT 0');
}

/* 每个 AI 模型资源的 thinking 注入策略：auto / always / never（1.12.0）。 */
function ensureResourcesAiThinkingPolicyColumn() {
  ensureColumn('resources', 'ai_thinking_policy', "TEXT NOT NULL DEFAULT 'auto'");
}

/* 多端点配置（1.14.0）：JSON 数组 [{type,path,method}]；空数组按 ai_protocol 派生。 */
function ensureResourcesAiEndpointsColumn() {
  ensureColumn('resources', 'ai_endpoints', "TEXT NOT NULL DEFAULT '[]'");
}

/*
 * AI 模型计费（1.26.0）：单价单位「元 / 百万 tokens」，multiplier 为倍率。
 * 旧资源默认全 0 且 configured=0（未配置），不影响请求与统计；
 * 关闭计费时保留已填数字，但统计按未配置处理。
 */
function ensureResourcesAiPriceInputColumn() {
  ensureColumn('resources', 'ai_price_input', 'REAL NOT NULL DEFAULT 0');
}

function ensureResourcesAiPriceOutputColumn() {
  ensureColumn('resources', 'ai_price_output', 'REAL NOT NULL DEFAULT 0');
}

function ensureResourcesAiPriceCacheWriteColumn() {
  ensureColumn('resources', 'ai_price_cache_write', 'REAL NOT NULL DEFAULT 0');
}

function ensureResourcesAiPriceCacheReadColumn() {
  ensureColumn('resources', 'ai_price_cache_read', 'REAL NOT NULL DEFAULT 0');
}

/* 按请求计费（1.27.0）：单价单位「元 / 次」，与四项 token 单价并存。 */
function ensureResourcesAiPriceRequestColumn() {
  ensureColumn('resources', 'ai_price_request', 'REAL NOT NULL DEFAULT 0');
}

function ensureResourcesAiMultiplierColumn() {
  ensureColumn('resources', 'ai_multiplier', 'REAL NOT NULL DEFAULT 1');
}

function ensureResourcesAiPricingConfiguredColumn() {
  ensureColumn('resources', 'ai_pricing_configured', 'INTEGER NOT NULL DEFAULT 0');
}

/*
 * 三种计费方式（1.28.0）：usage / per_request / expression 互斥。
 * 旧行由 SQLite 默认值补成按量 + 空表达式，行为与 1.27 一致；只加列不重写。
 */
function ensureResourcesAiBillingModeColumn() {
  ensureColumn('resources', 'ai_billing_mode', "TEXT NOT NULL DEFAULT 'usage'");
}

function ensureResourcesAiBillingExpressionColumn() {
  ensureColumn('resources', 'ai_billing_expression', "TEXT NOT NULL DEFAULT ''");
}

/*
 * 按单位计费（1.33.0 P2）：unit 为空时按模型类型默认单位读取；
 * unit_size=0 表示未设置，读取时回落到该类型的推荐单位数量。
 */
function ensureResourcesAiBillingUnitColumn() {
  ensureColumn('resources', 'ai_billing_unit', "TEXT NOT NULL DEFAULT ''");
}

function ensureResourcesAiBillingUnitSizeColumn() {
  ensureColumn('resources', 'ai_billing_unit_size', 'INTEGER NOT NULL DEFAULT 0');
}

function ensureResourcesAiBillingUnitPriceColumn() {
  ensureColumn('resources', 'ai_billing_unit_price', 'REAL NOT NULL DEFAULT 0');
}

/*
 * D8 预算与上游 key 策略（1.30.0）：ai_budget 存规范化 JSON，空串=未配置；
 * ai_key_strategy 只允许 rotate / first，旧行默认 rotate，行为与 1.29.1 一致。
 * 聚合预算存在 aggregates.config.budget，不新增列。
 */
function ensureResourcesAiBudgetColumn() {
  ensureColumn('resources', 'ai_budget', "TEXT NOT NULL DEFAULT ''");
}

function ensureResourcesAiKeyStrategyColumn() {
  ensureColumn('resources', 'ai_key_strategy', "TEXT NOT NULL DEFAULT 'rotate'");
}

/*
 * 模型类型与能力（1.33.0）：四个增量列，全部带默认值，旧版本代码不读新列。
 * - ai_model_type：8 类任务类型，空串表示尚未回填，启动时按端点语义/模型名推断；
 * - ai_capabilities：JSON 数组，旧行默认 []，非法/未知值保留供管理端提示；
 * - ai_type_config：JSON 对象，只保存当前类型已定义的字段；
 * - ai_limits：JSON 对象，仅保存/回显/审计，不参与路由与限流。
 */
function ensureResourcesAiModelTypeColumn() {
  ensureColumn('resources', 'ai_model_type', "TEXT NOT NULL DEFAULT ''");
}

function ensureResourcesAiCapabilitiesColumn() {
  ensureColumn('resources', 'ai_capabilities', "TEXT NOT NULL DEFAULT '[]'");
}

function ensureResourcesAiTypeConfigColumn() {
  ensureColumn('resources', 'ai_type_config', "TEXT NOT NULL DEFAULT '{}'");
}

function ensureResourcesAiLimitsColumn() {
  ensureColumn('resources', 'ai_limits', "TEXT NOT NULL DEFAULT '{}'");
}

/*
 * 资源内多模型（AI 多模型 P1a）：JSON 数组 [{model,upstream,enabled,type,capabilities,typeConfig}]。
 * 旧行默认 '[]'，启动迁移按 ai_model 回填单条；保留 ai_model 列作为兼容镜像。
 * 旧版本代码不读新列，回滚安全。
 */
function ensureResourcesAiModelsColumn() {
  ensureColumn('resources', 'ai_models', "TEXT NOT NULL DEFAULT '[]'");
}

/*
 * P1a 第二轮：ai_upstream_keys 增加 sort（额外密钥顺序；默认密钥固定第一）。
 * - 幂等加列：只在新加列时按 id ASC 回填 sort=id，保证升级后顺序与现状一致；
 * - 列已存在时不重置用户排序（重启/二次启动零写入）；
 * - 索引 (resource_id, sort, id)；迁移失败不阻塞启动，只记 warn。
 */
const AI_UPSTREAM_KEYS_SORT_INDEX = 'idx_ai_upstream_keys_resource_sort';

function ensureAiUpstreamKeysSortColumn() {
  try {
    const columns = db.prepare('PRAGMA table_info(ai_upstream_keys)').all();
    if (!columns.length) return;
    if (!columns.some((item) => item.name === 'sort')) {
      db.exec('ALTER TABLE ai_upstream_keys ADD COLUMN sort INTEGER NOT NULL DEFAULT 0');
      db.exec('UPDATE ai_upstream_keys SET sort = id');
    }
    db.exec(
      `CREATE INDEX IF NOT EXISTS ${AI_UPSTREAM_KEYS_SORT_INDEX}
         ON ai_upstream_keys(resource_id, sort ASC, id ASC)`,
    );
  } catch (error) {
    moduleLogger(LOG_MODULE, dbLogger).warn('ai_upstream_keys.sort 迁移跳过', {
      error: errText(error),
    });
  }
}

export function run_ensureResourcesAiProtocolColumn() {
  ensureResourcesAiProtocolColumn();
}

export function run_ensureResourcesAiBaseUrlColumn() {
  ensureResourcesAiBaseUrlColumn();
}

export function run_ensureResourcesAiModelColumn() {
  ensureResourcesAiModelColumn();
}

export function run_ensureResourcesAiAuthColumn() {
  ensureResourcesAiAuthColumn();
}

export function run_ensureResourcesAiKeyColumn() {
  ensureResourcesAiKeyColumn();
}

export function run_ensureResourcesAiAllowPrivateColumn() {
  ensureResourcesAiAllowPrivateColumn();
}

export function run_ensureResourcesAiThinkingPolicyColumn() {
  ensureResourcesAiThinkingPolicyColumn();
}

export function run_ensureResourcesAiEndpointsColumn() {
  ensureResourcesAiEndpointsColumn();
}

export function run_ensureResourcesAiPriceInputColumn() {
  ensureResourcesAiPriceInputColumn();
}

export function run_ensureResourcesAiPriceOutputColumn() {
  ensureResourcesAiPriceOutputColumn();
}

export function run_ensureResourcesAiPriceCacheWriteColumn() {
  ensureResourcesAiPriceCacheWriteColumn();
}

export function run_ensureResourcesAiPriceCacheReadColumn() {
  ensureResourcesAiPriceCacheReadColumn();
}

export function run_ensureResourcesAiPriceRequestColumn() {
  ensureResourcesAiPriceRequestColumn();
}

export function run_ensureResourcesAiMultiplierColumn() {
  ensureResourcesAiMultiplierColumn();
}

export function run_ensureResourcesAiPricingConfiguredColumn() {
  ensureResourcesAiPricingConfiguredColumn();
}

export function run_ensureResourcesAiBillingModeColumn() {
  ensureResourcesAiBillingModeColumn();
}

export function run_ensureResourcesAiBillingExpressionColumn() {
  ensureResourcesAiBillingExpressionColumn();
}

export function run_ensureResourcesAiBillingUnitColumn() {
  ensureResourcesAiBillingUnitColumn();
}

export function run_ensureResourcesAiBillingUnitSizeColumn() {
  ensureResourcesAiBillingUnitSizeColumn();
}

export function run_ensureResourcesAiBillingUnitPriceColumn() {
  ensureResourcesAiBillingUnitPriceColumn();
}

export function run_ensureResourcesAiBudgetColumn() {
  ensureResourcesAiBudgetColumn();
}

export function run_ensureResourcesAiKeyStrategyColumn() {
  ensureResourcesAiKeyStrategyColumn();
}

export function run_ensureResourcesAiModelTypeColumn() {
  ensureResourcesAiModelTypeColumn();
}

export function run_ensureResourcesAiCapabilitiesColumn() {
  ensureResourcesAiCapabilitiesColumn();
}

export function run_ensureResourcesAiTypeConfigColumn() {
  ensureResourcesAiTypeConfigColumn();
}

export function run_ensureResourcesAiLimitsColumn() {
  ensureResourcesAiLimitsColumn();
}

export function run_ensureResourcesAiModelsColumn() {
  ensureResourcesAiModelsColumn();
}

export function run_ensureAiUpstreamKeysSortColumn() {
  ensureAiUpstreamKeysSortColumn();
}
