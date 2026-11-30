import { agentTaskInfo } from '#/agent/task/handler';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import {
  IAgentToolExecutorService,
  type AgentToolExecutionHandler,
} from '#/agent/toolExecutor/toolExecutor';
import { isToolDetachAck } from '#/tool/executor';
import { ITowerRateLimitService } from '#/features/tower/towerRateLimit';
import { IAgentTowerService } from '#/features/tower/tower';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  ToolAccesses,
  type ExecutableToolContext,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';

import {
  runTowerSandbox,
  TOWER_EXEC_DEFAULT_TIMEOUT_MS,
  TOWER_EXEC_MAX_OUTPUT_CHARS,
  TOWER_EXEC_SYNC_TIMEOUT_MS,
} from '../../exec/sandbox';
import { readTowerStatus } from '../status/statusReader';
import {
  callerName,
  newTowerStore,
  runTowerTool,
  TOWER_MAIN_AGENT_ONLY,
  TOWER_MODE_USER_ENABLED_ONLY,
} from '../support';
import DESCRIPTION from './exec.md?raw';
import {
  ITowerExecTool,
  TOWER_EXEC_TOOL_NAME,
  TowerExecToolInputSchema,
  type TowerExecToolInput,
} from './exec';

const MAX_TOWER_EXEC_OPS = 64;
const READ_METHODS = ['status', 'missions', 'gate', 'inbox.list', 'inbox.ack'] as const;
const ACTION_TOOL_BY_METHOD: Readonly<Record<string, string>> = {
  init: 'TowerInit',
  plan: 'TowerPlan',
  spawn: 'TowerSpawn',
  merge: 'TowerMerge',
  rebase: 'TowerRebase',
  review: 'TowerReview',
  send: 'TowerSend',
  finding: 'TowerFinding',
  mission: 'TowerMission',
  teardown: 'TowerTeardown',
};
const TOWER_EXEC_METHODS = [...READ_METHODS, ...Object.keys(ACTION_TOOL_BY_METHOD)];

interface TowerActionOutcome {
  readonly ok: boolean;
  readonly detached?: boolean;
  readonly output: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export class TowerExecTool implements ITowerExecTool {
  declare readonly _serviceBrand: undefined;
  readonly name = TOWER_EXEC_TOOL_NAME;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerExecToolInputSchema);

  constructor(
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @ITowerRateLimitService private readonly rateLimit: ITowerRateLimitService,
  ) {}

  resolveExecution(args: TowerExecToolInput): ToolExecution {
    if (this.scopeContext.agentId !== 'main') {
      return { output: TOWER_MAIN_AGENT_ONLY, isError: true };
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
    if (!this.tower.isActive) {
      return { output: TOWER_MODE_USER_ENABLED_ONLY, isError: true };
    }
    const inflight = new Set<AgentToolExecutionHandler>();
    let ops = 0;
    let sequence = 0;

    const dispatch = async (method: string, argsJson: string): Promise<string | undefined> => {
      ops += 1;
      if (ops > MAX_TOWER_EXEC_OPS) {
        throw new Error(`tower exec exceeded the operation budget (${String(MAX_TOWER_EXEC_OPS)} calls)`);
      }
      const callArgs = JSON.parse(argsJson) as unknown[];
      if (READ_METHODS.includes(method as (typeof READ_METHODS)[number])) {
        const value = await this.read(
          method as (typeof READ_METHODS)[number],
          callArgs[0],
        );
        return value === undefined ? undefined : JSON.stringify(value);
      }
      const toolName = ACTION_TOOL_BY_METHOD[method];
      if (toolName === undefined) {
        throw new Error(`unknown tower api method: ${method}`);
      }
      const outcome = await this.callActionTool(toolName, callArgs[0] ?? {}, ctx, inflight, () => {
        sequence += 1;
        return `${ctx.toolCallId}:${String(sequence)}`;
      });
      return JSON.stringify(outcome);
    };

    const result = await runTowerSandbox({
      code: args.code,
      methods: TOWER_EXEC_METHODS,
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

  private async read(
    method: (typeof READ_METHODS)[number],
    input: unknown,
  ): Promise<unknown> {
    if (method === 'status') {
      return readTowerStatus({
        active: true,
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
      return Promise.all(
        pending.map(async (mission) => ({
          missionId: mission.id,
          branch: mission.branch,
          ...(await store.missionGate(state, mission, { activeAgentIds })),
        })),
      );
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
        taskId: ctx.taskId,
        trace: ctx.trace,
        steerSignal: ctx.steerSignal,
        remind: ctx.remind,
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
