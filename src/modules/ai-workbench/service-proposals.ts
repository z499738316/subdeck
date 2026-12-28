/*
 * 提案端口段（Phase 1 批次 3，从 service.ts 拆出满足行数上限）：
 * 提案域装配与端口委托；执行入口只在审批端点（T11-01）。
 */
import type { PlatformDatabase } from '../../types/db.js';
import { HttpError } from '../../infra/errors.js';
import { createProposalApprovalService } from './proposals/proposal-admin.js';
import { createKnowledgeService } from './knowledge/service.js';
import { createProposalDomains } from './proposals/domains.js';
import { createWriteToolPort } from './tools/write-tools.js';
import { PROPOSAL_STATUS_LABELS } from './proposals/service.js';
import { overrideCapabilityRow } from './proposals/override.js';
import type { AiWorkbenchPort, AiWorkbenchServiceDeps } from './service.js';
import type { ProposalExecutorDeps } from './proposals/executors.js';
import type { AiWorkbenchRuntime } from './runtime/types.js';

export interface ProposalStack {
  executor: ProposalExecutorDeps;
  writeToolPort: ReturnType<typeof createWriteToolPort>;
  knowledge: ReturnType<typeof createKnowledgeService>;
  proposals: ReturnType<typeof createProposalApprovalService> | null;
}

/** 提案域装配（批次 3）：执行器 / 写工具端口 / 知识检索 / 审批服务；domains 未注入时写能力失败关闭。 */
export function buildProposalStack(
  deps: AiWorkbenchServiceDeps,
  db: PlatformDatabase,
  now: () => number,
): ProposalStack {
  const executor: ProposalExecutorDeps = {
    db,
    audit: deps.audit,
    warn: deps.warn ?? (() => {}),
    now,
    domains: deps.proposalDomains
      ? createProposalDomains({ ...deps.proposalDomains, warn: deps.warn ?? (() => {}) })
      : {},
    reloadCapability: (toolName: string) =>
      db
        .prepare(
          'SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = ?',
        )
        .get(toolName) as
        | {
            enabled: number;
            stale: number;
            schema_hash: string;
            input_schema: string;
          }
        | undefined,
  };
  const knowledge = createKnowledgeService({
    db,
    repoRoot: deps.knowledgeRepoRoot ?? process.cwd(),
    docs: deps.knowledgeDocs ?? [],
    warn: deps.warn ?? (() => {}),
    now,
  });
  const proposals = deps.proposalDomains
    ? createProposalApprovalService({
        db,
        audit: deps.audit,
        now,
        warn: deps.warn ?? (() => {}),
        executor,
      })
    : null;
  return { executor, writeToolPort: createWriteToolPort(executor), knowledge, proposals };
}

type ProposalStackLike = ReturnType<typeof buildProposalStack>;

function requireProposals(
  proposals: ProposalStackLike['proposals'],
): NonNullable<ProposalStackLike['proposals']> {
  if (!proposals) throw new HttpError(503, '提案服务未装配', { code: 'unavailable' });
  return proposals;
}

/** 提案端口段（从服务工厂拆出满足函数行数上限；委托 proposalStack）。 */
export function proposalPort(
  deps: AiWorkbenchServiceDeps,
  db: PlatformDatabase,
  stack: ProposalStackLike,
  now: () => number,
  runtime: AiWorkbenchRuntime,
): Pick<
  AiWorkbenchPort,
  | 'convergeAtStartup'
  | 'createWriteProposal'
  | 'approveProposal'
  | 'rejectProposal'
  | 'cancelProposal'
  | 'listProposals'
  | 'getProposal'
  | 'overrideCapability'
  | 'searchKnowledge'
  | 'autoCancelExpiredProposals'
  | 'cleanExpiredProposals'
  | 'cleanExpiredRunEvents'
  | 'proposalStatusLabels'
  | 'buildKnowledgeNow'
> {
  const proposals = stack.proposals;
  return {
    convergeAtStartup: () => {
      if (proposals) proposals.convergeExecuting();
      return runtime.converge();
    },
    createWriteProposal: async (input) => stack.writeToolPort.createProposal(input),
    approveProposal: async (id, input, actor) =>
      requireProposals(proposals).approve(id, input, actor),
    rejectProposal: (id, input, actor) => requireProposals(proposals).reject(id, input, actor),
    cancelProposal: (id, input, actor) => requireProposals(proposals).cancel(id, input, actor),
    listProposals: (input) => (proposals ? proposals.list(input) : { data: [], nextCursor: null }),
    getProposal: (id) => (proposals ? proposals.detail(id) : undefined),
    overrideCapability: (toolName, input, actor) =>
      overrideCapabilityRow(db, toolName, input, now(), actor, deps.audit, deps.warn ?? (() => {})),
    searchKnowledge: (query: string) => stack.knowledge.search(query),
    autoCancelExpiredProposals: (maxAgeMs: number) =>
      proposals ? proposals.autoCancelExpired(maxAgeMs) : 0,
    cleanExpiredProposals: (maxAgeMs: number, batchLimit: number) =>
      proposals ? proposals.cleanExpiredProposals(maxAgeMs, batchLimit) : { proposals: 0 },
    cleanExpiredRunEvents: (maxAgeMs: number, batchLimit: number) =>
      proposals ? proposals.cleanExpiredRunEvents(maxAgeMs, batchLimit) : { events: 0 },
    proposalStatusLabels: () => PROPOSAL_STATUS_LABELS,
    buildKnowledgeNow: () => {
      const report = stack.knowledge.build();
      return { ready: report.ready };
    },
  };
}
