import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { TowerProtocolError } from '#/features/tower/protocol/index';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import type { ExecutableTool, ToolExecution } from '#/tool/toolContract';

import { TowerTeardownInputSchema, type TowerTeardownInput } from '../schemas';
import { newTowerStore, runTowerTool, TOWER_MAIN_AGENT_ONLY } from './support';

export class TowerTeardownOp implements ExecutableTool<TowerTeardownInput> {
  readonly name = 'TowerTeardown' as const;
  readonly description = 'Tear down the tower workspace';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerTeardownInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @ISessionManager private readonly sessions: ISessionManager,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentToolExecutorService private readonly tasks: IAgentToolExecutorService,
  ) {}

  resolveExecution(args: TowerTeardownInput): ToolExecution {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) {
      return {
        isError: true,
        output: TOWER_MAIN_AGENT_ONLY,
      };
    }
    return {
      description: `Tearing down tower workspace${args.dry_run === true ? ' (dry run)' : args.force === true ? ' (force)' : ''}`,
      approvalRule: this.name,
      execute: () =>
        runTowerTool(async () => {
          const store = newTowerStore(this.sessionContext);
          const priorOwner = await store.load().then(
            (state) => state.sessionId,
            () => undefined,
          );
          if (
            priorOwner !== undefined &&
            priorOwner !== this.sessionContext.sessionId &&
            this.sessions.get(priorOwner) !== undefined
          ) {
            throw new TowerProtocolError(
              `tower workspace is owned by a live session (${priorOwner}) — tearing it down would dismantle that session's fleet. Use tower.teardown from that session, or close it first.`,
            );
          }
          const liveAgentIds = new Set(
            this.tasks.handlers()
              .map((handler) => {
                const task = handler.snapshot().fields.task;
                return task?.kind === 'agent' ? task.agentId : undefined;
              })
              .filter((agentId): agentId is string => agentId !== undefined),
          );
          const report = await store.teardown({
            force: args.force,
            exclude: args.exclude,
            dryRun: args.dry_run,
            liveAgentIds,
          });
          return {
            output: [
              args.dry_run === true
                ? 'tower teardown (dry run — nothing was changed):'
                : 'tower teardown:',
              ...report.map((line) => `- ${line}`),
              '',
              'Tower mode stays active — the next objective starts with tower.init(), and the human can turn the mode off with /tower off. .tower/comms/ (state, inbox, findings, reviews, activity log) is kept as the audit trail — remove it by hand only if you are sure.',
            ].join('\n'),
          };
        }),
    };
  }
}
