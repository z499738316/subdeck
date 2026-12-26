import { AI_RECENT_ISSUES_EXCLUDED_CONDITION } from '../../../shared/access-log-stats.js';
import { ACCESS_KINDS } from '../constants.js';
import { resolveToolData } from '../data.js';
import type { ToolContextView, ToolDataView } from './shared.js';

const APP_HELP_SECTIONS: Array<{ topic: string; body: string }> = [
  {
    topic: '资源',
    body: '资源分为规则、TVBox 源、书源合集、OPML 订阅清单、通用文件和 AI 模型。资源不再直接发布，没有资源级公开链接或访问密钥；公开链接只在聚合中创建。规则、TVBox、书源、OPML、通用文件分别通过对应聚合发布，AI 模型通过 AI 聚合发布网关。AI 工作台只能创建或修改前五种资源，不能修改 AI 模型资源。',
  },
  {
    topic: 'TVBox',
    body: 'TVBox 源保存用户自己的 sites/lives 配置，也可以是多仓 urls 索引。TVBox 聚合把多个 TVBox 源和第三方多仓展开成一个新的单仓 JSON，公开路径 /tvbox/<slug>（无后缀），并带缓存。AI 工作台可以探测采集接口、合并站点、体检站点可用性，并生成删除失效站点的提案。',
  },
  {
    topic: '规则',
    body: '规则资源有三种子类型：代理规则（mihomo/Nikki 规则行）、书源净化规则（Legado ReplaceRule JSON）、书源目录规则（Legado TxtTocRule JSON）。规则聚合只合并同子类型；代理规则按 behavior 合成规则集，发布在 /rules/proxy/<slug>，Legado 规则去重后分别发布在 /rules/replacerule/<slug> 与 /rules/tocrule/<slug>。AI 工作台可以审计代理规则的重复、冲突和格式问题，但不能直接修改聚合，只能生成规则资源的修改提案。',
  },
  {
    topic: '聚合',
    body: '聚合有七类：substore（把 Sub-Store 订阅合成一个代理配置，/sub/<slug>，无 target 默认 mihomo，可用 ?target= 切换客户端格式）、rules（规则聚合）、tvbox（TVBox 多仓）、book_source（书源订阅，自动合并全部启用中的书源合集或手动选择指定合集，/booksource/<slug>）、file（OPML/raw 文件聚合，/opml/<slug> 或 /raw/<slug>）、ai（AI 模型网关，/ai/<slug>）、profile（整包配置）。聚合配置有启停、公开路径和访问密钥；AI 工作台只读聚合结构，不会读取访问密钥。',
  },
  {
    topic: 'AI 网关',
    body: 'AI 模型资源支持 Anthropic、OpenAI Chat、OpenAI Responses 等端点类型，可以给一个模型配置多条端点，并选择鉴权方式、thinking 策略和是否允许本机地址。AI 聚合按「权重」或「首个生效」策略在多个模型间切换；权重为 1–100 的整数（默认 10，不必合计 100），失败时可故障转移。AI 工作台可以查看模型列表和有效权重并实测端点，但不能读取或修改 API Key。',
  },
  {
    topic: '订阅',
    body: 'Sub-Store 负责代理订阅。订阅控制台（Sub-Deck）的「订阅」页面管理订阅启停、处理链和单订阅公开链接；订阅聚合可以引用这些订阅。AI 工作台只能看到订阅摘要（名称、host、标签、处理链数量），不会读取订阅 URL、token 或节点内容。',
  },
  {
    topic: '日志',
    body: '访问日志记录公开订阅、规则、TVBox 和 AI 网关请求，查询串不落库；操作日志记录后台管理动作。统计页提供流量、状态码和 AI 模型消耗。AI 工作台只能读取聚合后的访问计数和失败路径，不读取 IP、User-Agent 或请求内容。',
  },
  {
    topic: 'AI 工作台',
    body: '本工具集面向订阅控制台的 AI 工作台与内置 MCP：12 个本地只读、9 个联网只读工具经 MCP 开放；另有 4 个写提案工具仅服务内部注册表、不经 MCP 暴露。可以读取资源和聚合结构、汇总访问日志、体检站点与审计规则。写操作不会经 MCP 直接执行；AI 工作台侧的写能力走提案审批流程。',
  },
];

/** 诊断入参视图：模型参数按既有字段读取（同 base）。 */
type IssuesArgsView = { range?: string; kind?: string };

function resolveIssuesRange(args: IssuesArgsView) {
  const ranges: readonly string[] = ['24h', '7d', '30d'];
  const range = ranges.includes(args.range ?? '') ? (args.range ?? '') : '24h';
  const kinds: readonly string[] = ACCESS_KINDS;
  const kind = kinds.includes(args.kind ?? '') ? (args.kind ?? '') : '';
  const spanMs =
    range === '7d'
      ? 7 * 24 * 60 * 60 * 1000
      : range === '30d'
        ? 30 * 24 * 60 * 60 * 1000
        : 24 * 60 * 60 * 1000;
  const cutoff = new Date(Date.now() - spanMs).toISOString();
  const where = ['created_at >= ?', AI_RECENT_ISSUES_EXCLUDED_CONDITION];
  const params: unknown[] = [cutoff];
  if (kind) {
    where.push('kind = ?');
    params.push(kind);
  }
  return { range, kind, cutoff, whereSql: where.join(' AND '), params };
}

function queryIssueTotals(db: ToolDataView['db'], whereSql: string, params: unknown[]) {
  return db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(status >= 400), 0) AS errors,
              COALESCE(SUM(status >= 500), 0) AS serverErrors,
              COALESCE(AVG(duration_ms), 0) AS avgDurationMs
         FROM access_logs WHERE ${whereSql}`,
    )
    .get(...params);
}

function queryIssueByKind(db: ToolDataView['db'], whereSql: string, params: unknown[]) {
  return db
    .prepare(
      `SELECT kind, COUNT(*) AS total, COALESCE(SUM(status >= 400), 0) AS errors
         FROM access_logs WHERE ${whereSql}
        GROUP BY kind ORDER BY total DESC`,
    )
    .all(...params);
}

function queryIssueStatusCounts(db: ToolDataView['db'], whereSql: string, params: unknown[]) {
  return db
    .prepare(
      `SELECT status, COUNT(*) AS count
         FROM access_logs WHERE ${whereSql}
        GROUP BY status ORDER BY count DESC LIMIT 20`,
    )
    .all(...params);
}

function queryIssueTopErrors(db: ToolDataView['db'], whereSql: string, params: unknown[]) {
  return db
    .prepare(
      `SELECT kind, path, status, COUNT(*) AS count,
              MAX(created_at) AS lastAt, MAX(duration_ms) AS maxDurationMs
         FROM access_logs WHERE ${whereSql} AND status >= 400
        GROUP BY kind, path, status ORDER BY count DESC LIMIT 15`,
    )
    .all(...params);
}

function queryIssueModels(db: ToolDataView['db'], whereSql: string, params: unknown[]) {
  return db
    .prepare(
      `SELECT model, COUNT(*) AS total,
              COALESCE(SUM(status >= 400), 0) AS errors,
              COALESCE(AVG(duration_ms), 0) AS avgDurationMs
         FROM access_logs WHERE ${whereSql} AND kind = 'ai' AND model <> ''
        GROUP BY model ORDER BY errors DESC, total DESC LIMIT 10`,
    )
    .all(...params);
}

export function toolGetRecentIssues(args: unknown, ctx: unknown) {
  const data = resolveToolData(ctx as ToolContextView) as ToolDataView;
  const { range, kind, cutoff, whereSql, params } = resolveIssuesRange(args as IssuesArgsView);
  data.flushAccessLogs();

  const totals = queryIssueTotals(data.db, whereSql, params);
  const byKind = queryIssueByKind(data.db, whereSql, params);
  const statusCounts = queryIssueStatusCounts(data.db, whereSql, params);
  const topErrors = queryIssueTopErrors(data.db, whereSql, params);
  const models = queryIssueModels(data.db, whereSql, params);

  const total = Number(totals?.total) || 0;
  const errors = Number(totals?.errors) || 0;
  return {
    ok: true,
    range,
    kind: kind || 'all',
    since: cutoff,
    total,
    errors,
    serverErrors: Number(totals?.serverErrors) || 0,
    errorRate: total ? Number(((errors / total) * 100).toFixed(2)) : 0,
    avgDurationMs: Math.round(Number(totals?.avgDurationMs) || 0),
    byKind,
    statusCounts,
    topErrors,
    models,
    limits: { statusCounts: 20, topErrors: 15, models: 10 },
    notice:
      '只包含聚合计数与不含查询串的公开路径；不包含 IP、User-Agent 或请求内容。本工具的最近问题汇总不计入 AI 网关的 /api/hello 探活，以及 GET/HEAD 网关信息与 /v1/models 列表/单模型信息行；流量统计与 AI 消耗统计仍只排除 /api/hello，/v1/models 等请求仍计为请求。日志为空不代表服务一定正常，只代表该范围内没有记录。列表已按状态码 20 条、错误 15 条、模型 10 条设上限。',
  };
}

export function toolGetAppHelp(args: unknown) {
  const view = args as { topic?: unknown };
  const topic = String(view.topic ?? '')
    .trim()
    .toLowerCase();
  const sections = topic
    ? APP_HELP_SECTIONS.filter(
        (section) =>
          section.topic.toLowerCase().includes(topic) || section.body.toLowerCase().includes(topic),
      )
    : APP_HELP_SECTIONS;
  const selected = sections.length ? sections : APP_HELP_SECTIONS;
  return {
    ok: true,
    topic: topic || '',
    count: selected.length,
    sections: selected,
    notice: topic && !sections.length ? '未找到该主题，已返回全部功能说明。' : '',
  };
}
