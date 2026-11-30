import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentTowerService } from '#/features/tower/tower';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import type { ExecutableTool, ToolExecution } from '#/tool/toolContract';

import { TOWER_NAME } from '#/features/tower/protocol/index';
import { TowerRebaseInputSchema, type TowerRebaseInput } from '../schemas';
import { newTowerStore, runTowerTool, TOWER_MAIN_AGENT_ONLY } from './support';

export class TowerRebaseOp implements ExecutableTool<TowerRebaseInput> {
  readonly name = 'TowerRebase' as const;
  readonly description = 'Rebase a tower mission branch onto the base branch';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerRebaseInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentToolExecutorService private readonly tasks: IAgentToolExecutorService,
    @IAgentTowerService private readonly tower: IAgentTowerService,
  ) {}

  resolveExecution(args: TowerRebaseInput): ToolExecution {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) {
      return {
        isError: true,
        output: TOWER_MAIN_AGENT_ONLY,
      };
    }
    return {
      description: `Rebasing tower mission onto base: ${args.mission}`,
      approvalRule: this.name,
      execute: () =>
        runTowerTool(async () => {
          const store = newTowerStore(this.sessionContext);
          const state = await store.load();
          const mission = state.missions.find((candidate) => candidate.id === args.mission.trim());
          if (mission === undefined) {
            return {
              isError: true,
              output: `unknown mission "${args.mission}" — known: ${state.missions.map((candidate) => candidate.id).join(', ') || '(none)'}`,
            };
          }
          const result = await this.tower.withBranchLease(mission.branch, () =>
            store.rebaseMission(TOWER_NAME, mission.id, {
              activeAgentIds: () => this.activeAgentIds(),
            }),
          );
          if (result.status === 'up-to-date') {
            return {
              output: `mission ${mission.id} (${mission.branch}) is already up to date with base "${state.base}" — retry tower.merge; if it was refused for another reason, that refusal tells you what is missing`,
            };
          }
          if (result.status === 'conflict') {
            return {
              output: [
                `rebase of mission ${mission.id} (${mission.branch}) onto "${state.base}" conflicted and was aborted — the mission is marked blocked.`,
                `conflicted files: ${result.files?.join(', ') || '(none reported)'}`,
                mission.kind === 'artifact'
                  ? `resume the worker in the background (foreground only when background task tools are unavailable) so it resolves the conflicts in its worktree; the moved tip then needs fresh artifact acceptance.`
                  : `resume the worker in the background (foreground only when background task tools are unavailable) so it resolves the conflicts in its worktree and requests a fresh review.`,
              ].join('\n'),
            };
          }
          return {
            output: [
              `rebased mission ${mission.id} (${mission.branch}) onto "${state.base}": ${result.fromCommit!.slice(0, 7)} → ${result.toCommit!.slice(0, 7)}.`,
              mission.kind === 'artifact'
                ? 'The pre-rebase acceptance does not carry over — have the worker run tower.complete with the current report and key_artifacts at the rebased tip, present that new request for fresh artifact acceptance of the entire tip, record it with tower.review, then retry tower.merge.'
                : 'The pre-rebase review keeps its exact-tip binding, but merge approval still requires a clean review with merge verdict "merge" — retry tower.merge.',
            ].join('\n'),
          };
        }),
    };
  }

  private activeAgentIds(): ReadonlySet<string> {
    return new Set(
      this.tasks.handlers().flatMap((handler) => {
        const task = handler.snapshot().fields.task;
        return task?.kind === 'agent' && task.agentId !== undefined ? [task.agentId] : [];
      }),
    );
  }
}
