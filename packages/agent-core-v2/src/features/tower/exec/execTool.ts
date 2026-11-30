import type { z } from 'zod';

import { IInstantiationService } from '#/_base/di/instantiation';
import { agentTaskInfo } from '#/agent/task/handler';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolExecutorService, type AgentToolExecutionHandler } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncation';
import { ITowerRateLimitService } from '#/features/tower/towerRateLimit';
import { mapWithConcurrency, TOWER_GIT_CONCURRENCY } from '#/features/tower/protocol/index';
import { IAgentTowerService, TOWER_SANDBOX_OP_METADATA, TOWER_WORKER_PROFILE } from '#/features/tower/tower';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { isToolDetachAck, LegacyExecutableToolAdapter } from '#/tool/executor';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  ToolAccesses,
  type ExecutableTool,
  type ExecutableToolContext,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';

import {
  runTowerSandbox,
  TOWER_EXEC_DEFAULT_TIMEOUT_MS,
  TOWER_EXEC_MAX_OUTPUT_CHARS,
  TOWER_EXEC_SYNC_TIMEOUT_MS,
} from './sandbox';
import {
  TowerCompleteInputSchema,
  TowerFindingInputSchema,
  TowerInboxReadInputSchema,
  TowerInitInputSchema,
  TowerMergeInputSchema,
  TowerMissionInputSchema,
  TowerPlanInputSchema,
  TowerRebaseInputSchema,
  TowerReviewInputSchema,
  TowerSendInputSchema,
  TowerSpawnInputSchema,
  TowerStatusReportInputSchema,
  TowerTeardownInputSchema,
} from './schemas';
import { TowerCompleteOp } from './ops/complete';
import { TowerFindingOp } from './ops/finding';
import { TowerInboxOp } from './ops/inbox';
import { TowerInitOp } from './ops/init';
import { TowerMergeOp } from './ops/merge';
import { TowerMissionOp } from './ops/mission';
import { TowerPlanOp } from './ops/plan';
import { TowerRebaseOp } from './ops/rebase';
import { TowerReviewOp } from './ops/review';
import { TowerSendOp } from './ops/send';
import { TowerSpawnOp } from './ops/spawn';
import { TowerStatusReportOp } from './ops/statusReport';
import { TowerTeardownOp } from './ops/teardown';
import { readTowerStatus } from './ops/statusReader';
import {
  callerName,
  newTowerStore,
  runTowerTool,
  TOWER_MODE_USER_ENABLED_ONLY,
} from './ops/support';
import DESCRIPTION from './exec.md?raw';
import WORKER_DESCRIPTION from './worker-exec.md?raw';
import {
  ITowerExecTool,
  TOWER_EXEC_TOOL_NAME,
  TowerExecToolInputSchema,
  type TowerExecToolInput,
} from './exec';

const MAX_TOWER_EXEC_OPS = 64;
const MAIN_READ_METHODS = ['status', 'missions', 'gate', 'inbox.list', 'inbox.ack'] as const;
const WORKER_READ_METHODS = ['status', 'missions', 'inbox.list', 'inbox.ack'] as const;
type ReadMethod = (typeof MAIN_READ_METHODS)[number];

interface ActionDefinition {
  readonly method: string;
  readonly toolName: string;
  readonly schema: z.ZodType;
  readonly create: (instantiation: IInstantiationService) => ExecutableTool;
}

interface ActionBinding {
  readonly toolName: string;
  readonly schema: z.ZodType;
}

const MAIN_ACTIONS: readonly ActionDefinition[] = [
  { method: 'init', toolName: 'TowerInit', schema: TowerInitInputSchema, create: (ix) => ix.createInstance(TowerInitOp) },
  { method: 'plan', toolName: 'TowerPlan', schema: TowerPlanInputSchema, create: (ix) => ix.createInstance(TowerPlanOp) },
  { method: 'spawn', toolName: 'TowerSpawn', schema: TowerSpawnInputSchema, create: (ix) => ix.createInstance(TowerSpawnOp) },
  { method: 'merge', toolName: 'TowerMerge', schema: TowerMergeInputSchema, create: (ix) => ix.createInstance(TowerMergeOp) },
  { method: 'rebase', toolName: 'TowerRebase', schema: TowerRebaseInputSchema, create: (ix) => ix.createInstance(TowerRebaseOp) },
  { method: 'teardown', toolName: 'TowerTeardown', schema: TowerTeardownInputSchema, create: (ix) => ix.createInstance(TowerTeardownOp) },
  { method: 'review', toolName: 'TowerReview', schema: TowerReviewInputSchema, create: (ix) => ix.createInstance(TowerReviewOp) },
  { method: 'send', toolName: 'TowerSend', schema: TowerSendInputSchema, create: (ix) => ix.createInstance(TowerSendOp) },
  { method: 'finding', toolName: 'TowerFinding', schema: TowerFindingInputSchema, create: (ix) => ix.createInstance(TowerFindingOp) },
  { method: 'mission', toolName: 'TowerMission', schema: TowerMissionInputSchema, create: (ix) => ix.createInstance(TowerMissionOp) },
  { method: 'statusReport', toolName: 'TowerStatus', schema: TowerStatusReportInputSchema, create: (ix) => ix.createInstance(TowerStatusReportOp) },
  { method: 'inbox.read', toolName: 'TowerInbox', schema: TowerInboxReadInputSchema, create: (ix) => ix.createInstance(TowerInboxOp) },
];

const WORKER_ACTIONS: readonly ActionDefinition[] = [
  { method: 'complete', toolName: 'TowerComplete', schema: TowerCompleteInputSchema, create: (ix) => ix.createInstance(TowerCompleteOp) },
  { method: 'review', toolName: 'TowerReview', schema: TowerReviewInputSchema, create: (ix) => ix.createInstance(TowerReviewOp) },
  { method: 'send', toolName: 'TowerSend', schema: TowerSendInputSchema, create: (ix) => ix.createInstance(TowerSendOp) },
  { method: 'finding', toolName: 'TowerFinding', schema: TowerFindingInputSchema, create: (ix) => ix.createInstance(TowerFindingOp) },
  { method: 'mission', toolName: 'TowerMission', schema: TowerMissionInputSchema, create: (ix) => ix.createInstance(TowerMissionOp) },
  { method: 'statusReport', toolName: 'TowerStatus', schema: TowerStatusReportInputSchema, create: (ix) => ix.createInstance(TowerStatusReportOp) },
  { method: 'inbox.read', toolName: 'TowerInbox', schema: TowerInboxReadInputSchema, create: (ix) => ix.createInstance(TowerInboxOp) },
];

interface TowerActionOutcome {
  readonly ok: boolean;
  readonly detached?: boolean;
  readonly output: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export class TowerExecTool implements ITowerExecTool {
  declare readonly _serviceBrand: undefined;
  readonly name = TOWER_EXEC_TOOL_NAME;
  readonly description: string;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerExecToolInputSchema);

  private get isWorker(): boolean {
    return this.scopeContext.agentId !== MAIN_AGENT_ID;
  }

  private readonly readMethods: readonly string[];
  private readonly methods: readonly string[];
  private readonly actions = new Map<string, ActionBinding>();

  constructor(
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @ITowerRateLimitService private readonly rateLimit: ITowerRateLimitService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentToolResultTruncationService private readonly truncation: IAgentToolResultTruncationService,
    @IInstantiationService instantiation: IInstantiationService,
  ) {
    const worker = this.isWorker;
    this.description = worker ? WORKER_DESCRIPTION : DESCRIPTION;
    this.readMethods = worker ? WORKER_READ_METHODS : MAIN_READ_METHODS;
    const actionDefs = worker ? WORKER_ACTIONS : MAIN_ACTIONS;
    for (const { method, toolName, schema, create } of actionDefs) {
      this.actions.set(method, { toolName, schema });
      const adapter = new LegacyExecutableToolAdapter(create(instantiation), (input) =>
        this.truncation.truncateForModel(input),
      );
      this.toolExecutor.executor.addExecute(adapter);
    }
    this.methods = [...this.readMethods, ...this.actions.keys()];
  }

  resolveExecution(args: TowerExecToolInput): ToolExecution {
    if (this.isWorker && this.loop.data().profileName !== TOWER_WORKER_PROFILE) {
      return {
        output: 'TowerExec is only available to the tower main agent and tower workers.',
        isError: true,
      };
    }
    return {
      description: 'Running tower orchestration script',
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: (ctx) => runTowerTool(() => this.run(args, ctx)),
    };
  }

  private async run(
    args: TowerExecToolInput,
    ctx: ExecutableToolContext,
  ): Promise<ExecutableToolResult> {
    if (!this.isWorker && !this.tower.isActive) {
      return { output: TOWER_MODE_USER_ENABLED_ONLY, isError: true };
    }
    const inflight = new Set<AgentToolExecutionHandler>();
    const step = (ctx as ExecutableToolContext & { readonly step?: number }).step;
    let ops = 0;
    let sequence = 0;

    const dispatch = async (method: string, argsJson: string): Promise<string | undefined> => {
      ops += 1;
      if (ops > MAX_TOWER_EXEC_OPS) {
        throw new Error(`tower exec exceeded the operation budget (${String(MAX_TOWER_EXEC_OPS)} calls)`);
      }
      const callArgs = JSON.parse(argsJson) as unknown[];
      if (this.readMethods.includes(method)) {
        const value = await this.read(method as ReadMethod, callArgs[0]);
        return value === undefined ? undefined : JSON.stringify(value);
      }
      const action = this.actions.get(method);
      if (action === undefined) {
        throw new Error(`unknown or disallowed tower api method: ${method}`);
      }
      const parsed = action.schema.safeParse(callArgs[0] ?? {});
      if (!parsed.success) {
        throw new Error(`invalid arguments for tower.${method}: ${parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ')}`);
      }
      const outcome = await this.callActionTool(
        action.toolName,
        parsed.data,
        ctx,
        step,
        inflight,
        () => {
          sequence += 1;
          return `${ctx.toolCallId}:${String(sequence)}`;
        },
      );
      return JSON.stringify(outcome);
    };

    const result = await runTowerSandbox({
      code: args.code,
      methods: this.methods,
      dispatch,
      signal: ctx.signal,
      budget: {
        timeoutMs: args.timeout_ms ?? TOWER_EXEC_DEFAULT_TIMEOUT_MS,
        syncTimeoutMs: TOWER_EXEC_SYNC_TIMEOUT_MS,
        maxOutputChars: TOWER_EXEC_MAX_OUTPUT_CHARS,
      },
      onInterrupt: (reason) => {
        for (const handler of inflight) void handler.stop(reason);
      },
    });

    const sections: string[] = [];
    if (result.stdout.length > 0) sections.push(result.stdout);
    if (result.returnValue !== undefined) sections.push(`return: ${result.returnValue}`);
    if (result.errorMessage !== undefined) sections.push(`Error: ${result.errorMessage}`);
    if (sections.length === 0) sections.push('(no output)');
    return {
      output: sections.join('\n\n'),
      isError: result.isError,
      truncated: result.truncated || undefined,
    };
  }

  private async read(method: ReadMethod, input: unknown): Promise<unknown> {
    if (method === 'status') {
      return readTowerStatus({
        active: !this.isWorker && this.tower.isActive,
        cwd: this.sessionContext.cwd,
        agentId: this.scopeContext.agentId,
        toolExecutor: this.toolExecutor,
        concurrency: () => this.rateLimit.snapshot(),
      });
    }
    const store = newTowerStore(this.sessionContext);
    const state = await store.load();
    const caller = callerName(this.scopeContext.agentId, store, state);
    if (method === 'missions') {
      return {
        base: state.base,
        mode: state.mode,
        caller,
        recoveredAt: state.recoveredAt,
        missions: state.missions,
        roster: state.roster,
      };
    }
    if (method === 'gate') {
      if (this.isWorker) throw new Error('tower.gate is only available to the main agent');
      const options = (input ?? {}) as { readonly mission_id?: string };
      const activeAgentIds = this.activeAgentIds();
      const pending = state.missions.filter(
        (mission) => mission.status !== 'merged' && mission.status !== 'abandoned',
      );
      if (options.mission_id !== undefined) {
        const mission = pending.find((entry) => entry.id === options.mission_id);
        if (mission === undefined) {
          throw new Error(`mission "${options.mission_id}" not found or already closed`);
        }
        const gate = await store.missionGate(state, mission, { activeAgentIds });
        return { missionId: mission.id, branch: mission.branch, ...gate };
      }
      return mapWithConcurrency(pending, TOWER_GIT_CONCURRENCY, async (mission) => ({
        missionId: mission.id,
        branch: mission.branch,
        ...(await store.missionGate(state, mission, { activeAgentIds })),
      }));
    }
    if (method === 'inbox.list') {
      const options = (input ?? {}) as {
        readonly limit?: number;
        readonly include_read?: boolean;
      };
      const limit = options.limit ?? 20;
      return options.include_read === true
        ? store.readInbox(caller, limit)
        : store.readUnreadInbox(caller, limit);
    }
    const options = (input ?? {}) as { readonly message_ids?: readonly string[] };
    if (!Array.isArray(options.message_ids)) {
      throw new TypeError('tower.inbox.ack requires { message_ids: string[] }');
    }
    const remaining = await store.ackInbox(caller, options.message_ids);
    return { remaining };
  }

  private activeAgentIds(): ReadonlySet<string> {
    return new Set(
      this.toolExecutor.handlers().flatMap((handler) => {
        if (handler.snapshot().fields.task === undefined) return [];
        const info = agentTaskInfo(handler);
        return info.kind === 'agent' && info.agentId !== undefined ? [info.agentId] : [];
      }),
    );
  }

  private async callActionTool(
    toolName: string,
    payload: unknown,
    ctx: ExecutableToolContext,
    step: number | undefined,
    inflight: Set<AgentToolExecutionHandler>,
    nextCallId: () => string,
  ): Promise<TowerActionOutcome> {
    const handler = this.toolExecutor.executor.execute(
      {
        type: 'function',
        id: nextCallId(),
        name: toolName,
        arguments: JSON.stringify(payload),
      },
      {
        origin: 'loop',
        turnId: ctx.turnId,
        ...(step === undefined ? {} : { step }),
        taskId: ctx.taskId,
        trace: ctx.trace,
        steerSignal: ctx.steerSignal,
        remind: ctx.remind,
        metadata: TOWER_SANDBOX_OP_METADATA,
      },
    );
    inflight.add(handler);
    try {
      const response = await handler;
      const output = response.content
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('');
      if (isToolDetachAck(response)) {
        return { ok: true, detached: true, output, fields: handler.snapshot().fields };
      }
      return {
        ok: response.outcome.type === 'success',
        output,
        fields: handler.snapshot().fields,
      };
    } finally {
      inflight.delete(handler);
    }
  }
}
